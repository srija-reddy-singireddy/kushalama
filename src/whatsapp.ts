import { challenge, openSigned } from "./meta.ts";

const API = "https://graph.facebook.com/v27.0";

export interface WhatsAppOptions {
  /** Meta's id for our number. */
  numberId: string;
  /** The number itself, in digits with the country code, for links that open a chat with us. */
  number: string;
  accessToken: string;
  appSecret: string;
  /** Our own word, typed into Meta's dashboard as well, that proves the first request is from Meta. */
  verifyToken: string;
  /** The approved message that asks for news. Without it, only people who wrote in the last day are asked. */
  questionTemplate?: string;
  fetch?: typeof fetch;
}

/** Someone who writes to us. Their number is missing if they hide it behind a username. */
export interface WhatsAppPerson {
  id: string;
  phone: string | null;
}

interface Media {
  id: string;
  mime_type?: string;
  caption?: string;
  filename?: string;
}

export interface WhatsAppMessage {
  id: string;
  from?: string;
  from_user_id?: string;
  timestamp: string;
  type: string;
  text?: { body: string };
  image?: Media;
  audio?: Media;
  document?: Media;
  interactive?: { button_reply?: { id: string } };
}

interface Delivery {
  entry?: Array<{ changes?: Array<{ value?: {
    metadata?: { phone_number_id: string };
    messages?: WhatsAppMessage[];
    statuses?: Array<{ status: string; errors?: Array<{ code: number }> }>;
  } }> }>;
}

/** The file is bigger than we will open. */
export class TooBigError extends Error {}

/** Meta's official WhatsApp API, for our own number. */
export class WhatsApp {
  readonly #options: WhatsAppOptions;

  constructor(options: WhatsAppOptions) {
    this.#options = options;
  }

  get canAskAnytime(): boolean {
    return Boolean(this.#options.questionTemplate);
  }

  /** Opens a chat with us, with the words already typed. */
  link(words: string): string {
    return `https://wa.me/${this.#options.number}?text=${encodeURIComponent(words)}`;
  }

  challenge(query: URLSearchParams): string | null {
    return challenge(query, this.#options.verifyToken);
  }

  /** The messages in a signed request, and Meta's error codes for any of ours that didn't arrive. Null if the signature is wrong. */
  open(body: Uint8Array, signature: string): { messages: WhatsAppMessage[]; undelivered: number[]; otherNumber: boolean } | null {
    const sent = openSigned<Delivery>(body, signature, this.#options.appSecret);
    if (!sent) return null;
    const all = (sent.entry ?? []).flatMap((e) => e.changes ?? []);
    const ours = all.flatMap(({ value }) => (value?.metadata?.phone_number_id === this.#options.numberId ? [value] : []));
    return {
      messages: ours.flatMap((v) => v.messages ?? []),
      // Most likely the wrong ID in the settings, which would otherwise look as if nobody had written.
      otherNumber: all.some(({ value }) => Boolean(value?.messages?.length) && value?.metadata?.phone_number_id !== this.#options.numberId),
      undelivered: ours.flatMap((v) => v.statuses ?? []).filter((s) => s.status === "failed").map((s) => s.errors?.[0]?.code ?? 0),
    };
  }

  async #ask(path: string, init: RequestInit): Promise<Response> {
    const { accessToken, fetch: fetchImpl = fetch } = this.#options;
    const res = await fetchImpl(path.startsWith("https:") ? path : `${API}/${path}`, {
      ...init, headers: { ...(init.headers as Record<string, string>), authorization: `Bearer ${accessToken}` }, signal: AbortSignal.timeout(30_000),
    });
    if (res.ok) return res;
    // Only the code is kept, because Meta's own words can include the person's number.
    const { error } = (await res.json().catch(() => ({}))) as { error?: { code?: number } };
    const code = Number(error?.code) || "unknown";
    // The log leaves out an error's own words, but keeps these two.
    throw Object.assign(new Error(`WhatsApp refused a request (${res.status}, code ${code})`), { name: "WhatsAppError", status: res.status, code });
  }

  async #send(message: object): Promise<void> {
    await this.#ask(`${this.#options.numberId}/messages`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ messaging_product: "whatsapp", ...message }),
    });
  }

  async #to({ id, phone }: WhatsAppPerson, message: object): Promise<void> {
    await this.#send({ recipient_type: "individual", ...(phone ? { to: phone } : { recipient: id }), ...message });
  }

  /** Only allowed within 24 hours of their last message. `buttons` can be up to 3, with 20 letters each. */
  async say(person: WhatsAppPerson, text: string, buttons: Array<{ id: string; title: string }> = []): Promise<void> {
    await this.#to(person, buttons.length === 0
      ? { type: "text", text: { body: text } }
      : { type: "interactive", interactive: { type: "button", body: { text }, action: { buttons: buttons.map((b) => ({ type: "reply", reply: b })) } } });
  }

  /** The approved question, which can be sent at any time. */
  async askForNews(person: WhatsAppPerson, listeners: string): Promise<void> {
    await this.#to(person, { type: "template", template: {
      name: this.#options.questionTemplate, language: { code: "en" }, components: [{ type: "body", parameters: [{ type: "text", text: listeners }] }],
    } });
  }

  async sendAudio(person: WhatsAppPerson, audio: Uint8Array<ArrayBuffer>): Promise<void> {
    const form = new FormData();
    form.set("messaging_product", "whatsapp");
    form.set("file", new Blob([audio], { type: "audio/mpeg" }), "reply.mp3");
    const { id } = (await (await this.#ask(`${this.#options.numberId}/media`, { method: "POST", body: form })).json()) as { id: string };
    await this.#to(person, { type: "audio", audio: { id } });
  }

  /** Checks the token and the number. Returns what is wrong, or null. */
  async check(): Promise<string | null> {
    try {
      const { display_phone_number } = (await (await this.#ask(`${this.#options.numberId}?fields=display_phone_number`, {})).json()) as { display_phone_number: string };
      return display_phone_number.replace(/\D/g, "") === this.#options.number ? null : "WHATSAPP_NUMBER isn't the number that WHATSAPP_NUMBER_ID belongs to.";
    } catch (error) {
      return `${(error as Error).message}. Check WHATSAPP_NUMBER_ID, and that WHATSAPP_ACCESS_TOKEN hasn't run out.`;
    }
  }

  /** Turns the ticks on their message blue. */
  async markRead(messageId: string): Promise<void> {
    await this.#send({ status: "read", message_id: messageId });
  }

  async download({ id }: Media, name: string, type: string, most: number): Promise<File> {
    const { url, file_size } = (await (await this.#ask(id, {})).json()) as { url: string; file_size: number | string };
    if (Number(file_size) > most) throw new TooBigError();
    return new File([await (await this.#ask(url, {})).arrayBuffer()], name, { type });
  }
}
