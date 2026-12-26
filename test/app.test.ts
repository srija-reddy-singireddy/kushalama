import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createApp } from "../src/app.ts";
import { answerXml, Phone } from "../src/phone.ts";
import { Sarvam } from "../src/sarvam.ts";
import { Store } from "../src/store.ts";

const BASE = "https://example.test";

/** The whole app with stand-ins for Sarvam and the phone service. */
function setup(documentStatus = "completed") {
  const dials: Array<{ to: string; answer_url: string }> = [];
  const sarvamFetch = (async (url: string, init: RequestInit) => {
    if (url.endsWith("/speech-to-text")) return Response.json({ transcript: "చాలా సంతోషం", language_code: "te-IN" });
    if (url.endsWith("/v2/dictate")) return Response.json({ text: "I got a job.", transcript: "um I got a job" });
    if (url.endsWith("/translate")) return Response.json({ translated_text: String(init.body).includes('"en-IN","target') ? "కావ్యకి అవార్డు వచ్చింది." : "Very happy" });
    if (url.endsWith("/job/parse")) return Response.json({ job_id: "j1" });
    if (url.endsWith("/j1/status")) return Response.json({ status: documentStatus });
    if (url.endsWith("/j1/results")) {
      return Response.json({ documents: [{ pages: [{ blocks: [
        { text: "Awarded to Meena", reading_order: 2 }, { text: "First Prize", reading_order: 1 },
      ] }] }] });
    }
    if (url.endsWith("/v2/systemone")) {
      return Response.json({ answers: { kind: { choice: "news", confidence: 0.9 }, sensitive: { noul: 0.02 } } });
    }
    const body = JSON.parse(String(init.body));
    if (body.model === "gemma4") {
      return Response.json({ choices: [{ finish_reason: "stop", message: { content: "A certificate." } }] });
    }
    const replies: Record<string, unknown> = {
      family_news: { quiet: [], items: [{ id: "1", meaning: "Kavya won an award.", importance: 2, hold: false }] },
    };
    const reply = replies[body.response_format.json_schema.name];
    return Response.json({ choices: [{ finish_reason: "stop", message: { content: JSON.stringify(reply) } }] });
  }) as typeof fetch;

  const app = createApp({
    sarvam: new Sarvam({ apiKey: "test", fetch: sarvamFetch }),
    store: new Store(mkdtempSync(join(tmpdir(), "app-"))),
    phone: new Phone({
      authId: "id", authToken: "token", from: "+911100000000", to: "+919900000000",
      fetch: (async (url: string, init: RequestInit) => {
        if (url === "https://media.vobiz.ai/r.mp3") {
          assert.equal((init.headers as Record<string, string>)["x-auth-token"], "token");
          return new Response(null, { status: 302, headers: { location: "https://files.example/r.mp3" } });
        }
        if (url === "https://files.example/r.mp3") {
          assert.deepEqual(init.headers, {}, "the login must not leave Vobiz");
          return new Response(new Uint8Array([4, 5]));
        }
        dials.push(JSON.parse(String(init.body)));
        return Response.json({ request_uuid: "call-1" });
      }) as typeof fetch,
    }),
    speak: async () => new Uint8Array([1, 2, 3]),
    scriptOptions: {},
    familyCode: "mango", secret: "s", publicUrl: BASE, page: "<p>page</p>",
  });
  const send = (method: string, path: string, body?: FormData, code = "mango") =>
    app(new Request(path.startsWith("http") ? path : BASE + path, { method, headers: { "x-family-code": code }, ...(body ? { body } : {}) }));
  return { send, dials };
}

function form(fields: Record<string, string>) {
  const data = new FormData();
  for (const [k, v] of Object.entries(fields)) data.set(k, v);
  return data;
}

test("a message becomes one call, and the spoken reply comes back", async () => {
  const { send, dials } = setup();
  assert.equal((await send("POST", "/api/messages", form({ from: "Kavya", text: "I won!" }))).status, 201);
  const bulletin = await (await send("POST", "/api/bulletins")).json();
  assert.match(bulletin.script, /కావ్య/);

  assert.equal((await send("POST", `/api/bulletins/${bulletin.id}/call`)).status, 200);
  assert.equal((await send("POST", `/api/bulletins/${bulletin.id}/call`)).status, 409);
  assert.equal(dials.length, 1);
  assert.equal(dials[0]?.to, "+919900000000");

  const xml = await (await send("POST", dials[0]!.answer_url, undefined, "")).text();
  const audioUrl = /<Play>(.*)<\/Play>/.exec(xml)![1]!;
  const recordedUrl = /callbackUrl="([^"]+)"/.exec(xml)![1]!;
  assert.deepEqual([...new Uint8Array(await (await send("GET", audioUrl, undefined, "")).arrayBuffer())], [1, 2, 3]);

  await send("POST", recordedUrl, form({ RecordUrl: "https://media.vobiz.ai/r.mp3" }), "");
  const state = await (await send("GET", "/api/state")).json();
  assert.equal(state.bulletins[0].reply.text, "చాలా సంతోషం");
  assert.equal(state.bulletins[0].reply.english, "Very happy");
  assert.equal(state.waiting.length, 0);
});

test("a certificate is read in order, a voice note is tidied, and a failed read keeps the description", async () => {
  const media = () => {
    const data = form({ from: "Kavya" });
    data.set("photo", new File([new Uint8Array([1])], "p.png", { type: "image/png" }));
    data.set("voice", new File([new Uint8Array([1])], "v.webm", { type: "audio/webm" }));
    return data;
  };
  const { send } = setup();
  const good = await (await send("POST", "/api/messages", media())).json();
  assert.equal(good.shown, "I got a job.");
  assert.equal((await send("GET", `/api/messages/${good.id}/photo`)).headers.get("content-type"), "image/png");
  assert.equal((await send("GET", `/api/messages/${good.id}/photo`, undefined, "guess")).status, 401);
  assert.equal(good.text, "[Photo: A certificate.\nWords on it:\nFirst Prize\nAwarded to Meena]\nI got a job.");
  const failed = await (await setup("failed").send("POST", "/api/messages", media())).json();
  assert.equal(failed.text, "[Photo: A certificate.]\nI got a job.");
});

test("a wrong family code or a changed call link is refused", async () => {
  const { send, dials } = setup();
  assert.equal((await send("GET", "/api/state", undefined, "guess")).status, 401);
  await send("POST", "/api/messages", form({ from: "Kavya", text: "I won!" }));
  const { id } = await (await send("POST", "/api/bulletins")).json();
  assert.equal((await send("GET", `/call/${id}/${"0".repeat(64)}/audio`, undefined, "")).status, 404);
  assert.equal(dials.length, 0);
});

test("empty messages get a clear error", async () => {
  const { send } = setup();
  const res = await send("POST", "/api/messages", form({ from: "Kavya", text: " " }));
  assert.equal(res.status, 400);
  assert.match((await res.json()).error, /Write a message/);
});

test("call instructions escape links", () => {
  assert.match(answerXml("https://a/?x=1&y=2", "https://b", "https://c"), /x=1&#38;y=2/);
});
