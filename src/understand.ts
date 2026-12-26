import { logError } from "./log.ts";
import { type Sarvam, SpendingLimitError } from "./sarvam.ts";

/** What a photo shows, in words the news filter can read. */
export async function understandPhoto(sarvam: Sarvam, photo: File, language: string): Promise<string> {
  const description = await sarvam.describePhoto(new Uint8Array(await photo.arrayBuffer()), photo.type);
  if (!/\b(text|reads?|says|written|certificate|card|invitation|banner|poster|letter)\b/i.test(description)) return description;
  // Cards and certificates carry names and dates, so they are read line by line as well.
  const words = await sarvam.readDocument(photo, photo.name, language).catch((error) => (logError(error), ""));
  return words ? `${description}\nWords on it:\n${words.slice(0, 1500)}` : description;
}

/** A voice note of up to 30 seconds as tidy text, or "" if there were no words in it. */
export async function hearVoice(sarvam: Sarvam, voice: File): Promise<string> {
  const text = await sarvam.dictate(voice, voice.name).catch(async (error) => {
    if (error instanceof SpendingLimitError) throw error;
    logError(error);
    return (await sarvam.transcribe(voice, voice.name)).text;
  });
  return text.trim();
}
