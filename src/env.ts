import { existsSync } from "node:fs";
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

export const speak = (sarvam: Sarvam, script: string) =>
  voiceId ? sarvam.speakCloned(script, voiceId) : sarvam.speakStock(script);

export function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
}
