// Usage: npm run bulletin -- samples/family-chat.txt
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { parseChatExport } from "../src/chat-export.ts";
import { env, sarvamFromEnv } from "../src/env.ts";
import { filterNews } from "../src/filter.ts";
import { writeScript } from "../src/script.ts";

const path = process.argv[2] ?? "samples/family-chat.txt";
const sarvam = sarvamFromEnv();
if (env.voiceId && !env.senderName) throw new Error("Set SENDER_NAME so the bulletin can say whose voice it is");

const messages = parseChatExport(await readFile(path, "utf8"));
const { news, held } = await filterNews(sarvam, messages);
console.log(`${messages.length} messages, ${news.length} to read out, ${held.length} held for a person`);
for (const item of news) console.log(`  + ${item.summary}`);
for (const item of held) console.log(`  ! ${item.summary}`);

if (news.length > 0) {
  const script = await writeScript(sarvam, news, {
    greeting: env.greeting,
    ...(env.voiceId ? { clonedVoiceOf: env.senderName } : {}),
  });
  const audio = env.voiceId ? await sarvam.speakCloned(script, env.voiceId) : await sarvam.speakStock(script);
  await mkdir("out", { recursive: true });
  await writeFile("out/bulletin.txt", script);
  await writeFile("out/bulletin.wav", audio);
  console.log(`\n${script}\n\nSaved out/bulletin.wav`);
}
