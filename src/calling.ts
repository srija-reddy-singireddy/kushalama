/** The limits on calling, which hold however a call was started. */
export interface CallRules {
  /** The most calls to one family, and to one phone, in a day. */
  perDay: number;
  /** The most calls in a day from the whole site, across all families. */
  sitePerDay: number;
  /** The only numbers that may be rung for now. */
  onlyTo: string[];
  /** Our own phones, which someone may ring at any hour to show how it works. Calls by themselves still keep to the day. */
  anytime?: string[];
  /** The developer's own phone. Every call from a hackathon judge's family rings it, whatever number the judge typed. */
  judgesTo?: string;
}

/** Hours and minutes in India, like "18:30". Only Indian numbers are called, so this is always the listener's own time. */
export const indiaClock = (now: Date) =>
  now.toLocaleTimeString("en-GB", { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit" });

/** Nobody is called from 9 at night to 9 in the morning. */
export const isQuiet = (now: Date) => {
  const clock = indiaClock(now);
  return clock < "09:00" || clock >= "21:00";
};

/**
 * Who a reply is for: anyone it names, or else everyone whose news was read out.
 * Only names already in the family are matched, so nobody is guessed at.
 */
export function replyFor(english: string, sharers: string[], members: string[]): string[] {
  const known = [...new Set([...sharers, ...members])].filter((name) => name !== "Someone");
  const named = known.filter((name) => {
    const first = name.split(/\s+/)[0]!.toLowerCase();
    return first.length >= 3 && english.toLowerCase().match(/[\p{L}\p{M}]+/gu)?.includes(first);
  });
  return named.length > 0 ? named : [...new Set(sharers)].filter((name) => name !== "Someone");
}
