// Usage: npm run bulletin -- samples/family-chat.txt hi-IN
// Leave out the language for Telugu.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { parseChatExport } from "../src/chat-export.ts";
import { sarvamFromEnv, scriptOptions, speak } from "../src/env.ts";
import { filterNews } from "../src/filter.ts";
import { writeScripts } from "../src/script.ts";

const path = process.argv[2] ?? "samples/family-chat.txt";
const sarvam = sarvamFromEnv();

const messages = parseChatExport(await readFile(path, "utf8"));
const { news, held } = await filterNews(sarvam, messages);
console.log(`${messages.length} messages, ${news.length} to read out, ${held.length} held for a person`);
for (const item of news) console.log(`  + ${item.summary}`);
for (const item of held) console.log(`  ! ${item.summary}`);

if (news.length > 0) {
  const { scripts, unsaid } = await writeScripts(sarvam, news, [process.argv[3] ?? "te-IN"], scriptOptions());
  for (const item of unsaid) console.log(`  ? ${item.summary}`);
  if (!scripts[0]) throw new Error("None of it could be put into words safely");
  const { script, language } = scripts[0];
  const audio = await speak(sarvam, script, language);
  await mkdir("out", { recursive: true });
  await writeFile("out/bulletin.txt", script);
  await writeFile("out/bulletin.mp3", audio);
  console.log(`\n${script}\n\nSaved out/bulletin.mp3`);
}
