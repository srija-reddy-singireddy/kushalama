/** What things cost a family, in paise. The free start is set in the database, in 20261228010000_credits.sql. */
export const PRICES = {
  /** Keeps the account open for 30 days. It isn't taken from credits. */
  account: 9_900,
  /** For each language a bulletin is made in. */
  bulletin: 400,
  /** For each minute of a call that has started. */
  minute: 600,
  /** Their spoken reply, written out and put into English. */
  reply: 100,
  /** How much credit can be added at once. */
  topUps: [10_000, 20_000, 50_000],
  /** The family is warned below this, which is about two calls with news. */
  low: 3_400,
};

/** Why credits can't be used. */
export type Unpaid = "account ended" | "no credits" | "month limit";

export const UNPAID: Record<Unpaid, string> = {
  "account ended": "Your family's 30 days are over, so calls and bulletins are paused. Open Settings, then Billing and plan, to start again.",
  "no credits": "There aren't enough credits for this. Add some in Settings, under Billing and plan.",
  "month limit": "This would go over the monthly limit your family set. You can change it in Settings, under Billing and plan.",
};

/** What a family has, in paise. */
export interface Wallet {
  credits: number;
  /** Used since the start of the month in India. */
  used: number;
  monthLimit: number | null;
  paidUntil: string;
  /** Whether that time is still to come. */
  open: boolean;
  /** Set aside for calls that are still going on. */
  held: number;
}

export const unpaid = ({ credits, used, monthLimit, open, held }: Wallet, paise: number): Unpaid | null =>
  !open ? "account ended"
    : credits - held < paise ? "no credits"
      : monthLimit !== null && monthLimit - used - held < paise ? "month limit" : null;

/** Never more than the family has left, or than their limit allows, so nobody can owe money. */
export const chargeable = ({ credits, used, monthLimit }: Wallet, paise: number) =>
  Math.max(0, Math.min(paise, credits, monthLimit === null ? Infinity : monthLimit - used));
