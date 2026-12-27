import { challenge, openSigned } from "./meta.ts";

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
    return challenge(query, this.#options.verifyToken);
  }

  /** The messages in a signed request, or null if the signature is wrong. */
  open(body: Uint8Array, signature: string): InstagramMessage[] | null {
    const sent = openSigned<{ entry?: Array<{ messaging?: InstagramMessage[] }> }>(body, signature, this.#options.appSecret);
    return sent && (sent.entry ?? []).flatMap((e) => e.messaging ?? [])
      .filter(({ sender, message }) => message && sender.id !== this.#options.accountId && !message.is_echo && !message.is_self && !message.is_deleted);
  }

  /**
   * Checks the token and the account, then asks Meta to send us that account's messages. Without that,
   * nothing arrives. Returns what is wrong, or null.
   */
  async setUp(): Promise<string | null> {
    const { accountId, username, accessToken, fetch: fetchImpl = fetch } = this.#options;
    const ask = (path: string, method: string) => fetchImpl(`${API}/${path}`, { method, headers: { authorization: `Bearer ${accessToken}` }, signal: AbortSignal.timeout(20_000) });
    const res = await ask("me?fields=user_id,username", "GET");
    if (!res.ok) return `Instagram didn't accept INSTAGRAM_ACCESS_TOKEN (${res.status}).`;
    const me = (await res.json()) as { user_id: string | number; username: string };
    if (String(me.user_id) !== accountId) return `INSTAGRAM_ACCOUNT_ID should be ${me.user_id}.`;
    if (me.username !== username) return `INSTAGRAM_USERNAME should be ${me.username}, without an @.`;
    const subscribed = await ask(`${accountId}/subscribed_apps?subscribed_fields=messages`, "POST");
    return subscribed.ok ? null : `Instagram didn't agree to send us messages (${subscribed.status}). Does the token allow managing messages?`;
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
