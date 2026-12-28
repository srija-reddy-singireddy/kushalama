// Usage: node scripts/make-sample.ts [a voice for the reply]
//        node scripts/make-sample.ts languages
// Runs a made-up family's chat through the real filter, script and voice, and saves the result in
// public/ for the front page and "Try a sample family". Calls Sarvam.
import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { sarvamFromEnv } from "../src/env.ts";
import { filterNews } from "../src/filter.ts";
import { inBatches } from "../src/batches.ts";
import { DEFAULT_LANGUAGE, LANGUAGES } from "../src/languages.ts";
import { writeScripts } from "../src/script.ts";

const CHAT: Array<{ from: string; text: string; photo?: string }> = [
  { from: "Suresh", text: "Good morning all 🌞🌹" },
  { from: "Suresh", text: "Forwarded: Drinking warm water with jeera every morning cures 14 diseases!!" },
  { from: "Lakshmi", text: "Meena won first prize in drawing!", photo: "sample-certificate.png" },
  { from: "Kavya", text: "Super Meena! 👏" },
  { from: "Anil", text: "Naaku kotha job vachindi! Hyderabad lo, January lo join avtunna" },
  { from: "Varun", text: "Naa BP konchem ekkuva undi, amma ki cheppakandi" },
  { from: "Ramesh", text: "మేము ఈ ఆదివారం తిరుపతి వెళ్తున్నాం. టికెట్లు దొరికాయి." },
  { from: "Kavya", text: "wifi password enti" },
];
const REPLY = "అబ్బా, చాలా సంతోషంగా ఉంది! అనిల్, ఆదివారం ఫోన్ చెయ్యి.";

const sarvam = sarvamFromEnv();
const folder = new URL("../public/", import.meta.url);
// The same two pieces of news in every other language, for the front page.
if (process.argv[2] === "languages") {
  const news = ["Meena won first prize in a district drawing competition.", "Anil got a new job in Hyderabad and is starting in January."]
    .map((summary) => ({ messageIds: [], summary }));
  const others = Object.keys(LANGUAGES).filter((code) => code !== DEFAULT_LANGUAGE);
  const { scripts, unsaid } = await writeScripts(sarvam, news, others);
  if (unsaid.length > 0) throw new Error("Some of it couldn't be put into words safely. Run it again.");
  await inBatches(scripts, 3, async ({ language, script }) => {
    writeFileSync(new URL(`sample-${language}.mp3`, folder), await sarvam.speakStock(script, language));
  });
  writeFileSync(new URL("sample-languages.json", folder), JSON.stringify(Object.fromEntries(scripts.map((s) => [s.language, s.script])), null, 1));
  for (const { language, script } of scripts) console.log(language, script);
  process.exit();
}

const start = Date.parse("2026-12-20T09:00:00+05:30");
const at = (minutes: number) => new Date(start + minutes * 60_000).toISOString();

const messages = await Promise.all(CHAT.map(async ({ from, text, photo }, i) => {
  let read = text;
  if (photo) {
    const bytes = new Uint8Array(readFileSync(new URL(photo, folder)));
    const [seen, words] = await Promise.all([
      sarvam.describePhoto(bytes, "image/png"), sarvam.readDocument(new Blob([bytes], { type: "image/png" }), photo),
    ]);
    read += `\n[Photo: ${seen}\nWords on it:\n${words}]`;
  }
  return { id: randomUUID(), from, text: read, shown: text, photo: photo ?? null, voice: false, mine: from === "Lakshmi", at: at(i * 7) };
}));

const { news, held } = await filterNews(sarvam, messages);
const { scripts, read, later, unsaid } = await writeScripts(sarvam, news);
const { script, language } = scripts[0]!;
const [audio, replyAudio, english] = await Promise.all([
  sarvam.speakStock(script, language), sarvam.speakStock(REPLY, language, process.argv[2]), sarvam.toEnglish(REPLY),
]);
writeFileSync(new URL("sample-bulletin.mp3", folder), audio);
writeFileSync(new URL("sample-reply.mp3", folder), replyAudio);

const bulletinId = randomUUID();
const item = (summary: string, status: string) => ({ id: randomUUID(), summary, status, canDecide: status !== "read" });
const inNews = new Set([...news, ...held].flatMap((n) => n.messageIds));
const members = ["Lakshmi", "Suresh", "Anil", "Varun", "Kavya", "Ramesh"].map((name, i) => (
  { id: randomUUID(), name, role: i === 0 ? "owner" : "member", me: i === 0 }));
writeFileSync(new URL("sample-family.json", folder), JSON.stringify({
  chat: {
    messages: messages.map(({ text: _, ...m }) => ({ ...m, source: "export", bulletinId })), waiting: 0, approved: 0, callable: [], groups: [], instagram: false, whatsapp: null,
    reporter: { id: members[0]!.id, name: members[0]!.name, me: true, days: 3, exportedAt: at(60), due: false, messages: messages.length },
    bulletins: [{
      id: bulletinId, at: at(60), recordings: [{ id: randomUUID(), language, script, listenerId: null, listener: null }], calls: [],
      news: [...read.map((n) => item(n.summary, "read")), ...later.map((n) => item(n.summary, "approved")), ...[...unsaid, ...held].map((n) => item(n.summary, "held"))],
      skipped: messages.filter((m) => !inNews.has(m.id)).map(({ id, from, shown }) => ({ id, from, shown })),
      replies: [{ id: randomUUID(), at: at(190), text: REPLY, english, language, from: "Ammamma", forNames: ["Anil"] }],
    }],
  },
  people: {
    members,
    listeners: [{ id: randomUUID(), name: "Ammamma", phone: "+91 00000 00000", language: "te-IN", callTime: "18:30", autoCall: false, agreed: true }],
  },
}, null, 1));
console.log(script, "\n", news.map((n) => n.summary), held.map((n) => n.summary), english);
