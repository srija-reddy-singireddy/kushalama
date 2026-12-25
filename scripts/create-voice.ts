// Usage: npm run voice:create -- private/clip.wav en-IN
import { openAsBlob } from "node:fs";
import { basename } from "node:path";
import { sarvamFromEnv } from "../src/env.ts";

const [path, language = "en-IN"] = process.argv.slice(2);
if (!path) throw new Error("Give the path of a clean 10 to 15-second clip");
const voiceId = await sarvamFromEnv().createVoice(await openAsBlob(path), basename(path), "main voice", language);
console.log(`Saved. Set VOICE_ID=${voiceId}`);
