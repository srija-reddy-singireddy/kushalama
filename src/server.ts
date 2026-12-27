import { createApp } from "./app.ts";
import { SupabaseAuth } from "./auth.ts";
import { connect } from "./db.ts";
import { callRulesFromEnv, databaseCa, dailyLimits, googleFromEnv, instagramFromEnv, phoneFromEnv, required, sarvamFromEnv, telegramFromEnv, voicesFromEnv, whatsappFromEnv } from "./env.ts";
import { SupabaseFiles } from "./files.ts";
import { logError } from "./log.ts";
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

const phone = phoneFromEnv(publicUrl);
const rules = callRulesFromEnv();
// The rest of the site works without Telegram.
const bot = await telegramFromEnv().catch((error) => {
  logError(error);
  console.error("Telegram is off. Run `npm run connections:check` to see why, then start again.");
  return {} as Awaited<ReturnType<typeof telegramFromEnv>>;
});
if (bot.telegram && !bot.telegram.seesGroups) console.warn("The Telegram bot can't see group messages. In @BotFather, use /setprivacy and choose Disable.");
const app = createApp({
  ...bot,
  ...instagramFromEnv(),
  ...whatsappFromEnv(),
  sarvam: sarvamFromEnv(),
  store: new Store(db, new SupabaseFiles(supabase, required("SUPABASE_SECRET_KEY"))),
  auth: new SupabaseAuth(supabase, required("SUPABASE_PUBLISHABLE_KEY"), fetch, googleFromEnv()),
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
void bot.telegram?.poll(app.onTelegram);
setInterval(() => {
  app.callDue().catch(logError);
  app.askDue().catch(logError);
}, 60_000);
console.log(`Listening on ${port}. Calling is ${phone ? `on through ${phone.constructor.name}, limited to ${rules.onlyTo.length} test phone(s)` : "off"}.`);
