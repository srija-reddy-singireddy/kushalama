import type { CallRules } from "./calling.ts";
import { DEFAULT_LANGUAGE } from "./languages.ts";
import type { Sarvam } from "./sarvam.ts";
import type { ScriptOptions } from "./script.ts";

export type Env = Record<string, string | undefined>;

/** How bulletins sound for one family. */
export interface Voice {
  options: ScriptOptions;
  speak: (sarvam: Sarvam, script: string, language: string) => Promise<Uint8Array>;
}

/**
 * The cloned voice, the name it goes by and the greeting belong to one family. Everyone else, and everyone
 * if no family is named, gets a stock voice and the usual opening.
 */
export function familyVoices(env: Env): (familyId?: string) => Voice {
  const voiceId = env.VOICE_ID ?? "";
  const owner = (env.VOICE_FAMILY_ID ?? "").trim().toLowerCase();
  const [greeting, senderName] = [env.LISTENER_GREETING ?? "", env.SENDER_NAME ?? ""];
  if (voiceId && owner && !senderName) throw new Error("Set SENDER_NAME so the bulletin can say whose voice it is");
  const stock: Voice = { options: {}, speak: (sarvam, script, language) => sarvam.speakStock(script, language) };
  const theirs: Voice = {
    options: { greeting, ...(voiceId ? { clonedVoiceOf: senderName } : {}) },
    // A cloned voice only speaks Telugu, the language it was recorded in.
    speak: (sarvam, script, language) =>
      voiceId && language === DEFAULT_LANGUAGE ? sarvam.speakCloned(script, voiceId) : stock.speak(sarvam, script, language),
  };
  return (familyId) => (owner && familyId?.toLowerCase() === owner ? theirs : stock);
}

/** Which company places the calls. */
export function callServiceName(env: Env): "vobiz" | "twilio" {
  const name = (env.CALL_SERVICE || "vobiz").trim().toLowerCase();
  if (name !== "vobiz" && name !== "twilio") throw new Error("CALL_SERVICE must be vobiz or twilio");
  return name;
}

/** Only the numbers in CALL_ONLY_TO can be called for now. If it is empty, nobody can. */
export function callRules(env: Env): CallRules {
  const whole = (name: string, usual: number) => {
    const value = Number(env[name] || usual);
    if (!Number.isInteger(value) || value < 0) throw new Error(`${name} must be a whole number`);
    return value;
  };
  const numbers = (name: string) => {
    const list = (env[name] ?? "").split(/[\s,]+/).filter(Boolean);
    if (list.every((number) => /^\+91\d{10}$/.test(number))) return list;
    throw new Error(`${name} must be a list of numbers like +91XXXXXXXXXX, with commas between them and no spaces inside them`);
  };
  const anytime = numbers("CALL_ANYTIME_TO"), [judgesTo, another] = numbers("JUDGE_CALLS_TO");
  if (another) throw new Error("JUDGE_CALLS_TO must be one number");
  return { perDay: whole("FAMILY_DAILY_CALLS", 3), sitePerDay: whole("SITE_DAILY_CALLS", 10), onlyTo: numbers("CALL_ONLY_TO"), ...(anytime.length ? { anytime } : {}), ...(judgesTo ? { judgesTo } : {}) };
}

/** Why the live site must not start with these settings, or null if they are fine. */
export function productionProblem(env: Env): string | null {
  if (env.NODE_ENV !== "production") return null;
  if (!env.PUBLIC_URL?.startsWith("https://")) return "PUBLIC_URL must be the site's own address, starting with https://";
  if ((env.APP_SECRET ?? "").trim().length < 32) return "APP_SECRET must be at least 32 characters long. Make a random one.";
  if ((env.DATA_KEY ?? "").trim().length < 32) return "DATA_KEY must be at least 32 characters long. Make a random one, and keep a copy somewhere safe: without it, nobody can read what is stored.";
  if ((env.DATA_KEY ?? "").trim() === env.APP_SECRET!.trim()) return "DATA_KEY and APP_SECRET must not be the same.";
  if (!/^[\w.+-]+@[\w-]+(\.[\w-]+)+$/.test(env.CONTACT_EMAIL ?? "")) return "CONTACT_EMAIL must be an email address. The privacy page shows it.";
  return null;
}
