import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { deflateRawSync } from "node:zlib";
import { chatText } from "../public/chat-file.js";
import { parseChatExport } from "../src/chat-export.ts";
import { MESSAGES } from "../src/judges.ts";
import { checkResult, filterNews } from "../src/filter.ts";
import { Sarvam, SarvamError } from "../src/sarvam.ts";
import { LANGUAGES } from "../src/languages.ts";
import { numbersIn, opening, scriptProblem, spokenNumbers, writeScripts } from "../src/script.ts";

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
const checked = (same: boolean, back = "Kavya won an award."): Reply[] => [translated(back), { json: { answers: { same: { noul: same ? 0.97 : 0.03 } } } }];

test("reads an Android export and skips system lines and media", async () => {
  const messages = parseChatExport(await readFile("samples/family-chat.txt", "utf8"));
  assert.equal(messages.length, 22);
  assert.deepEqual(messages[0], { id: "m1", from: "Lakshmi", text: "Good morning 🌞🌹", at: Date.UTC(2026, 11, 24, 7, 1) });
});

test("reads an iOS export with a message over two lines", () => {
  const messages = parseChatExport("[24/12/26, 8:15:01\u202fPM] Anil: New job!\nStarts in January\n\u200e[24/12/26, 8:16:00\u202fPM] Asha: \u200eimage omitted");
  assert.deepEqual(messages, [{ id: "m1", from: "Anil", text: "New job!\nStarts in January", at: Date.UTC(2026, 11, 24, 20, 15) }]);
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

test("a Telugu message the model only copies is translated instead", async () => {
  const copy = { ...detail("1"), meaning: "మేము తిరుపతి వెళ్తున్నాం." };
  const { sarvam } = fakeSarvam(
    sorted("news"), ...Array(3).fill(chat({ quiet: [], items: [copy] })), translated("We are going to Tirupati."),
  );
  const { news } = await filterNews(sarvam, texts(copy.meaning));
  assert.equal(news[0]?.summary, "News from A: We are going to Tirupati.");
});

test("follow-ups are joined into one update, but never another person's, and one doubt holds it all", async () => {
  const from = (...names: string[]) => names.map((name, i) => ({ id: `x${i}`, from: name, text: `text ${i}` }));
  const joined = { ...detail("1", 2), meaning: "Asha is buying a car and paid 24 lakhs.", with: ["2", "3", "4", "9"] };
  const calm = fakeSarvam(sorted("news"), sorted("news"), sorted("other"), sorted("news"), chat({ quiet: [], items: [joined, { ...detail("2", 3), with: ["1"] }, detail("4")] }));
  const { news } = await filterNews(calm.sarvam, from("Asha", "Asha", "Asha", "Ravi"));
  assert.deepEqual(news, [{ messageIds: ["x0", "x1", "x2"], summary: joined.meaning }, { messageIds: ["x3"], summary: "Item 4" }]);
  const doubt = fakeSarvam(sorted("news"), sorted("sensitive", 0.9), chat({ quiet: [], items: [{ ...detail("1"), with: ["2"] }, detail("2")] }));
  const result = await filterNews(doubt.sarvam, from("Asha", "Asha"));
  assert.deepEqual([result.news, idsOf(result.held)], [[], ["x0", "x1"]]);
});

test("a follow-up counts as used when the news says what it said, even if the model doesn't mention it", async () => {
  const told = { ...detail("1"), meaning: "Asha is buying a new car and has given a downpayment of 24 lakhs." };
  const ask = async (...said: string[]) => {
    const { sarvam } = fakeSarvam(sorted("news"), ...said.map(() => sorted("other")), chat({ quiet: [], items: [told] }));
    const { news, held } = await filterNews(sarvam, ["I am buying a new car", ...said].map((text, i) => ({ id: `x${i}`, from: "Asha", text })));
    return [idsOf(news), idsOf(held)];
  };
  assert.deepEqual(await ask("Infact i even gave downpayment", "Of 24 Lakhs", "Good morning", "New one"), [["x0", "x1", "x2"], []]);
  assert.deepEqual(await ask("24 lakhs for the hospital"), [[], ["x0", "x1"]], "and its words are checked too");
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
  const script = (await writeScripts(sarvam, news, ["te-IN"], { clonedVoiceOf: "సృజ" })).scripts[0]!.script;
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
  const script = (await writeScripts(sarvam, news)).scripts[0]!.script;
  assert.match(script, /మూడు/);
  assert.doesNotMatch(script, /ప్రమోషన్/);
});

test("numbers become words before they are translated", () => {
  assert.equal(spokenNumbers("Won on 20 December 2026."), "Won on twenty December.");
  assert.equal(spokenNumbers("Paid 1,25,500 for 3 tickets on January 5th, 2027"), "Paid one lakh twenty five thousand five hundred for three tickets on January five");
});

test("news that can't be said safely is left for a person", async () => {
  const bad = chat({ telugu_script: "hello" });
  const { sarvam } = fakeSarvam(translated("hello"), bad, bad, bad);
  assert.deepEqual(await writeScripts(sarvam, news), { scripts: [], read: [], later: [], unsaid: news });
});

test("retries when busy, but not on a bad key", async () => {
  const busy = fakeSarvam({ status: 429, json: {} }, { json: { audio_b64: Buffer.from("hi").toString("base64") } });
  assert.equal((await busy.sarvam.speakCloned("నమస్కారం", "svc-1")).toString(), "hi");

  const denied = fakeSarvam({ status: 403, json: {} });
  await assert.rejects(denied.sarvam.speakStock("నమస్కారం"), SarvamError);
  assert.equal(denied.requests.length, 1);
});

test("another language falls back to the plainer draft when the casual one changes the facts", async () => {
  const { sarvam, requests } = fakeSarvam(
    translated("काव्या को प्रमोशन मिला।"), ...checked(false, "Kavya got a promotion."), translated("काव्या-ने पुरस्कार जीता।"), ...checked(true));
  const { scripts, read } = await writeScripts(sarvam, news, ["hi-IN"], { greeting: "అమ్మమ్మా" });
  assert.equal(scripts[0]!.language, "hi-IN");
  assert.ok(scripts[0]!.script.startsWith(opening({}, "hi-IN")), "the Telugu greeting stays out of Hindi");
  assert.match(scripts[0]!.script, /काव्या ने पुरस्कार जीता/);
  assert.deepEqual(read, news);
  assert.match(String(requests[0]!.init.body), /classic-colloquial/);
});

test("a changed amount is refused without asking a model", async () => {
  const paid = [{ messageIds: ["m1"], summary: "Ravi paid 1,25,000 rupees." }];
  const { sarvam, requests } = fakeSarvam(
    translated("रवि ने एक लाख पचास हज़ार रुपये दिए।"), translated("Ravi paid one lakh fifty thousand rupees."),
    translated("रवि ने एक लाख पच्चीस हज़ार रुपये दिए।"), ...checked(true, "Ravi paid one lakh twenty-five thousand rupees."));
  assert.match((await writeScripts(sarvam, paid, ["hi-IN"])).scripts[0]!.script, /पच्चीस/);
  assert.equal(requests.length, 5);
});

test("numbers are compared by value, not by how they are written", () => {
  for (const [a, b] of [["1,25,000", "one lakh and twenty-five thousand"], ["1.25 lakh", "125000"], ["14 February", "the fourteenth of February"], ["21st", "twenty-first"], ["a car", "one car"], ["3 cars, 4 bikes", "four bikes and three cars"]] as const) {
    assert.deepEqual(numbersIn(a), numbersIn(b), a);
  }
  assert.notDeepEqual(numbersIn("one lakh fifty thousand"), numbersIn("1,25,000"));
});

test("private news is held in every language, and a death is never dropped, even when the models see nothing wrong", async () => {
  const chats: Record<string, Array<[string, string]>> = JSON.parse(await readFile("samples/languages.json", "utf8"));
  const quiet = Object.values(chats).map((chat) => chat[1]![1]);
  const all = [...quiet, "Kaku mara gechen kal rate", "मामा का निधन हो गया"];
  for (const text of all) {
    const dropped = !quiet.includes(text);
    const { sarvam } = fakeSarvam(sorted(dropped ? "other" : "news", 0.02, 0.99), chat({ quiet: [], items: [detail("1")] }));
    assert.deepEqual(idsOf((await filterNews(sarvam, texts(text))).held), ["x0"], text);
  }
});

test("every language's own phrases can be spoken, and a script with stray letters can't", () => {
  for (const [code, { opening, closing, checkIn }] of Object.entries(LANGUAGES)) {
    assert.equal(scriptProblem(`${opening} ${closing}`, code), null, code);
    assert.equal(scriptProblem(checkIn, code), null, `${code} check-in`);
  }
  assert.match(scriptProblem("কাव्याকে প্রশংসা করেন।", "bn-IN")!, /not Bengali/);
});

test("exports from phones set to other regions are read with the right dates", () => {
  const at = Date.UTC(2026, 11, 4, 20, 15), now = Date.UTC(2026, 11, 28);
  for (const [first, second] of [
    ["04/12/26, 8:15 pm - A: x", "05/12/26, 9:00 am - A: y"], ["12/4/26, 8:15 PM - A: x", "12/13/26, 9:00 AM - A: y"],
    ["04.12.26, 20:15 - A: x", "05.12.26, 09:00 - A: y"], ["2026-12-04, 20:15 - A: x", "2026-12-05, 09:00 - A: y"],
    ["[04/12/2026, 20:15:09] A: x", "[05/12/2026, 09:00:00] A: y"], ["04/12/2026, 8:15\u202fp.m. - A: x", "05/12/2026, 9:00\u202fa.m. - A: y"],
  ]) assert.equal(parseChatExport(`${first}\n${second}`, now)[0]?.at, at, first);
});

test("captions are kept, and notices, numbers and invisible marks are not", () => {
  const messages = parseChatExport([
    "\u200e[24/12/26, 8:00:00 PM] Family: \u200eMessages and calls are end-to-end encrypted.",
    "[24/12/26, 8:01:00 PM] Asha: Our new car \u200eimage omitted", "[24/12/26, 8:02:00 PM] ~\u202fRavi: Lovely \u200e<This message was edited>",
    "24/12/26, 8:03 pm - +91 98765 43210: Hello", "24/12/26, 8:04 pm - Asha: IMG-1.jpg (file attached)\nAt the beach",
    '24/12/26, 8:05 pm - Asha changed the group name to "Trip: 2026"', "24/12/26, 8:06 pm - Asha: null",
  ].join("\n"));
  assert.deepEqual(messages.map((m) => [m.from, m.text]), [["Asha", "Our new car"], ["Ravi", "Lovely"], ["Someone", "Hello"], ["Asha", "At the beach"]]);
});

test("the chat is taken out of a zip on the phone, and the media beside it is ignored", async () => {
  const chat = "24/12/26, 8:15 pm - Anil: కొత్త జాబ్!\n".repeat(50);
  const zip = zipOf({ "IMG-1.jpg": "x".repeat(5000), "notes.txt": "y".repeat(9000), "WhatsApp Chat with Home.txt": chat });
  assert.equal(await chatText(zip), chat);
  assert.equal(await chatText(new File([chat], "chat.txt")), chat);
  await assert.rejects(chatText(new File(["%PDF-1.7"], "a.pdf")), /Choose the file/);
  await assert.rejects(chatText(zip.slice(0, 60) as File), /couldn't be opened/);
  await assert.rejects(chatText(zipOf({ "a.jpg": "x" })), /no chat/);
  await assert.rejects(chatText(zip, 1000), /couldn't be opened/);
  const lying = Buffer.from(await zip.arrayBuffer());
  for (let entry = lying.indexOf("PK\u0001\u0002"); entry >= 0; entry = lying.indexOf("PK\u0001\u0002", entry + 4)) lying.writeUInt32LE(10, entry + 24);
  await assert.rejects(chatText(new File([lying], "chat.zip"), 1000), /couldn't be opened/, "what it unpacks to counts, not what it says");
});

function zipOf(files: Record<string, string>): File {
  const parts: Buffer[] = [], list: Buffer[] = [];
  let at = 0;
  for (const [name, text] of Object.entries(files)) {
    const [title, full] = [Buffer.from(name), Buffer.from(text)];
    const packed = deflateRawSync(full);
    const head = Buffer.alloc(30), entry = Buffer.alloc(46);
    head.writeUInt32LE(0x04034b50); head.writeUInt16LE(8, 8); head.writeUInt16LE(title.length, 26);
    entry.writeUInt32LE(0x02014b50); entry.writeUInt16LE(8, 10); entry.writeUInt32LE(packed.length, 20);
    entry.writeUInt32LE(full.length, 24); entry.writeUInt16LE(title.length, 28); entry.writeUInt32LE(at, 42);
    parts.push(head, title, packed); list.push(entry, title);
    at += 30 + title.length + packed.length;
  }
  const end = Buffer.alloc(22), names = Buffer.concat(list);
  end.writeUInt32LE(0x06054b50); end.writeUInt32LE(names.length, 12); end.writeUInt32LE(at, 16);
  return new File([Buffer.concat([...parts, names, end])], "chat.zip");
}

test("a near tie counts as news, and a message someone asked for is never skipped, but illness still waits", async () => {
  const tie: Reply = { json: { answers: { kind: { choice: "other", confidence: 0.25, probabilities: { news: 0.49 } }, sensitive: { noul: 0.02 } } } };
  const near = fakeSarvam(tie, chat({ quiet: [], items: [detail("1")] }));
  assert.deepEqual(idsOf((await filterNews(near.sarvam, texts("first rank vachindi"))).news), ["x0"]);
  const wanted = (text: string) => texts(text).map((m) => ({ ...m, wanted: true }));
  const asked = fakeSarvam(sorted("other"), chat({ quiet: [], items: [detail("1")] }));
  assert.deepEqual(idsOf((await filterNews(asked.sarvam, wanted("navi gaadi"))).news), ["x0"]);
  const ill = fakeSarvam(sorted("other", 0.9), chat({ quiet: [], items: [detail("1")] }));
  assert.deepEqual(idsOf((await filterNews(ill.sarvam, wanted("nanna is unwell"))).held), ["x0"]);
});

test("in a new judge's family, only the private message is held back", async () => {
  const { sarvam } = fakeSarvam(
    sorted("other"), sorted("news"), sorted("news"), sorted("news"), sorted("sensitive", 0.9),
    chat({ quiet: ["5"], items: [detail("2"), detail("3"), detail("4"), detail("5", 1, true)] }),
  );
  const result = await filterNews(sarvam, MESSAGES.map(([from, text], i) => ({ id: `x${i}`, from, text })));
  assert.deepEqual([idsOf(result.news), idsOf(result.held)], [["x1", "x2", "x3"], ["x4"]]);
});
