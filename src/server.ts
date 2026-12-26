import { createApp } from "./app.ts";
import { SupabaseAuth } from "./auth.ts";
import { connect } from "./db.ts";
import { callRules, databaseCa, dailyLimits, instagramFromEnv, phoneFromEnv, required, sarvamFromEnv, scriptOptions, speak, telegramFromEnv } from "./env.ts";
import { SupabaseFiles } from "./files.ts";
import { logError } from "./log.ts";
import { Store } from "./store.ts";
import { readAssets, readPages, serve } from "./web.ts";

const port = Number(process.env.PORT ?? 3000);
const publicUrl = (process.env.PUBLIC_URL ?? `http://localhost:${port}`).replace(/\/$/, "");
const supabase = required("SUPABASE_URL").replace(/\/$/, "");
const { db } = connect(required("DATABASE_URL"), databaseCa());

const phone = phoneFromEnv(publicUrl);
const rules = callRules();
const bot = await telegramFromEnv();
const app = createApp({
  ...bot,
  ...instagramFromEnv(),
  sarvam: sarvamFromEnv(),
  store: new Store(db, new SupabaseFiles(supabase, required("SUPABASE_SECRET_KEY"))),
  auth: new SupabaseAuth(supabase, required("SUPABASE_PUBLISHABLE_KEY")),
  ...(phone ? { phone } : {}),
  callRules: rules,
  speak,
  scriptOptions: scriptOptions(),
  secret: required("APP_SECRET"),
  publicUrl,
  limits: dailyLimits(),
  pages: readPages(),
  assets: readAssets(),
});

await serve(app.fetch, port, publicUrl);
void bot.telegram?.poll(app.onTelegram);
setInterval(() => app.callDue().catch(logError), 60_000);
console.log(`Listening on ${port}. Calling is ${!phone ? "off" : rules.onlyTo ? `limited to ${rules.onlyTo.length} test phone(s)` : "on"}.`);
