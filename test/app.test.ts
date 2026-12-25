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
function setup() {
  const dials: Array<{ to: string; answer_url: string }> = [];
  const sarvamFetch = (async (url: string, init: RequestInit) => {
    if (url.endsWith("/speech-to-text")) return Response.json({ transcript: "చాలా సంతోషం", language_code: "te-IN" });
    const body = JSON.parse(String(init.body));
    const ids = body.messages[1].content.match(/[0-9a-f-]{36}/g) ?? [];
    const reply =
      body.response_format.json_schema.name === "family_news"
        ? { news: [{ messageIds: [ids[0]], summary: "Kavya won an award." }], held: [] }
        : { script: "కావ్యకి బహుమతి వచ్చింది." };
    return Response.json({ choices: [{ finish_reason: "stop", message: { content: JSON.stringify(reply) } }] });
  }) as typeof fetch;

  const app = createApp({
    sarvam: new Sarvam({ apiKey: "test", fetch: sarvamFetch }),
    store: new Store(mkdtempSync(join(tmpdir(), "app-"))),
    phone: new Phone({
      authId: "id", authToken: "token", from: "+911100000000", to: "+919900000000",
      fetch: (async (_url: string, init: RequestInit) => {
        dials.push(JSON.parse(String(init.body)));
        return Response.json({ request_uuid: "call-1" });
      }) as typeof fetch,
    }),
    speak: async () => new Uint8Array([1, 2, 3]),
    scriptOptions: {},
    familyCode: "mango", secret: "s", publicUrl: BASE, page: "<p>page</p>",
    fetch: (async () => new Response(new Uint8Array([4, 5]))) as typeof fetch,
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

  await send("POST", recordedUrl, form({ RecordUrl: "https://media.example/r.mp3" }), "");
  const state = await (await send("GET", "/api/state")).json();
  assert.equal(state.bulletins[0].reply.text, "చాలా సంతోషం");
  assert.equal(state.waiting.length, 0);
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
