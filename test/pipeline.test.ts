import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { parseChatExport } from "../src/chat-export.ts";
import { checkResult, filterNews } from "../src/filter.ts";
import { Sarvam, SarvamError } from "../src/sarvam.ts";
import { opening, writeScript } from "../src/script.ts";

type Reply = { status?: number; json: unknown };

/** A Sarvam client whose network replies are scripted. Nothing here calls the real API. */
function fakeSarvam(...replies: Reply[]) {
  const requests: Array<{ url: string; init: RequestInit }> = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    requests.push({ url, init });
    const reply = replies.shift();
    if (!reply) throw new Error("Unexpected extra request");
    return Response.json(reply.json, { status: reply.status ?? 200 });
  }) as typeof fetch;
  return { sarvam: new Sarvam({ apiKey: "test", fetch: fetchImpl, retryDelayMs: 0 }), requests };
}

const chat = (value: unknown): Reply => ({
  json: { choices: [{ finish_reason: "stop", message: { content: JSON.stringify(value) } }] },
});

const news = [{ messageIds: ["m1"], summary: "Kavya won an award." }];

test("reads an Android export and skips system lines and media", async () => {
  const messages = parseChatExport(await readFile("samples/family-chat.txt", "utf8"));
  assert.equal(messages.length, 22);
  assert.deepEqual(messages[0], { id: "m1", from: "Lakshmi", text: "Good morning 🌞🌹" });
});

test("reads an iOS export with a message over two lines", () => {
  const messages = parseChatExport("[24/12/26, 8:15:01\u202fPM] Anil: New job!\nStarts in January\n\u200e[24/12/26, 8:16:00\u202fPM] Asha: \u200eimage omitted");
  assert.deepEqual(messages, [{ id: "m1", from: "Anil", text: "New job!\nStarts in January" }]);
});

test("a message in both lists is held, and invented ids are dropped", () => {
  const messages = [{ id: "m1", from: "A", text: "x" }, { id: "m2", from: "B", text: "y" }];
  const result = checkResult(
    {
      news: [{ messageIds: ["m1"], summary: "One" }, { messageIds: ["m2", "m9"], summary: "Two" }, { messageIds: ["m9"], summary: "Fake" }],
      held: [{ messageIds: ["m1"], summary: "One" }],
    },
    messages,
  );
  assert.deepEqual(result.news, [{ messageIds: ["m2"], summary: "Two" }]);
  assert.equal(result.held.length, 1);
});

test("an empty chat makes no request", async () => {
  const { sarvam, requests } = fakeSarvam();
  assert.deepEqual(await filterNews(sarvam, []), { news: [], held: [] });
  assert.equal(requests.length, 0);
});

test("a script with English letters is sent back, and the opening says a computer is speaking", async () => {
  const { sarvam, requests } = fakeSarvam(chat({ script: "Kavya కి బహుమతి" }), chat({ script: "కావ్యకి బహుమతి వచ్చింది." }));
  const script = await writeScript(sarvam, news, { clonedVoiceOf: "సృజ" });
  assert.equal(requests.length, 2);
  assert.match(String(requests[1]?.init.body), /English letters/);
  assert.ok(script.startsWith(opening({ clonedVoiceOf: "సృజ" })));
  assert.match(script, /కంప్యూటర్/);
});

test("gives up after three unusable scripts", async () => {
  const bad = chat({ script: "hello" });
  const { sarvam } = fakeSarvam(bad, bad, bad);
  await assert.rejects(writeScript(sarvam, news), /not in Telugu script/);
});

test("retries when busy, but not on a bad key", async () => {
  const busy = fakeSarvam({ status: 429, json: {} }, { json: { audio_b64: Buffer.from("hi").toString("base64") } });
  assert.equal((await busy.sarvam.speakCloned("నమస్కారం", "svc-1")).toString(), "hi");

  const denied = fakeSarvam({ status: 403, json: {} });
  await assert.rejects(denied.sarvam.speakStock("నమస్కారం"), SarvamError);
  assert.equal(denied.requests.length, 1);
});
