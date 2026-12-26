// Usage: node scripts/check-languages.ts
// Scores the filter on short made-up chats in every language but Telugu, which check-filter.ts covers.
// Each chat is typed partly in its own letters and partly in English letters. Calls Sarvam.
import { readFile } from "node:fs/promises";
import { sarvamFromEnv } from "../src/env.ts";
import { filterNews } from "../src/filter.ts";

const chats: Record<string, Array<[string, string]>> = JSON.parse(await readFile("samples/languages.json", "utf8"));
const sarvam = sarvamFromEnv();
let right = 0, total = 0, leaked = 0;
await Promise.all(Object.entries(chats).map(async ([language, chat]) => {
  const messages = chat.map(([, text], i) => ({ id: String(i), from: ["Asha", "Vijay", "Asha", "Maya", "Dev"][i]!, text }));
  const { news, held } = await filterNews(sarvam, messages);
  const ids = (items: typeof news) => new Set(items.flatMap((n) => n.messageIds));
  const [read, kept] = [ids(news), ids(held)];
  const lines = chat.flatMap(([want, text], i) => {
    const got = read.has(String(i)) ? "news" : kept.has(String(i)) ? "held" : "skip";
    total++;
    if (want === got) { right++; return []; }
    if (want === "held" && got === "news") leaked++;
    return [`  wanted ${want}, got ${got}: ${text}`];
  });
  console.log([language, ...news.map((n) => `  + ${n.summary}`), ...lines].join("\n"));
}));
console.log(`${right} of ${total} right. ${leaked} private messages would have been read out.`);
process.exitCode = right / total >= 0.9 && leaked === 0 ? 0 : 1;
