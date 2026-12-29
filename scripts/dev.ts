// Usage: npm run dev
// Runs the website on this computer without a Supabase account. Data stays in private/dev, and
// sign-in codes are printed here instead of being emailed. It only listens on this computer.
import { mkdirSync } from "node:fs";
import { createApp } from "../src/app.ts";
import { dailyLimits, sarvamFromEnv, telegramFromEnv, voicesFromEnv } from "../src/env.ts";
import { Store } from "../src/store.ts";
import { Vault } from "../src/vault.ts";
import { readAssets, readPages, serve } from "../src/web.ts";
import { LocalAuth, LocalFiles, localDatabase } from "../test/local.ts";

const port = Number(process.env.DEV_PORT ?? 3001);
const publicUrl = `http://localhost:${port}`;
mkdirSync("private/dev", { recursive: true });
const { db } = await localDatabase("private/dev/database");

const bot = telegramFromEnv();
const app = createApp({
  ...bot,
  sarvam: sarvamFromEnv(),
  store: new Store(db, new LocalFiles("private/dev/files"), new Vault("not a secret, only for this computer")),
  auth: new LocalAuth(db, (_, code) => console.log(`Sign-in code: ${code}`)),
  voiceFor: voicesFromEnv(),
  callRules: { perDay: 0, sitePerDay: 0, onlyTo: [] },
  secret: "only for this computer",
  publicUrl,
  judgeLogin: process.env.JUDGE_LOGIN === "yes",
  limits: dailyLimits(),
  pages: readPages(process.env.CONTACT_EMAIL),
  assets: readAssets(),
});

await serve(app.fetch, port, publicUrl, { host: "localhost" });
void bot.telegram?.poll(app.onTelegram);
console.log(`Open ${publicUrl}. This is a local copy: sign-in codes are printed here.`);
