import type { Instagram, InstagramMessage } from "./instagram.ts";
import { describeReel, type WatchReel } from "./reels.ts";
import { type Sarvam, SpendingLimitError } from "./sarvam.ts";
import type { Store } from "./store.ts";

const HOW = "Hello! To connect your account, open kushalama, go to Groups and platforms, and tap Connect Instagram. Then send me the code you see there.";

/** What our Instagram account does with each direct message. Nothing is stored for someone who isn't linked. */
export function reelBox(instagram: Instagram, watch: WatchReel, store: Store, sarvamFor: (userId: string) => Sarvam, codeTried: (sender: string) => void) {
  // Meta sends a message again if we were slow to answer. Reels we skipped are only remembered here.
  const seen = new Set<string>();

  return async ({ sender: { id }, message }: InstagramMessage): Promise<void> => {
    if (!message || seen.has(message.mid)) return;
    if (seen.size > 5_000) seen.clear();
    seen.add(message.mid);

    const person = await store.instagramSender(id);
    if (!person) {
      const code = /^\s*([0-9a-f]{10})\s*$/i.exec(message.text ?? "")?.[1];
      if (!code) return instagram.say(id, HOW);
      codeTried(id);
      const family = await store.linkInstagram(code, id);
      return instagram.say(id, family
        ? `You're connected to ${family}. Share a reel with me, and I'll describe it in their next bulletin.`
        : "That code is wrong or too old. Get a new one in kushalama, under Groups and platforms.");
    }

    const choice = /^for:([0-9a-f-]{36}):(all|[0-9a-f-]{36})$/.exec(message.quick_reply?.payload ?? "");
    if (choice) {
      const name = await store.aimReel(choice[1]!, person.memberId, choice[2] === "all" ? null : choice[2]!);
      return instagram.say(id, name ? `Done. It's for ${name}.` : "That one can't be changed any more.");
    }

    const reel = message.attachments?.find((a) => /^(ig_)?reel$/.test(a.type) && a.payload?.url);
    if (!reel) return instagram.say(id, "Share a reel with me, and I'll describe it in your family's next bulletin.");
    if (await store.hasMessage("instagram", message.mid)) return;
    let summary: string | null;
    let saved;
    try {
      const sarvam = sarvamFor(person.userId);
      summary = await describeReel(sarvam, person.name, await watch(sarvam, reel.payload!.url!, reel.payload!.title ?? ""));
      saved = summary && (await store.addReel(person, message.mid, summary));
    } catch (error) {
      await instagram.say(id, error instanceof SpendingLimitError ? "That's all I can do today. Send it again tomorrow." : "I couldn't open that one. Try another reel.");
      throw error;
    }
    if (!summary || !saved) return instagram.say(id, "I left that one out, because I couldn't describe it well enough for a grandparent.");
    const what = `Here's what I'll say: "${summary}"`;
    if (saved.listeners.length < 2) return instagram.say(id, what);
    return instagram.say(id, `${what}\n\nWho is it for? If you don't choose, it's for everyone.`, [
      { title: "Everyone", payload: `for:${saved.id}:all` },
      ...saved.listeners.map((l) => ({ title: l.name, payload: `for:${saved.id}:${l.id}` })),
    ]);
  };
}
