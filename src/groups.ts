import { logError } from "./log.ts";
import { type Sarvam, SpendingLimitError } from "./sarvam.ts";
import type { Group, Sender, Store } from "./store.ts";
import type { Telegram, TelegramMessage, TelegramUpdate } from "./telegram.ts";
import { hearVoice, understandPhoto } from "./understand.ts";
import { chooseFamily, whichFamily } from "./which-family.ts";

const HELLO = (family: string) => `Namaste! This group is now connected to ${family} on kushalama.

I read new messages here and pick out the family news for a bulletin that a computer voice reads aloud. Everyone in ${family} can see what I read.

Anyone here can send /stop to disconnect me and delete what I've read.`;
const HOW = "To connect this group, open kushalama, go to Groups and platforms, and tap Connect a Telegram group.";
const HOW_CHAT = "Hello! I'm kushalama. I turn family news into a phone call for a parent or grandparent.\n\nTo send me your news here, open kushalama, go to Groups and platforms, choose Telegram, and tap Chat with our bot. I can also read a family group.";
const WELCOME = (family: string, listeners: string) => `Namaste! You're connected to ${family}. Send me news as a text, photo or voice note, and I'll put it in the next call to ${listeners}.

Your family can see what you send on kushalama. Anything sensitive waits for a person to decide.

I'll ask you for news every evening at 7. Send /quiet if you'd rather I didn't, or /stop to disconnect.`;
const CALL = { id: "call", title: "Make the call now" };
/** Longer voice notes can't be turned into text in one go. */
const MOST_SECONDS = 29;
/** Several messages in a row get one answer. */
const ANSWER_EVERY = 10 * 60_000;
const MAX_PHOTO = 9 * 1024 * 1024;

/** What the bot does with each thing that happens in a group or a private chat. Nothing is stored from one that isn't connected. */
export function telegramBot(telegram: Telegram, store: Store, sarvamFor: (userId: string) => Sarvam, makeCall: (person: Sender) => Promise<string>, now: () => Date) {
  const answered = new Map<number, number>();
  const idOf = (message: TelegramMessage) => `${message.chat.id}:${message.message_id}`;

  /** Turns a message into words. `failed` is why its photo or voice note couldn't be understood. */
  async function understand(message: TelegramMessage, payer: string, language: string) {
    const typed = (message.text ?? message.caption ?? "").trim().slice(0, 4000);
    const parts = typed ? [typed] : [];
    const shown = [...parts];
    let photo: File | undefined;
    let voice = false;
    let failed: unknown;
    try {
      const sarvam = sarvamFor(payer);
      const largest = message.photo?.findLast((p) => (p.file_size ?? 0) <= MAX_PHOTO);
      if (largest) {
        const file = await telegram.download(largest.file_id, "photo.jpg", "image/jpeg");
        parts.push(`[Photo: ${await understandPhoto(sarvam, file, language)}]`);
        photo = file;
      }
      if (message.voice && message.voice.duration <= MOST_SECONDS) {
        const text = await hearVoice(sarvam, await telegram.download(message.voice.file_id, "note.ogg", message.voice.mime_type ?? "audio/ogg"));
        if (text) { parts.push(text); shown.push(text); voice = true; }
      }
    } catch (error) {
      failed = error;
    }
    return { failed, empty: parts.length === 0, message: {
      externalId: idOf(message), text: parts.join("\n").slice(0, 12_000), shown: shown.join("\n"), voice,
      // Telegram gives whole seconds, and its ids keep messages in the same second in order.
      at: new Date(message.date * 1000 + (message.message_id % 1000)),
      ...(photo ? { photo: { bytes: new Uint8Array(await photo.arrayBuffer()), type: photo.type } } : {}),
    } };
  }

  async function read(message: TelegramMessage, group: Group) {
    // Telegram can deliver a message twice, and understanding it again would cost money.
    if (await store.hasMessage("telegram", idOf(message))) return;
    const heard = await understand(message, group.payer, group.language);
    // When today's limit is used up, typed words can still be saved. Anything else is tried again.
    if (heard.failed && !(heard.failed instanceof SpendingLimitError)) throw heard.failed;
    if (heard.empty) return;
    const from = [message.from!.first_name, message.from!.last_name].filter(Boolean).join(" ").trim().slice(0, 60) || "Someone";
    await store.addGroupMessage(group, { from, ...heard.message });
  }

  /** Someone writing to the bot in private. */
  async function chat(message: TelegramMessage, command?: string, code?: string): Promise<void> {
    const { id } = message.chat;
    if (command === "start" && code) {
      const linked = await store.linkTelegram(code, id, now());
      const person = linked && (await store.telegramSender(id, now()));
      const several = person && whichFamily(await store.chatFamilies(person.memberId), true);
      return telegram.say(id, linked ? `${WELCOME(linked.family, linked.listeners)}${several ? `\n\n${several.how}` : ""}` : `That link is too old or was already used. Get a new one in kushalama, under Groups and platforms.`);
    }
    const person = await store.telegramSender(id, now());
    if (!person) return telegram.say(id, HOW_CHAT);
    // People type these without the slash too.
    const plain = /^\s*(?:(stop|ask|quiet)|(family)(?:\s+(\d+))?)[\s.!]*$/i.exec(message.text ?? "");
    const wish = command ?? (plain?.[1] ?? plain?.[2])?.toLowerCase();
    if (wish === "stop") {
      await store.unlinkTelegram(person.memberId);
      return telegram.say(id, "Done. You're disconnected, and I won't write to you again. What you already sent is still on your family's page.");
    }
    if (wish === "ask" || wish === "quiet") {
      await store.setQuestionTime("telegram", person.memberId, wish === "ask" ? "19:00" : null);
      return telegram.say(id, wish === "ask" ? "I'll ask you for news every evening at 7. You can change the time in kushalama, under Groups and platforms." : "Okay, I won't ask. You can still send me news any time. Send /ask to turn the questions back on.");
    }
    if (wish === "family") {
      answered.delete(id);
      return telegram.say(id, await chooseFamily(store, "telegram", person.memberId, command ? code : plain?.[3], true));
    }
    if (wish) return telegram.say(id, `Send me news as a text, photo or voice note, and I'll put it in the next call to ${person.listeners}.\n\n/ask: I'll ask you for news every evening\n/quiet: I won't ask\n/family: choose which of your families it goes to\n/stop: disconnect`);
    if (message.pinned_message) return;
    if (!message.text && !message.photo && !message.voice) return telegram.say(id, "I can't open that here. Send a text, a photo or a voice note.");
    if (message.voice && message.voice.duration > MOST_SECONDS) return telegram.say(id, "That voice note is too long for me. Keep each one under 30 seconds, and send as many as you like.");
    if (await store.hasMessage("telegram", idOf(message))) return;

    const heard = await understand(message, person.userId, person.language);
    if (!heard.empty) await store.addTelegramMessage(person, { from: person.name, ...heard.message });
    if (heard.failed || heard.empty) {
      const spent = heard.failed instanceof SpendingLimitError;
      if (heard.failed && !spent) logError(heard.failed);
      const what = message.voice ? "voice note" : "photo";
      return telegram.say(id, !heard.failed && message.voice ? "I couldn't hear any words in that voice note. Try recording it again."
        : `${spent ? `That's all the ${what}s I can take today.` : `I couldn't open that ${what}.`} ${heard.empty ? "You can type the news instead." : "I kept your words."}`);
    }
    if (now().getTime() - (answered.get(id) ?? 0) < ANSWER_EVERY) return;
    if (answered.size > 5_000) answered.clear();
    answered.set(id, now().getTime());
    const several = whichFamily(await store.chatFamilies(person.memberId), true);
    await telegram.say(id, `Got it${several ? `, for ${several.name}` : ""}. I'll put it in the next call to ${person.listeners}. Send more if you like.${several ? `\n\n${several.how}` : ""}`, CALL);
  }

  async function tapped({ id: queryId, data, message }: NonNullable<TelegramUpdate["callback_query"]>): Promise<void> {
    await telegram.tapped(queryId).catch(logError);
    if (data !== CALL.id || message?.chat.type !== "private") return;
    const { id } = message.chat;
    const person = await store.telegramSender(id, now());
    if (!person) return telegram.say(id, HOW_CHAT);
    await telegram.say(id, "Making it now. This takes about a minute.");
    // Everyone else's messages don't wait for this, and it is never tried twice, because it costs money and rings a phone.
    void makeCall(person).catch((error) => (logError(error), "Something went wrong on my side. Please try again in a minute."))
      .then((told) => telegram.say(id, told)).catch(logError);
  }

  return async ({ message, my_chat_member: change, callback_query: tap }: TelegramUpdate): Promise<void> => {
    if (tap) return tapped(tap);
    if (change && ["left", "kicked"].includes(change.new_chat_member.status)) {
      const group = await store.group(change.chat.id);
      if (group) await store.forgetGroup(group.id);
      return store.telegramBlocked(change.chat.id);
    }
    if (!message) return;
    const { id: chatId, type, title } = message.chat;
    if (message.migrate_to_chat_id) return store.moveGroup(chatId, message.migrate_to_chat_id);
    if (!message.from || message.from.is_bot) return;
    const text = message.text ?? "";
    const command = /^\/(\w+)(?:@(\w+))?(?:\s+(\S+))?/.exec(text);
    const ours = command && (!command[2] || command[2].toLowerCase() === telegram.username.toLowerCase());
    if (type === "private") return chat(message, command?.[1]?.toLowerCase(), command?.[3]);
    if (!/group/.test(type)) return;
    const group = await store.group(chatId);
    if (ours && command[1] === "stop") {
      if (group) await store.forgetGroup(group.id);
      await telegram.say(chatId, group ? "Done. I've deleted everything I read here, and I'm leaving now." : "Nothing from this group was saved. I'm leaving now.");
      return telegram.leave(chatId);
    }
    if (ours && command[1] === "start") {
      if (group) return telegram.say(chatId, "This group is already connected. Send /stop to disconnect it.");
      const family = command[3] && (await store.linkGroup(command[3], chatId, title ?? ""));
      return telegram.say(chatId, family ? HELLO(family) : command[3] ? `That link is too old or was already used. ${HOW}` : HOW);
    }
    if (group && !text.startsWith("/")) await read(message, group);
  };
}
