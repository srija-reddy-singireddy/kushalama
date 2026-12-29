import { chatText } from "../public/chat-file.js";
import { logError } from "./log.ts";
import { type Sarvam, SpendingLimitError } from "./sarvam.ts";
import type { Store, WhatsAppSender } from "./store.ts";
import { hearVoice, understandPhoto } from "./understand.ts";
import { TooBigError, type WhatsApp, type WhatsAppMessage, type WhatsAppPerson } from "./whatsapp.ts";
import { chooseFamily, whichFamily } from "./which-family.ts";

const HOW = "Hello! I'm kushalama. I turn family news into a phone call for a parent or grandparent.\n\nTo connect, open kushalama, go to Groups and platforms, and tap Connect WhatsApp.";
const CODE = /^\s*(join kushalama\s+)?([0-9a-f]{10})\s*$/i;
const CALL = { id: "call", title: "Make the call now" };
const MB = 1024 * 1024;
/** Longer voice notes can't be turned into text in one go. */
const MOST_SECONDS = 30;
/** Several messages in a row get one answer. The rest only get blue ticks. */
const ANSWER_EVERY = 10 * 60_000;

/** What someone can do from the chat that the website does too. Each gives back what to tell them. */
export interface ChatActions {
  makeCall: (person: WhatsAppSender) => Promise<string>;
  readExport: (person: WhatsAppSender, text: string) => Promise<string>;
}

/** What our WhatsApp number does with each message. Nothing is stored for someone who isn't linked. */
export function whatsappBox(whatsapp: WhatsApp, store: Store, sarvamFor: (userId: string) => Sarvam, codeTried: (sender: string) => void, actions: ChatActions, site: string, now: () => Date) {
  // Meta sends a message again if we were slow to answer.
  const seen = new Set<string>();
  const answered = new Map<string, number>();
  const newest = new Map<string, number>();

  /** WhatsApp gives whole seconds, and "don't tell her" has to stay after what it is about. */
  function timeOf(sender: string, message: WhatsAppMessage): Date {
    const second = Math.min(Number(message.timestamp) * 1000 || Infinity, now().getTime());
    const last = newest.get(sender) ?? 0;
    const at = last >= second && last < second + 999 ? last + 1 : second;
    if (newest.size > 5_000) newest.clear();
    newest.set(sender, at);
    return new Date(at);
  }

  /**
   * Saves a text, photo or voice note, and gives back a problem to tell them about, if there was one. A photo or voice note
   * we couldn't understand is saved without words, so the website can show that it came. Our answer may never arrive.
   */
  async function save(person: WhatsAppSender, message: WhatsAppMessage, at: Date): Promise<string> {
    if (await store.hasMessage("whatsapp", message.id)) return "";
    const typed = (message.text?.body ?? message.image?.caption ?? "").trim().slice(0, 4000);
    const parts = typed ? [typed] : [];
    const shown = [...parts];
    let photo: { bytes: Uint8Array; type: string } | undefined;
    const voice = Boolean(message.audio);
    let problem = "";
    try {
      const sarvam = sarvamFor(person.userId);
      if (message.image) {
        const type = message.image.mime_type === "image/png" ? "image/png" : "image/jpeg";
        const file = await whatsapp.download(message.image, type === "image/png" ? "photo.png" : "photo.jpg", type, 9 * MB);
        photo = { bytes: new Uint8Array(await file.arrayBuffer()), type };
        parts.push(`[Photo: ${await understandPhoto(sarvam, file, person.language)}]`);
      }
      if (message.audio) {
        const type = (message.audio.mime_type ?? "audio/ogg").split(";")[0]!;
        const file = await whatsapp.download(message.audio, type === "audio/ogg" ? "note.ogg" : `note.${type.split("/")[1]}`, type, 16 * MB);
        const tooLong = secondsOf(new Uint8Array(await file.arrayBuffer())) > MOST_SECONDS;
        const text = tooLong ? "" : await hearVoice(sarvam, file);
        if (text) { parts.push(text); shown.push(text); }
        else if (tooLong) problem = "That voice note is too long for me. Keep each one under 30 seconds, and send as many as you like.";
        else problem = "I couldn't hear any words in that voice note. Try recording it again.";
      }
    } catch (error) {
      if (!(error instanceof SpendingLimitError)) logError(error);
      const what = message.image ? "photo" : "voice note";
      problem = `${error instanceof SpendingLimitError ? `That's all the ${what}s I can take today.` : `I couldn't open that ${what}.`} ${typed ? "I kept your words." : "You can type the news instead."}`;
    }
    if (parts.length === 0 && !message.image && !message.audio) return problem;
    await store.addWhatsAppMessage(person, {
      externalId: message.id, from: person.name, text: parts.join("\n").slice(0, 12_000), shown: shown.join("\n"), voice, at, ...(photo ? { photo } : {}),
    });
    return problem;
  }

  async function openFile(person: WhatsAppSender, { document }: WhatsAppMessage): Promise<string> {
    const name = document!.filename ?? "";
    const upload = `You can also upload it at ${site}/app, under Groups and platforms.`;
    if (!/\.(txt|zip)$/i.test(name)) return "I can read an exported WhatsApp chat, which ends in .txt or .zip. For anything else, send a text, a photo or a voice note.";
    // The file only says what time it was on the phone, and the website can ask the phone which time zone that is.
    if (!/^IN\./.test(person.id) && !person.phone?.startsWith("91")) return `Your phone isn't on an Indian number, so I can't tell which time zone that chat is in. Upload it at ${site}/app instead, under Groups and platforms.`;
    let text: string;
    try {
      text = await chatText(await whatsapp.download(document!, name, "", 20 * MB), 20 * MB);
    } catch (error) {
      if (!(error instanceof TooBigError)) logError(error);
      return error instanceof TooBigError ? "That file is too big. Export the chat again, and choose Without media." : `I couldn't open that file. Export the chat again, and choose Without media. ${upload}`;
    }
    return actions.readExport(person, text);
  }

  async function handle(sender: WhatsAppPerson, message: WhatsAppMessage, at: Date): Promise<void> {
    const person = await store.whatsappSender(sender, now());
    const words = message.text?.body ?? "";
    const code = CODE.exec(words);
    // Ten digits from someone already linked are more likely a phone number than a code.
    if (code && (code[1] || !person)) {
      codeTried(sender.id);
      const linked = await store.linkWhatsApp(code[2]!, sender, now());
      const linkedPerson = linked && (await store.whatsappSender(sender, now()));
      const several = linkedPerson && whichFamily(await store.chatFamilies(linkedPerson.memberId), false);
      return whatsapp.say(sender, linked
        ? `You're connected to ${linked.family}. Send me news as a text, photo or voice note, and I'll put it in the next call to ${linked.listeners}.\n\nYour family can see what you send on kushalama. Anything sensitive waits for a person to decide.\n\nSend ASK and I'll ask you for news every evening at 7. Send STOP to disconnect.${several ? `\n\n${several.how}` : ""}`
        : "That code is wrong or too old. Get a new one in kushalama, under Groups and platforms.");
    }
    if (!person) return whatsapp.say(sender, HOW);

    const choice = /^\s*family(?:\s+(\d+))?[\s.!]*$/i.exec(words);
    if (choice) {
      answered.delete(sender.id);
      return whatsapp.say(sender, await chooseFamily(store, "whatsapp", person.memberId, choice[1], false));
    }
    const command = /^\s*(stop|ask)[\s.!]*$/i.exec(words)?.[1]?.toLowerCase();
    if (command === "stop") {
      await store.unlinkWhatsApp(person.memberId);
      return whatsapp.say(sender, "Done. You're disconnected, and I won't write to you again. What you already sent is still on your family's page.");
    }
    if (command === "ask") {
      await store.setQuestionTime("whatsapp", person.memberId, "19:00");
      return whatsapp.say(sender, "I'll ask you for news every evening at 7. You can change the time or turn it off in kushalama, under Groups and platforms.");
    }
    if (message.interactive?.button_reply?.id === CALL.id) {
      await whatsapp.say(sender, "Making it now. This takes about a minute.");
      return whatsapp.say(sender, await actions.makeCall(person));
    }
    if (message.document) return whatsapp.say(sender, await openFile(person, message));
    if (!["text", "image", "audio"].includes(message.type)) {
      // Thumbs up and the like need no answer.
      if (["reaction", "system", "interactive", "button"].includes(message.type)) return;
      return whatsapp.say(sender, `I can't open that here. Send a text, a photo or a voice note. If it was an exported chat, upload it at ${site}/app, under Groups and platforms.`);
    }

    const problem = await save(person, message, at);
    if (problem) return whatsapp.say(sender, problem);
    await whatsapp.markRead(message.id).catch(logError);
    if (now().getTime() - (answered.get(sender.id) ?? 0) < ANSWER_EVERY) return;
    const several = whichFamily(await store.chatFamilies(person.memberId), false);
    await whatsapp.say(sender, `Got it${several ? `, for ${several.name}` : ""}. I'll put it in the next call to ${person.listeners}. Send more if you like.${several ? `\n\n${several.how}` : ""}`, [CALL]);
    // Only once it has gone out. After one that failed, the next message gets another try.
    if (answered.size > 5_000) answered.clear();
    answered.set(sender.id, now().getTime());
  }

  return async (message: WhatsAppMessage): Promise<void> => {
    const id = message.from_user_id ?? message.from;
    if (!id || seen.has(message.id)) return;
    if (seen.size > 5_000) seen.clear();
    seen.add(message.id);
    const sender = { id, phone: message.from ?? null };
    try {
      await handle(sender, message, timeOf(id, message));
    } catch (error) {
      await whatsapp.say(sender, "Something went wrong on my side. Please send that again in a minute.").catch(() => {});
      throw error;
    }
  };
}

/** How long a WhatsApp voice note is. Its last page says how many samples came before it, at 48,000 a second. 0 if it can't be told. */
export function secondsOf(audio: Uint8Array<ArrayBuffer>): number {
  const last = Buffer.from(audio.buffer, audio.byteOffset, audio.byteLength).lastIndexOf("OggS");
  return last < 0 || last + 14 > audio.length ? 0 : Number(new DataView(audio.buffer, audio.byteOffset).getBigInt64(last + 6, true)) / 48_000;
}
