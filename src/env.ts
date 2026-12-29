import { existsSync, readFileSync } from "node:fs";
import type { GoogleClient } from "./auth.ts";
import { Instagram } from "./instagram.ts";
import { watchReel } from "./reels.ts";
import { type CallService, Twilio, Vobiz } from "./phone.ts";
import { Razorpay } from "./razorpay.ts";
import { Telegram } from "./telegram.ts";
import { Sarvam } from "./sarvam.ts";
import { callRules, callServiceName, familyVoices } from "./settings.ts";
import { Vault } from "./vault.ts";
import { WhatsApp } from "./whatsapp.ts";

if (existsSync(".env")) process.loadEnvFile(".env");

export const sarvamFromEnv = () => new Sarvam({ apiKey: process.env.SARVAM_API_KEY ?? "" });

export const voicesFromEnv = () => familyVoices(process.env);
export const callRulesFromEnv = () => callRules(process.env);

export function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
}

/** What locks everything families store. */
export const vaultFromEnv = () => new Vault(required("DATA_KEY"));

export function databaseCa(): string | undefined {
  const ca = process.env.DATABASE_CA;
  // Hosts without a disk take the certificate itself.
  return ca?.includes("BEGIN CERTIFICATE") ? ca.replaceAll("\\n", "\n") : ca ? readFileSync(ca, "utf8") : undefined;
}

export function twilioFromEnv(): Twilio | undefined {
  const { TWILIO_ACCOUNT_SID: accountSid, TWILIO_AUTH_TOKEN: authToken, TWILIO_NUMBER: from } = process.env;
  return accountSid && authToken && from ? new Twilio({ accountSid, authToken, from }) : undefined;
}

/** Calling is off until every setting for the chosen service is filled in. */
export function phoneFromEnv(publicUrl: string): CallService | undefined {
  const { VOBIZ_AUTH_ID: authId, VOBIZ_AUTH_TOKEN: authToken, VOBIZ_NUMBER: from } = process.env;
  const phone = callServiceName(process.env) === "twilio" ? twilioFromEnv() : authId && authToken && from ? new Vobiz({ authId, authToken, from }) : undefined;
  if (phone && !publicUrl.startsWith("https://")) throw new Error("Calls need PUBLIC_URL to start with https://");
  return phone;
}

/** Without these, signing in with Google still works, but Google's page shows Supabase's address. */
export function googleFromEnv(): GoogleClient | undefined {
  const { GOOGLE_CLIENT_ID: id, GOOGLE_OAUTH_CLIENT_SECRET: secret } = process.env;
  return id && secret ? { id, secret } : undefined;
}

/** Off until there is a token from @BotFather. It connects when it is asked to, or when it starts polling. */
export const telegramFromEnv = (): { telegram?: Telegram } =>
  process.env.TELEGRAM_BOT_TOKEN ? { telegram: new Telegram(process.env.TELEGRAM_BOT_TOKEN) } : {};

/** Off for the hackathon: everything is free, and the billing page is only there to look at. */
export const chargingFromEnv = () => process.env.CHARGE_FAMILIES === "yes";

/** Off until both settings are filled in. Families then still have their free start, but can't pay. */
export function paymentsFromEnv(): { payments?: Razorpay } {
  const { RAZORPAY_KEY_ID: keyId, RAZORPAY_KEY_SECRET: keySecret } = process.env;
  return keyId && keySecret ? { payments: new Razorpay({ keyId, keySecret }) } : {};
}

/** Off until every setting is filled in. Meta only delivers messages from tester accounts until it has reviewed the app. */
export function instagramFromEnv() {
  const { INSTAGRAM_ACCOUNT_ID: accountId, INSTAGRAM_USERNAME: username, INSTAGRAM_ACCESS_TOKEN: accessToken,
    INSTAGRAM_APP_SECRET: appSecret, INSTAGRAM_VERIFY_TOKEN: verifyToken } = process.env;
  if (!accountId || !username || !accessToken || !appSecret || !verifyToken) return {};
  return { instagram: { api: new Instagram({ accountId, username, accessToken, appSecret, verifyToken }), watch: watchReel(process.env.FFMPEG_PATH || "ffmpeg") } };
}

/** Off until every setting but the last is filled in. */
export function whatsappFromEnv(): { whatsapp?: WhatsApp } {
  const { WHATSAPP_NUMBER_ID: numberId, WHATSAPP_NUMBER: number, WHATSAPP_ACCESS_TOKEN: accessToken,
    WHATSAPP_APP_SECRET: appSecret, WHATSAPP_VERIFY_TOKEN: verifyToken, WHATSAPP_QUESTION_TEMPLATE: questionTemplate } = process.env;
  if (!numberId || !number || !accessToken || !appSecret || !verifyToken) return {};
  return { whatsapp: new WhatsApp({ numberId, number: number.replace(/\D/g, ""), accessToken, appSecret, verifyToken, ...(questionTemplate ? { questionTemplate } : {}) }) };
}

/** What the website says about the parts that can't be shown live yet. */
export function demoFromEnv(): { whatsappAnswers: boolean; repliesRecorded: boolean; judgeLogin: boolean; demoVideo?: string } {
  const video = process.env.DEMO_VIDEO_URL;
  if (video && !/^https:\/\//.test(video)) throw new Error("DEMO_VIDEO_URL must start with https://");
  return { whatsappAnswers: process.env.WHATSAPP_VERIFIED === "yes", repliesRecorded: process.env.REPLIES_RECORDED === "yes", judgeLogin: process.env.JUDGE_LOGIN === "yes", ...(video ? { demoVideo: video } : {}) };
}

/** Rupees in the settings, paise in the code. */
export function dailyLimits(): { person: number; site: number } {
  const paise = (name: string, rupees: number) => {
    const value = Number(process.env[name] || rupees);
    if (!(value >= 0)) throw new Error(`${name} must be a number of rupees`);
    return Math.round(value * 100);
  };
  return { person: paise("PERSON_DAILY_RUPEES", 15), site: paise("SITE_DAILY_RUPEES", 60) };
}
