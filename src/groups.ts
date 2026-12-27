import { type Sarvam, SpendingLimitError } from "./sarvam.ts";
import type { Group, Store } from "./store.ts";
import type { Telegram, TelegramMessage, TelegramUpdate } from "./telegram.ts";
import { hearVoice, understandPhoto } from "./understand.ts";

const HELLO = (family: string) => `Namaste! This group is now connected to ${family} on kushalama.

I read new messages here and pick out the family news for a bulletin that a computer voice reads aloud. Everyone in ${family} can see what I read.

Anyone here can send /stop to disconnect me and delete what I've read.`;
const HOW = "To connect this group, open kushalama, go to Groups and platforms, and tap Connect a Telegram group.";
const MAX_PHOTO = 9 * 1024 * 1024;

/** What the bot does with each thing that happens in a group. Groups nobody has connected are never stored. */
export function groupBot(telegram: Telegram, store: Store, sarvamFor: (userId: string) => Sarvam) {
  async function read(message: TelegramMessage, group: Group) {
    const externalId = `${message.chat.id}:${message.message_id}`;
    // Telegram can deliver a message twice, and understanding it again would cost money.
    if (await store.hasMessage("telegram", externalId)) return;
    const typed = (message.text ?? message.caption ?? "").trim().slice(0, 4000);
    const parts = typed ? [typed] : [];
    const shown = [...parts];
    let photo: File | undefined;
    let voice = false;
    const sarvam = sarvamFor(group.payer);
    try {
      const largest = message.photo?.findLast((p) => (p.file_size ?? 0) <= MAX_PHOTO);
      if (largest) {
        const file = await telegram.download(largest.file_id, "photo.jpg", "image/jpeg");
        parts.push(`[Photo: ${await understandPhoto(sarvam, file, group.language)}]`);
        photo = file;
      }
      // Longer ones can't be turned into text in one go.
      if (message.voice && message.voice.duration <= 29) {
        const text = await hearVoice(sarvam, await telegram.download(message.voice.file_id, "note.ogg", message.voice.mime_type ?? "audio/ogg"));
        if (text) { parts.push(text); shown.push(text); voice = true; }
      }
    } catch (error) {
      // Today's limit is used up. Typed words can still be saved.
      if (!(error instanceof SpendingLimitError)) throw error;
    }
    if (parts.length === 0) return;
    const from = [message.from!.first_name, message.from!.last_name].filter(Boolean).join(" ").trim().slice(0, 60) || "Someone";
    await store.addGroupMessage(group, {
      externalId, from, text: parts.join("\n").slice(0, 12_000), shown: shown.join("\n"), voice,
      // Telegram gives whole seconds, and its ids keep messages in the same second in order.
      at: new Date(message.date * 1000 + (message.message_id % 1000)),
      ...(photo ? { photo: { bytes: new Uint8Array(await photo.arrayBuffer()), type: photo.type } } : {}),
    });
  }

  return async ({ message, my_chat_member: change }: TelegramUpdate): Promise<void> => {
    if (change && ["left", "kicked"].includes(change.new_chat_member.status)) {
      const group = await store.group(change.chat.id);
      if (group) await store.forgetGroup(group.id);
      return;
    }
    if (!message) return;
    const { chat } = message;
    if (message.migrate_to_chat_id) return store.moveGroup(chat.id, message.migrate_to_chat_id);
    if (!message.from || message.from.is_bot) return;
    const text = message.text ?? "";
    const command = /^\/(\w+)(?:@(\w+))?(?:\s+(\S+))?/.exec(text);
    const ours = command && (!command[2] || command[2].toLowerCase() === telegram.username.toLowerCase());
    if (!/group/.test(chat.type)) {
      if (ours) await telegram.say(chat.id, "I work in family groups. Open kushalama, go to Groups and platforms, and tap Connect a Telegram group.");
      return;
    }
    const group = await store.group(chat.id);
    if (ours && command[1] === "stop") {
      if (group) await store.forgetGroup(group.id);
      await telegram.say(chat.id, group ? "Done. I've deleted everything I read here, and I'm leaving now." : "Nothing from this group was saved. I'm leaving now.");
      return telegram.leave(chat.id);
    }
    if (ours && command[1] === "start") {
      if (group) return telegram.say(chat.id, "This group is already connected. Send /stop to disconnect it.");
      const family = command[3] && (await store.linkGroup(command[3], chat.id, chat.title ?? ""));
      return telegram.say(chat.id, family ? HELLO(family) : command[3] ? `That link is too old or was already used. ${HOW}` : HOW);
    }
    if (group && !text.startsWith("/")) await read(message, group);
  };
}
