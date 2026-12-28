import type { Db } from "./db.ts";
import type { Message } from "./types.ts";
import type { Vault } from "./vault.ts";

/** How many messages apart a follow-up can be. */
const NEAR = 5;
const COMMON = new Set(["about", "after", "again", "because", "before", "being", "family", "going", "great", "happy", "their", "there", "these", "thing", "think", "those", "today", "tomorrow", "which", "would", "yesterday"]);

/** The words that say something: numbers, and longer words that aren't in every other message. */
const telling = (text: string) => new Set((text.toLowerCase().match(/\d+|[a-z]{5,}/g) ?? []).filter((word) => !COMMON.has(word)));

/**
 * Messages nobody linked to a piece of news, though its sentence uses their words. "Of 24 lakhs", right after
 * "I am buying a car", is one if the news says 24 lakhs. Only the same person's messages count, and only those nearby.
 */
export function usedToo(summary: string, linked: string[], messages: Message[], free: (id: string) => boolean): string[] {
  const at = messages.flatMap((m, i) => (linked.includes(m.id) ? [i] : []));
  // What the linked messages already said proves nothing about the others.
  const known = new Set(at.flatMap((i) => [...telling(`${messages[i]!.from} ${messages[i]!.text}`)]));
  const said = [...telling(summary)].filter((word) => !known.has(word));
  return messages.flatMap((m, i) => {
    if (!free(m.id) || !at.some((j) => Math.abs(i - j) <= NEAR && messages[j]!.from === m.from)) return [];
    const words = telling(m.text);
    return said.some((word) => words.has(word)) ? [m.id] : [];
  });
}

/** Links the follow-ups in bulletins from before they were joined. It runs once. Returns how many it linked. */
export function linkOldFollowups(db: Db, vault: Vault): Promise<number> {
  return db.system(async (query) => {
    const [first] = await query("update app.key_check set followups_done = true where not followups_done returning 1");
    if (!first) return 0;
    const news = vault.openAll(await query<{ id: string; bulletin: string; ids: string[]; summary: string }>(
      "select id, bulletin_id as bulletin, message_ids as ids, summary from public.news where status = 'read' order by position"));
    const messages = vault.openAll(await query<Message & { bulletin: string }>(
      `select id, sender as "from", text, bulletin_id as bulletin from public.messages g where summary is null
         and exists (select 1 from public.news n where n.bulletin_id = g.bulletin_id and n.status = 'read') order by at, id`));
    const taken = new Set((await query<{ id: string }>("select unnest(message_ids) as id from public.news")).map((r) => r.id));
    let count = 0;
    for (const { id, bulletin, ids, summary } of news) {
      const more = usedToo(summary, ids, messages.filter((m) => m.bulletin === bulletin), (m) => !taken.has(m));
      if (more.length === 0) continue;
      for (const m of more) taken.add(m);
      await query("update public.news set message_ids = message_ids || $2::uuid[] where id = $1", [id, more]);
      count += more.length;
    }
    return count;
  });
}
