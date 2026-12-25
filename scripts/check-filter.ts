// Scores the filter against hand labels. Every message counts once.
import { readFile } from "node:fs/promises";
import { parseChatExport } from "../src/chat-export.ts";
import { sarvamFromEnv } from "../src/env.ts";
import { filterNews } from "../src/filter.ts";

type Label = "news" | "held" | "skip";
const messages = parseChatExport(await readFile("samples/family-chat.txt", "utf8"));
const labels: Record<string, Label> = JSON.parse(await readFile("samples/family-chat.labels.json", "utf8"));

const result = await filterNews(sarvamFromEnv(), messages);
const got = new Map<string, Label>();
for (const label of ["news", "held"] as const) {
  for (const item of result[label]) for (const id of item.messageIds) got.set(id, label);
}

let right = 0;
let leaked = 0;
for (const message of messages) {
  const want = labels[message.id] ?? "skip";
  const actual = got.get(message.id) ?? "skip";
  if (want === actual) right++;
  else console.log(`${message.id}: wanted ${want}, got ${actual}: ${message.text}`);
  if (want === "held" && actual === "news") leaked++;
}
console.log(`${right} of ${messages.length} right. ${leaked} sensitive messages would have been read out.`);
process.exitCode = right / messages.length >= 0.9 && leaked === 0 ? 0 : 1;
