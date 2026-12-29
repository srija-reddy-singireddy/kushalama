import { createApp } from "./app.ts";
import { SupabaseAuth } from "./auth.ts";
import { connect } from "./db.ts";
import { callRulesFromEnv, chargingFromEnv, databaseCa, dailyLimits, demoFromEnv, googleFromEnv, instagramFromEnv, paymentsFromEnv, phoneFromEnv, required, sarvamFromEnv, telegramFromEnv, vaultFromEnv, voicesFromEnv, whatsappFromEnv } from "./env.ts";
import { SupabaseFiles } from "./files.ts";
import { linkOldFollowups } from "./followups.ts";
import { logError } from "./log.ts";
import { checkKey, sealOldFiles, sealOldRows } from "./seal-old.ts";
import { productionProblem } from "./settings.ts";
import { Store } from "./store.ts";
import { readAssets, readPages, serve } from "./web.ts";

const problem = productionProblem(process.env);
if (problem) {
  console.error(`Not starting. ${problem}`);
  process.exit(1);
}

const port = Number(process.env.PORT ?? 3000);
const publicUrl = (process.env.PUBLIC_URL ?? `http://localhost:${port}`).replace(/\/$/, "");
const supabase = required("SUPABASE_URL").replace(/\/$/, "");
const { db } = connect(required("DATABASE_URL"), databaseCa());
const files = new SupabaseFiles(supabase, required("SUPABASE_SECRET_KEY"));
const vault = vaultFromEnv();
await checkKey(db, vault);
const locked = await sealOldRows(db, vault);
if (locked > 0) console.log(`Locked ${locked} row(s) from before there was a key.`);

const linked = await linkOldFollowups(db, vault);
if (linked > 0) console.log(`Linked ${linked} older follow-up message(s) to the news that used them.`);

const phone = phoneFromEnv(publicUrl);
const rules = callRulesFromEnv();
const bot = telegramFromEnv();
if (!bot.telegram) console.log("Telegram is off, because TELEGRAM_BOT_TOKEN is empty.");
const app = createApp({
  ...bot,
  ...instagramFromEnv(),
  ...whatsappFromEnv(),
  ...demoFromEnv(),
  ...paymentsFromEnv(),
  sarvam: sarvamFromEnv(),
  store: new Store(db, files, vault, chargingFromEnv()),
  auth: new SupabaseAuth(supabase, required("SUPABASE_PUBLISHABLE_KEY"), fetch, googleFromEnv(), required("SUPABASE_SECRET_KEY")),
  ...(phone ? { phone } : {}),
  callRules: rules,
  voiceFor: voicesFromEnv(),
  secret: required("APP_SECRET"),
  publicUrl,
  limits: dailyLimits(),
  pages: readPages(process.env.CONTACT_EMAIL),
  assets: readAssets(),
});

await serve(app.fetch, port, publicUrl, { visitorHeader: process.env.VISITOR_IP_HEADER });
// The site doesn't wait for Telegram, and works without it.
void bot.telegram?.poll(app.onTelegram);
// Once more when the version before this one has stopped, for whatever it saved in its last minutes.
setTimeout(async () => {
  try {
    await sealOldRows(db, vault);
    const count = await sealOldFiles(db, files, vault);
    if (count > 0) console.log(`Locked ${count} file(s) from before there was a key.`);
  } catch (error) { logError(error); }
}, 120_000);
setInterval(() => {
  app.callDue().catch(logError);
  app.askDue().catch(logError);
  app.payDue().catch(logError);
}, 60_000);
console.log(`Listening on ${port}. Calling is ${phone ? `on through ${phone.constructor.name}, limited to ${rules.onlyTo.length} test phone(s)` : "off"}.`);
