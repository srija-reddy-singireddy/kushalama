import { setTimeout as wait } from "node:timers/promises";
import { logError } from "./log.ts";

export interface TelegramMessage {
  message_id: number;
  date: number;
  chat: { id: number; type: string; title?: string };
  from?: { is_bot: boolean; first_name: string; last_name?: string };
  text?: string;
  caption?: string;
  photo?: Array<{ file_id: string; file_size?: number }>;
  voice?: { file_id: string; duration: number; mime_type?: string };
  /** Something that happened in the chat, such as a pinned message, and not something anyone wrote. */
  pinned_message?: object;
  migrate_to_chat_id?: number;
}

export interface TelegramUpdate {
  update_id: number;
  message?: TelegramMessage;
  /** Someone tapped a button under one of our messages. */
  callback_query?: { id: string; data?: string; message?: { chat: { id: number; type: string } } };
  my_chat_member?: { chat: { id: number }; new_chat_member: { status: string } };
}

export class TelegramError extends Error {
  readonly status: number;
  constructor(status: number) {
    super("Telegram refused a request");
    this.status = status;
  }
}

/** Lost connections in a row before the log mentions it. */
const MANY_DROPS = 5;

/** Talks to Telegram as our bot. It asks for new messages, so it works without a public address. */
export class Telegram {
  readonly #token: string;
  readonly #fetch: typeof fetch;
  /** Empty until Telegram has answered once. */
  username = "";
  /** False until /setprivacy is set to Disable in @BotFather. */
  seesGroups = false;

  constructor(token: string, fetchImpl: typeof fetch = fetch) {
    this.#token = token;
    this.#fetch = fetchImpl;
  }

  /** Finds out who the bot is, which also shows that the token works. */
  async connect(): Promise<this> {
    const me = await this.#ask<{ username: string; can_read_all_group_messages?: boolean }>("getMe", {});
    this.seesGroups = me.can_read_all_group_messages === true;
    this.username = me.username;
    return this;
  }

  async #ask<T>(method: string, body: object | FormData, seconds = 20): Promise<T> {
    const res = await this.#fetch(`https://api.telegram.org/bot${this.#token}/${method}`, {
      method: "POST",
      ...(body instanceof FormData ? { body } : { body: JSON.stringify(body), headers: { "content-type": "application/json" } }),
      signal: AbortSignal.timeout(seconds * 1000),
    });
    // The address holds the token, so nothing about the request goes into the error.
    if (!res.ok) throw new TelegramError(res.status);
    return ((await res.json()) as { result: T }).result;
  }

  /** A button's id comes back in a callback_query when it is tapped. */
  async say(chatId: number | string, text: string, button?: { id: string; title: string }): Promise<void> {
    await this.#ask("sendMessage", { chat_id: chatId, text, ...(button ? { reply_markup: { inline_keyboard: [[{ text: button.title, callback_data: button.id }]] } } : {}) });
  }

  /** Stops the button from looking busy. */
  async tapped(queryId: string): Promise<void> {
    await this.#ask("answerCallbackQuery", { callback_query_id: queryId });
  }

  async sendVoice(chatId: number | string, audio: Uint8Array<ArrayBuffer>, caption: string): Promise<void> {
    const form = new FormData();
    form.set("chat_id", String(chatId));
    form.set("caption", caption.slice(0, 1000));
    form.set("voice", new Blob([audio], { type: "audio/mpeg" }), "reply.mp3");
    await this.#ask("sendVoice", form);
  }

  async leave(chatId: number | string): Promise<void> {
    await this.#ask("leaveChat", { chat_id: chatId });
  }

  async download(fileId: string, name: string, type: string): Promise<File> {
    const { file_path } = await this.#ask<{ file_path: string }>("getFile", { file_id: fileId });
    const res = await this.#fetch(`https://api.telegram.org/file/bot${this.#token}/${file_path}`, { signal: AbortSignal.timeout(30_000) });
    if (!res.ok) throw new TelegramError(res.status);
    return new File([await res.arrayBuffer()], name, { type });
  }

  /**
   * Passes on each update, in order, until `signal` stops it. Telegram keeps them for a day if this server is off.
   * If Telegram can't be reached at the start, it keeps trying, so one bad moment doesn't leave the bot off.
   */
  async poll(handle: (update: TelegramUpdate) => Promise<void>, signal?: AbortSignal, retryAfter = 15_000): Promise<void> {
    while (!this.username && !signal?.aborted) {
      try {
        await this.connect();
        console.log("Telegram is on.");
        if (!this.seesGroups) console.warn("The Telegram bot can't see group messages. In @BotFather, use /setprivacy and choose Disable.");
      } catch (error) {
        const refused = error instanceof TelegramError && [401, 404].includes(error.status);
        console.error(refused ? "Telegram is off. It didn't accept TELEGRAM_BOT_TOKEN, so copy it again from @BotFather." : "Telegram is off for now. It couldn't be reached, and will be tried again.");
        await wait(retryAfter);
      }
    }
    let offset = 0, shared = false, dropped = 0;
    while (!signal?.aborted) {
      let updates: TelegramUpdate[];
      try {
        updates = await this.#ask("getUpdates", { offset, timeout: 30, allowed_updates: ["message", "my_chat_member", "callback_query"] }, 45);
        if (shared) console.log("Telegram is back to one copy, and reading messages.");
        if (dropped >= MANY_DROPS) console.log("Telegram answers again.");
        [shared, dropped] = [false, 0];
      } catch (error) {
        // Telegram answers one copy at a time. While a new version starts, the old one runs beside it for a moment.
        const other = error instanceof TelegramError && error.status === 409;
        // fetch throws a TypeError when the connection is lost. That happens now and then, and Telegram keeps the messages for a day.
        dropped = error instanceof TypeError ? dropped + 1 : 0;
        if (dropped === MANY_DROPS) console.warn("Telegram's connection keeps dropping. It will be tried again until it works.");
        if (!other && !dropped) logError(error);
        if (other && !shared) console.warn("Another copy of Kushalama is using this Telegram bot. That's normal for a minute after a deploy. If it goes on, the same token is running somewhere else.");
        shared = other;
        await wait(Math.min(dropped === 1 ? 1_000 : 5_000, retryAfter));
        continue;
      }
      for (const update of updates) {
        for (let attempt = 1; attempt <= 3; attempt++) {
          try { await handle(update); break; }
          catch (error) { logError(error); await wait(attempt * 1_000); }
        }
        offset = update.update_id + 1;
      }
    }
  }
}
