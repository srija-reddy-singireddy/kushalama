import type { ChatFamily, Store } from "./store.ts";

/** What someone types to choose, in an app where `slash` commands are usual or not. */
const typed = (slash: boolean) => (slash ? "/family" : "FAMILY");

/** Their families, with the one their news goes to. `pick` is the number they chose, if they did. */
export async function chooseFamily(store: Store, app: "telegram" | "whatsapp", memberId: string, pick: string | undefined, slash: boolean): Promise<string> {
  const families = await store.chatFamilies(memberId);
  if (families.length < 2) return `You're only in one family here, ${families[0]?.name ?? "yours"}, so all your news goes there.`;
  const chosen = pick ? families[Number(pick) - 1] : undefined;
  if (chosen && (chosen.current || await store.moveChat(app, memberId, chosen.memberId))) {
    return `From now on your news goes to ${chosen.name}, for the next call to ${chosen.listeners}. What you sent before stays where it was.`;
  }
  return `${pick ? "That number isn't in the list. " : ""}Which family is your news for?\n\n${families.map((f, i) => `${i + 1}. ${f.name}${f.current ? " (now)" : ""}`).join("\n")}\n\nSend ${typed(slash)} and its number, like ${typed(slash)} ${families.findIndex((f) => !f.current) + 1}.`;
}

/** For someone in several families, which one this went to and how to change it. Nothing for everyone else. */
export function whichFamily(families: ChatFamily[], slash: boolean): { name: string; how: string } | null {
  const now = families.length > 1 && families.find((f) => f.current);
  return now ? { name: now.name, how: `This chat sends to ${now.name}. For another of your families, send ${typed(slash)}.` } : null;
}
