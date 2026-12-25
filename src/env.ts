import { existsSync } from "node:fs";
import { Sarvam } from "./sarvam.ts";

if (existsSync(".env")) process.loadEnvFile(".env");

export const env = {
  voiceId: process.env.VOICE_ID ?? "",
  greeting: process.env.LISTENER_GREETING ?? "",
  senderName: process.env.SENDER_NAME ?? "",
};

export const sarvamFromEnv = () => new Sarvam({ apiKey: process.env.SARVAM_API_KEY ?? "" });
