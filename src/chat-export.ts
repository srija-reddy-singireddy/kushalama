import type { Message } from "./types.ts";

export interface ExportedMessage extends Message {
  /** The time on the phone that made the export, written as if it were UTC. Exports don't say which time zone it is. */
  at: number;
}

// Android: "24/12/26, 8:15 pm - Name: text"   iOS: "[24/12/26, 8:15:01 PM] Name: text"
// The order of day, month and year follows the phone's region.
const LINE =
  /^\u200e?\[?(\d{1,4})[/.-](\d{1,2})[/.-](\d{1,4}),? (\d{1,2})[:.](\d{2})(?:[:.]\d{2})?(?:[\s\u202f\u00a0]?([ap])\.?[\s\u00a0]?m\.?)?\]?(?: -)? (.*)$/i;
const MEDIA = /\u200e?(?:<Media omitted>|<attached: [^>]*>|\b(?:image|video|audio|sticker|GIF|document|Contact card) omitted|^\S[^\n]* \(file attached\))/g;
const EDITED = /\s*\u200e?<This message was edited>/g;
const GONE = /^\u200e?(?:This message was deleted|You deleted this message|null)\.?$/i;

/** Read an exported chat. System lines and media placeholders are skipped, and captions are kept. */
export function parseChatExport(text: string, now = Date.now()): ExportedMessage[] {
  const found: Array<{ id: string; from: string; text: string; time: string[] }> = [];
  let current: (typeof found)[number] | null = null;
  for (const line of text.replace(/^\ufeff/, "").split(/\r?\n/)) {
    const match = LINE.exec(line);
    if (match) {
      const rest = match[7] ?? "";
      const colon = rest.indexOf(": ");
      const from = rest.slice(0, colon);
      current = null;
      // "Asha added Ravi", or 'Asha changed the group name to "Trip: 2026"'
      if (colon === -1 || /["“]/.test(from)) continue;
      current = { id: `m${found.length + 1}`, from: nameOf(from), text: rest.slice(colon + 2), time: match.slice(1, 7).map((s) => s ?? "") };
      found.push(current);
    } else if (current && line.trim()) {
      current.text += `\n${line}`;
    }
  }
  const dates = readDates(found.map((m) => m.time), now);
  return found.flatMap(({ id, from, text }, i) => {
    const words = text.replace(MEDIA, "").replace(EDITED, "").trim();
    // iPhones start the notices they add with this invisible mark.
    if (!words || GONE.test(words) || words.startsWith("\u200e") || Number.isNaN(dates[i])) return [];
    return [{ id, from, text: words.replaceAll("\u200e", ""), at: dates[i]! }];
  });
}

/** Someone who isn't in the phone's contacts appears as a number, which must not be stored or read out. */
function nameOf(from: string): string {
  const name = from.replace(/[\u200e\u202a-\u202e\u2066-\u2069]/g, "").replace(/^~\s*/, "").trim();
  return /^\+?[\d\s()\-\u00a0\u2011]{7,}$/.test(name) || !name ? "Someone" : name.slice(0, 60);
}

/** Tries day first, then month first, and keeps the order in which every date is real and time runs forwards. */
function readDates(times: string[][], now: number): number[] {
  const read = (monthFirst: boolean) => times.map(([a, b, c, hour, minute, half]) => {
    const [year, month, day] = a!.length === 4 ? [a, b, c] : monthFirst ? [c, a, b] : [c, b, a];
    const y = Number(year) < 100 ? 2000 + Number(year) : Number(year);
    const h = half ? (Number(hour) % 12) + (half.toLowerCase() === "p" ? 12 : 0) : Number(hour);
    const at = Date.UTC(y, Number(month) - 1, Number(day), h, Number(minute));
    return new Date(at).getUTCMonth() === Number(month) - 1 ? at : NaN;
  });
  const faults = (dates: number[]) => dates.filter((at, i) =>
    Number.isNaN(at) || at > now + 86_400_000 || (i > 0 && at < dates[i - 1]! - 3_600_000)).length;
  const [dayFirst, monthFirst] = [read(false), read(true)];
  return faults(monthFirst) < faults(dayFirst) ? monthFirst : dayFirst;
}
