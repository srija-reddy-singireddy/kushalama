// Says whether the Twilio, Telegram, Instagram and WhatsApp details in .env work. It calls and messages nobody, never shows a key
// and uses no Sarvam credit. For Instagram, it also asks Meta to send us that account's messages.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { instagramFromEnv, telegramFromEnv, twilioFromEnv, whatsappFromEnv } from "../src/env.ts";
import { TwilioError } from "../src/phone.ts";
import { callServiceName } from "../src/settings.ts";

const missing = (...names: string[]) => {
  const empty = names.filter((name) => !process.env[name]);
  return empty.length === names.length ? "off, because nothing is filled in yet." : `off. Still empty: ${empty.join(", ")}`;
};

async function telegram(): Promise<string> {
  if (!process.env.TELEGRAM_BOT_TOKEN) return missing("TELEGRAM_BOT_TOKEN");
  try {
    const bot = await telegramFromEnv().telegram!.connect();
    return bot.seesGroups ? `ready, as @${bot.username}.` : `@${bot.username} works, but can't see group messages. In @BotFather, use /setprivacy and choose Disable.`;
  } catch (error) {
    const { status } = error as { status?: number };
    return status ? `Telegram didn't accept TELEGRAM_BOT_TOKEN (${status}).` : "couldn't reach Telegram. Check the internet and try again.";
  }
}

async function instagram(): Promise<string> {
  const { instagram: account } = instagramFromEnv();
  if (!account) return missing("INSTAGRAM_ACCOUNT_ID", "INSTAGRAM_USERNAME", "INSTAGRAM_ACCESS_TOKEN", "INSTAGRAM_APP_SECRET", "INSTAGRAM_VERIFY_TOKEN");
  const problem = await account.api.setUp().catch(() => "couldn't reach Instagram. Check the internet and try again.");
  return problem ?? `the account and token work, as @${account.api.username}. The secret is only proven when a real message arrives.`;
}

async function whatsapp(): Promise<string> {
  const { whatsapp: number } = whatsappFromEnv();
  if (!number) return missing("WHATSAPP_NUMBER_ID", "WHATSAPP_NUMBER", "WHATSAPP_ACCESS_TOKEN", "WHATSAPP_APP_SECRET", "WHATSAPP_VERIFY_TOKEN");
  return (await number.check()) ?? "the number and token work. The secret is only proven when a real message arrives.";
}

async function twilio(): Promise<string> {
  try {
    const phone = twilioFromEnv();
    if (!phone) return missing("TWILIO_ACCOUNT_SID", "TWILIO_AUTH_TOKEN", "TWILIO_NUMBER");
    const { trial } = await phone.check();
    const using = callServiceName(process.env) === "twilio" ? "" : " It isn't used until CALL_SERVICE is twilio.";
    return `the login works${trial ? ", as a trial, so it can't record replies" : ""}.${using}`;
  } catch (error) {
    if (error instanceof TwilioError) return `Twilio didn't accept TWILIO_ACCOUNT_SID and TWILIO_AUTH_TOKEN (${error.status}).`;
    return error instanceof TypeError || (error as Error).name === "TimeoutError" ? "couldn't reach Twilio. Check the internet and try again." : (error as Error).message;
  }
}

console.log(`Twilio: ${await twilio()}`);
console.log(`Telegram: ${await telegram()}`);
console.log(`Instagram: ${await instagram()}`);
console.log(`WhatsApp: ${await whatsapp()}`);
if (!process.env.PUBLIC_URL?.startsWith("https://")) console.log("Instagram and WhatsApp can only deliver messages once PUBLIC_URL is the live https address. Telegram works without it.");
await promisify(execFile)(process.env.FFMPEG_PATH || "ffmpeg", ["-version"]).catch(() => console.log("ffmpeg isn't on this computer, so reels can't be opened here. The Dockerfile installs it on the live site."));
