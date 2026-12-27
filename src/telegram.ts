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
  migrate_to_chat_id?: number;
}

export interface TelegramUpdate {
  update_id: number;
  message?: TelegramMessage;
  my_chat_member?: { chat: { id: number }; new_chat_member: { status: string } };
}

export class TelegramError extends Error {
  readonly status: number;
  constructor(status: number) {
    super("Telegram refused a request");
    this.status = status;
  }
}

/** Talks to Telegram as our bot. It asks for new messages, so it works without a public address. */
export class Telegram {
  readonly #token: string;
  readonly #fetch: typeof fetch;
  readonly username: string;
  /** False until /setprivacy is set to Disable in @BotFather. */
  readonly seesGroups: boolean;

  private constructor(token: string, fetchImpl: typeof fetch, username: string, seesGroups: boolean) {
    this.#token = token;
    this.#fetch = fetchImpl;
    this.username = username;
    this.seesGroups = seesGroups;
  }

  static async connect(token: string, fetchImpl: typeof fetch = fetch): Promise<Telegram> {
    const me = await new Telegram(token, fetchImpl, "", false).#ask<{ username: string; can_read_all_group_messages?: boolean }>("getMe", {});
    return new Telegram(token, fetchImpl, me.username, me.can_read_all_group_messages === true);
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

  async say(chatId: number | string, text: string): Promise<void> {
    await this.#ask("sendMessage", { chat_id: chatId, text });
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

  /** Passes on each update, in order, until `signal` stops it. Telegram keeps them for a day if this server is off. */
  async poll(handle: (update: TelegramUpdate) => Promise<void>, signal?: AbortSignal): Promise<void> {
    let offset = 0;
    while (!signal?.aborted) {
      let updates: TelegramUpdate[];
      try {
        updates = await this.#ask("getUpdates", { offset, timeout: 30, allowed_updates: ["message", "my_chat_member"] }, 45);
      } catch (error) {
        logError(error);
        await wait(5_000);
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
