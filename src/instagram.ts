import { createHmac, timingSafeEqual } from "node:crypto";

const API = "https://graph.instagram.com/v27.0";

export interface InstagramOptions {
  accountId: string;
  username: string;
  accessToken: string;
  appSecret: string;
  /** Our own word, typed into Meta's dashboard as well, that proves the first request is from Meta. */
  verifyToken: string;
  fetch?: typeof fetch;
}

export interface InstagramMessage {
  sender: { id: string };
  message?: {
    mid: string;
    text?: string;
    is_echo?: boolean;
    is_self?: boolean;
    is_deleted?: boolean;
    quick_reply?: { payload: string };
    attachments?: Array<{ type: string; payload?: { url?: string; title?: string } }>;
  };
}

/** Meta's official messaging API, for our own professional account. */
export class Instagram {
  readonly #options: InstagramOptions;
  readonly username: string;

  constructor(options: InstagramOptions) {
    this.#options = options;
    this.username = options.username;
  }

  /** What to answer when Meta checks our address, or null if it isn't Meta. */
  challenge(query: URLSearchParams): string | null {
    const known = query.get("hub.mode") === "subscribe" && query.get("hub.verify_token") === this.#options.verifyToken;
    return known ? query.get("hub.challenge") : null;
  }

  /** The messages in a signed request, or null if the signature is wrong. */
  open(body: Uint8Array, signature: string): InstagramMessage[] | null {
    const right = Buffer.from(`sha256=${createHmac("sha256", this.#options.appSecret).update(body).digest("hex")}`);
    const given = Buffer.from(signature);
    if (right.length !== given.length || !timingSafeEqual(right, given)) return null;
    const { entry = [] } = JSON.parse(Buffer.from(body).toString("utf8")) as { entry?: Array<{ messaging?: InstagramMessage[] }> };
    return entry.flatMap((e) => e.messaging ?? [])
      .filter(({ sender, message }) => message && sender.id !== this.#options.accountId && !message.is_echo && !message.is_self && !message.is_deleted);
  }

  /** `choices` become buttons. Instagram allows 13, with 20 letters each. */
  async say(to: string, text: string, choices: Array<{ title: string; payload: string }> = []): Promise<void> {
    const { accountId, accessToken, fetch: fetchImpl = fetch } = this.#options;
    const res = await fetchImpl(`${API}/${accountId}/messages`, {
      method: "POST",
      headers: { authorization: `Bearer ${accessToken}`, "content-type": "application/json" },
      body: JSON.stringify({
        recipient: { id: to },
        message: { text, ...(choices.length > 0 ? { quick_replies: choices.slice(0, 13).map((c) => ({ content_type: "text", title: c.title.slice(0, 20), payload: c.payload })) } : {}) },
      }),
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) throw new Error(`Instagram refused a message (${res.status})`);
  }
}
