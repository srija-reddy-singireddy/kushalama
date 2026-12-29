import { randomUUID } from "node:crypto";
import type { Auth, Session } from "./auth.ts";
import type { ListenerDetails, Store } from "./store.ts";

/** The database refuses more than this too. */
export const MOST_JUDGES = 30;

/**
 * All made up. The last one is there to show that private news waits for a person to decide. It is from and
 * about people who aren't in the other news, because "don't tell her" also holds back what else it might be about.
 */
export const MESSAGES = [
  ["Ravi", "Good morning everyone! Have a lovely day."],
  ["Ravi", "Meena won first prize in the school drawing competition today!"],
  ["Kavya", "Arjun passed his driving test on the second try."],
  ["Kavya", "Kavya and the children are coming to see Ammamma on Sunday, and staying for lunch."],
  ["Lakshmi", "Suresh has had a fever since last night. Don't tell Ammamma, she will worry."],
] as const;

/**
 * What is saved for a grandparent in a judge's family. Their calls only ever ring the developer, who has agreed, so no
 * number is kept (no phone has this one), and nobody is called by itself.
 */
export const madeUpListener = (details: ListenerDetails): ListenerDetails =>
  ({ ...details, phone: "+910000000000", autoCall: false, checkIn: false, agreed: true });

async function addMadeUpFamily(store: Store, userId: string, number: number) {
  const id = await store.createFamily(userId, "A made-up family", `Judge ${number}`);
  await store.saveListener(userId, id, madeUpListener({
    name: "Ammamma", phone: "", language: "te-IN", callTime: "18:00", autoCall: false, callDays: [1, 2, 3, 4, 5, 6, 7], checkIn: false, agreed: false,
  }));
  const [family] = await store.families(userId);
  for (const [from, text] of MESSAGES) await store.addMessage(userId, id, { id: randomUUID(), memberId: family!.me.id, from, text, shown: text, voice: false });
}

/** Signs in as a judge who is already on the list, or as the next new one. Null if there is no such judge, or no room for another. */
export function judgeDoor(auth: Auth, store: Store) {
  async function enter(which: number | "new"): Promise<Session | null> {
    const numbers = await store.judges();
    const number = which === "new" ? Math.max(0, ...numbers) + 1 : which;
    if (which === "new" ? number > MOST_JUDGES : !numbers.includes(number)) return null;
    const { session, userId } = await auth.judge(number, which === "new");
    if (which === "new") {
      await store.welcome(userId);
      if ((await store.families(userId)).length === 0) await addMadeUpFamily(store, userId, number);
      await store.addJudge(number, userId);
    } else if ((await store.judgeNumber(userId)) !== number) throw new Error("That isn't this judge's account");
    return session;
  }
  // One at a time, so two people never get the same new number, or use up each other's sign-in.
  let last: Promise<unknown> = Promise.resolve();
  return (which: number | "new") => {
    const next = last.then(() => enter(which));
    last = next.catch(() => {});
    return next;
  };
}
