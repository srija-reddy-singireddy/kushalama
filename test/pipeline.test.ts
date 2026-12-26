import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { parseChatExport } from "../src/chat-export.ts";
import { checkResult, filterNews } from "../src/filter.ts";
import { Sarvam, SarvamError } from "../src/sarvam.ts";
import { opening, spokenNumbers, writeScript } from "../src/script.ts";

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

const translated = (text: string): Reply => ({ json: { translated_text: text } });
const draft = translated("కావ్య-కి అవార్డు వచ్చింది.");
/** The Telugu put back into English, then the verdict on it. */
const checked = (same: boolean, back = "Kavya won an award.") => [translated(back), chat({ difference: same ? "none" : back, same })];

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

const sorted = (choice: string, noul = 0.02, confidence = 0.9): Reply => ({
  json: { answers: { kind: { choice, confidence }, sensitive: { noul } } },
});
const detail = (id: string, importance = 1, hold = false) => ({ id, meaning: `Item ${id}`, importance, hold });
const texts = (...all: string[]) => all.map((text, i) => ({ id: `x${i}`, from: "A", text }));
const idsOf = (items: Array<{ messageIds: string[] }>) => items.flatMap((item) => item.messageIds);

test("messages become news and held lists, biggest news first", async () => {
  const { sarvam } = fakeSarvam(
    sorted("news"), sorted("other"), sorted("news"), sorted("sensitive", 0.9),
    chat({ quiet: [], items: [detail("1"), detail("3", 3), detail("4", 3, true)] }),
  );
  const result = await filterNews(sarvam, texts("monkey", "hello", "new job", "unwell"));
  assert.deepEqual(idsOf(result.news), ["x2", "x0"]);
  assert.deepEqual(idsOf(result.held), ["x3"]);
});

test("any single doubt is enough to hold a message", async () => {
  const { sarvam } = fakeSarvam(
    sorted("news"), // the word list spots BP
    sorted("news", 0.4), // Prism thinks it may be sensitive
    sorted("other", 0.4, 0.3), // Prism isn't sure it is not news
    sorted("news"), // the chat model says hold
    sorted("news"), // the chat model gives no answer
    chat({ quiet: [], items: [detail("1"), detail("2"), detail("3"), detail("4", 1, true)] }),
    ...Array(2).fill(chat({ quiet: [], items: [] })), // asked about the last one twice more
  );
  const result = await filterNews(sarvam, texts("Naa BP ekkuva undi", "b", "c", "d", "e"));
  assert.deepEqual(result.news, []);
  assert.deepEqual(idsOf(result.held), ["x0", "x1", "x2", "x3", "x4"]);
});

test("a request to keep quiet covers the news before it, whatever the models say", async () => {
  const { sarvam } = fakeSarvam(
    sorted("news"), sorted("news"), sorted("sensitive", 0.9), sorted("news"),
    chat({ quiet: ["4"], items: [detail("1"), detail("2"), detail("3"), detail("4")] }),
  );
  const result = await filterNews(sarvam, texts("new car", "Deepa is expecting", "ammamma ki cheppoddu", "Deepa again"));
  assert.deepEqual(idsOf(result.news), ["x0"]);
  assert.deepEqual(idsOf(result.held), ["x1", "x2", "x3"]);
});

test("a private message about itself doesn't hold someone else's news", async () => {
  const { sarvam } = fakeSarvam(
    sorted("news"), sorted("sensitive", 0.9), chat({ quiet: ["2"], items: [detail("1"), detail("2", 1, true)] }),
  );
  const messages = [{ id: "x0", from: "Anil", text: "new job" }, { id: "x1", from: "Padma", text: "Naa BP ekkuva undi, amma ki cheppakandi" }];
  assert.deepEqual(idsOf((await filterNews(sarvam, messages)).news), ["x0"]);
});

test("a skipped message is asked about on its own", async () => {
  const { sarvam } = fakeSarvam(
    sorted("news"), sorted("news"), chat({ quiet: [], items: [detail("1")] }), chat({ quiet: [], items: [detail("2", 3)] }),
  );
  assert.deepEqual(idsOf((await filterNews(sarvam, texts("new car", "new job"))).news), ["x1", "x0"]);
});

test("a chat with only greetings never reaches the chat model", async () => {
  const { sarvam, requests } = fakeSarvam(sorted("other"));
  assert.deepEqual(await filterNews(sarvam, texts("Good morning")), { news: [], held: [] });
  assert.equal(requests.length, 1);
});

test("an empty chat makes no request", async () => {
  const { sarvam, requests } = fakeSarvam();
  assert.deepEqual(await filterNews(sarvam, []), { news: [], held: [] });
  assert.equal(requests.length, 0);
});

test("a clean draft is used as it is, after saying a computer is speaking", async () => {
  const { sarvam, requests } = fakeSarvam(draft);
  const script = await writeScript(sarvam, news, { clonedVoiceOf: "సృజ" });
  assert.equal(requests.length, 1);
  assert.ok(script.startsWith(opening({ clonedVoiceOf: "సృజ" })));
  assert.match(script, /కంప్యూటర్/);
  assert.match(script, /కావ్య\u200cకి అవార్డు వచ్చింది/);
});

test("a draft with digits is repaired, and a repair that changes the facts is refused", async () => {
  const digits = translated("కావ్యకి 3 అవార్డులు వచ్చాయి.");
  const wrong = chat({ telugu_script: "కావ్యకి ప్రమోషన్ వచ్చింది." });
  const right = chat({ telugu_script: "కావ్యకి మూడు అవార్డులు వచ్చాయి." });
  const { sarvam } = fakeSarvam(digits, wrong, ...checked(false, "a promotion"), right, ...checked(true));
  const script = await writeScript(sarvam, news);
  assert.match(script, /మూడు/);
  assert.doesNotMatch(script, /ప్రమోషన్/);
});

test("numbers become words before they are translated", () => {
  assert.equal(spokenNumbers("Won on 20 December 2026."), "Won on twenty December.");
  assert.equal(spokenNumbers("Paid 1,25,500 for 3 tickets on January 5th, 2027"), "Paid one lakh twenty five thousand five hundred for three tickets on January five");
});

test("gives up if a draft can't be repaired", async () => {
  const bad = chat({ telugu_script: "hello" });
  const { sarvam } = fakeSarvam(translated("hello"), bad, bad, bad);
  await assert.rejects(writeScript(sarvam, news), /usable script/);
});

test("retries when busy, but not on a bad key", async () => {
  const busy = fakeSarvam({ status: 429, json: {} }, { json: { audio_b64: Buffer.from("hi").toString("base64") } });
  assert.equal((await busy.sarvam.speakCloned("నమస్కారం", "svc-1")).toString(), "hi");

  const denied = fakeSarvam({ status: 403, json: {} });
  await assert.rejects(denied.sarvam.speakStock("నమస్కారం"), SarvamError);
  assert.equal(denied.requests.length, 1);
});
