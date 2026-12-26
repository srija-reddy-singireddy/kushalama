import { createHash } from "node:crypto";
import type { ExportedMessage } from "./chat-export.ts";

/**
 * A message that came from another app. Anything that can turn its messages into these can feed the
 * news filter through `Store.receive`. That is where a direct WhatsApp connection would plug in.
 */
export interface Incoming {
  /** The same for the same message every time, so one that arrives twice is saved once. */
  externalId: string;
  from: string;
  text: string;
  at: Date;
}

const DAY = 86_400_000;
/** The first upload can hold years of chat, and only recent messages are news. */
const FIRST_DAYS = 7;
/** A phone that was offline can put a message in the chat later than the time it shows. */
const OVERLAP = DAY / 2;
const MOST = 400;

/**
 * The messages in an export that haven't been read yet. `minutesBehindUtc` is the uploading phone's
 * time zone, as browsers give it (-330 in India).
 */
export function newMessages(messages: ExportedMessage[], familyId: string, readUntil: Date | null, minutesBehindUtc: number, now = Date.now()) {
  const from = readUntil ? readUntil.getTime() - OVERLAP : now - FIRST_DAYS * DAY;
  const seen = new Map<string, number>();
  let [minute, inMinute] = [0, 0];
  const all = messages.map((m): Incoming => {
    const at = Math.min(m.at + minutesBehindUtc * 60_000, now);
    // Exports only give the minute, and "don't tell her" has to stay after what it is about.
    inMinute = at === minute ? Math.min(inMinute + 1, 59_999) : 0;
    minute = at;
    // Names are left out, because each phone shows the ones saved in its own contacts, and the reporter can change.
    const same = `${familyId} ${Math.floor(at / 60_000)} ${m.text.replace(/@\u2068[^\u2069]*\u2069/g, "@")}`;
    const count = (seen.get(same) ?? 0) + 1;
    seen.set(same, count);
    return { externalId: createHash("sha256").update(`${same} ${count}`).digest("hex"), from: m.from, text: m.text.slice(0, 4000), at: new Date(at + inMinute) };
  }).filter((m) => m.at.getTime() >= from);
  return { recent: all.slice(-MOST), leftOut: Math.max(0, all.length - MOST) };
}
