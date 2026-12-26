import { existsSync, readFileSync } from "node:fs";
import { DEFAULT_LANGUAGE } from "./languages.ts";
import type { CallRules } from "./calling.ts";
import { Instagram } from "./instagram.ts";
import { watchReel } from "./reels.ts";
import { type CallService, Vobiz } from "./phone.ts";
import { Telegram } from "./telegram.ts";
import { Sarvam } from "./sarvam.ts";
import type { ScriptOptions } from "./script.ts";

if (existsSync(".env")) process.loadEnvFile(".env");

const voiceId = process.env.VOICE_ID ?? "";

export const sarvamFromEnv = () => new Sarvam({ apiKey: process.env.SARVAM_API_KEY ?? "" });

export function scriptOptions(): ScriptOptions {
  const senderName = process.env.SENDER_NAME ?? "";
  if (voiceId && !senderName) throw new Error("Set SENDER_NAME so the bulletin can say whose voice it is");
  return {
    greeting: process.env.LISTENER_GREETING ?? "",
    ...(voiceId ? { clonedVoiceOf: senderName } : {}),
  };
}

/** A cloned voice only speaks Telugu, the language it was recorded in. */
export const speak = (sarvam: Sarvam, script: string, language: string) =>
  voiceId && language === DEFAULT_LANGUAGE ? sarvam.speakCloned(script, voiceId) : sarvam.speakStock(script, language);

export function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
}

export function databaseCa(): string | undefined {
  const ca = process.env.DATABASE_CA;
  // Hosts without a disk take the certificate itself.
  return ca?.includes("BEGIN CERTIFICATE") ? ca.replaceAll("\\n", "\n") : ca ? readFileSync(ca, "utf8") : undefined;
}

/** Calling is off until every setting is filled in. */
export function phoneFromEnv(publicUrl: string): CallService | undefined {
  const { VOBIZ_AUTH_ID: authId, VOBIZ_AUTH_TOKEN: authToken, VOBIZ_NUMBER: from } = process.env;
  if (!authId || !authToken || !from) return undefined;
  if (!publicUrl.startsWith("https://")) throw new Error("Calls need PUBLIC_URL to start with https://");
  return new Vobiz({ authId, authToken, from });
}

/** Off until there is a token from @BotFather. */
export const telegramFromEnv = async (): Promise<{ telegram?: Telegram }> =>
  process.env.TELEGRAM_BOT_TOKEN ? { telegram: await Telegram.connect(process.env.TELEGRAM_BOT_TOKEN) } : {};

/** Off until every setting is filled in. Meta only delivers messages from tester accounts until it has reviewed the app. */
export function instagramFromEnv() {
  const { INSTAGRAM_ACCOUNT_ID: accountId, INSTAGRAM_USERNAME: username, INSTAGRAM_ACCESS_TOKEN: accessToken,
    INSTAGRAM_APP_SECRET: appSecret, INSTAGRAM_VERIFY_TOKEN: verifyToken } = process.env;
  if (!accountId || !username || !accessToken || !appSecret || !verifyToken) return {};
  return { instagram: { api: new Instagram({ accountId, username, accessToken, appSecret, verifyToken }), watch: watchReel(process.env.FFMPEG_PATH || "ffmpeg") } };
}

/** Only the numbers in CALL_ONLY_TO are called, until it is set to "everyone who agreed". */
export function callRules(): CallRules {
  const perDay = Number(process.env.FAMILY_DAILY_CALLS || 3);
  if (!Number.isInteger(perDay) || perDay < 0) throw new Error("FAMILY_DAILY_CALLS must be a whole number");
  const only = (process.env.CALL_ONLY_TO ?? "").trim();
  return { perDay, onlyTo: only === "everyone who agreed" ? null : only.split(/[\s,]+/).filter(Boolean) };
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
