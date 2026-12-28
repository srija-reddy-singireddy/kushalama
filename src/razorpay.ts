export interface PaymentPage {
  id: string;
  url: string;
}

/** Payment pages hosted by Razorpay, so card details never reach us. Only its test mode is allowed for now, where no real money moves. */
export class Razorpay {
  readonly #login: string;
  readonly #fetch: typeof fetch;

  constructor({ keyId, keySecret, fetch: fetchImpl = fetch }: { keyId: string; keySecret: string; fetch?: typeof fetch }) {
    if (!keyId.startsWith("rzp_test_")) throw new Error("RAZORPAY_KEY_ID must be a test key, starting with rzp_test_. Real payments aren't switched on yet.");
    this.#login = `Basic ${Buffer.from(`${keyId}:${keySecret}`).toString("base64")}`;
    this.#fetch = fetchImpl;
  }

  async #ask(path: string, body?: object): Promise<Record<string, unknown>> {
    const res = await this.#fetch(`https://api.razorpay.com/v1/payment_links${path}`, {
      method: body ? "POST" : "GET",
      headers: { authorization: this.#login, ...(body ? { "content-type": "application/json" } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) throw new Error(`Razorpay refused a request (${res.status})`);
    return (await res.json()) as Record<string, unknown>;
  }

  /** A page that works for a day. Afterwards the person is sent to `back`. */
  async page({ paise, about, reference, back, now }: { paise: number; about: string; reference: string; back: string; now: Date }): Promise<PaymentPage> {
    const link = await this.#ask("", {
      amount: paise, currency: "INR", description: about, reference_id: reference, callback_url: back, callback_method: "get",
      expire_by: Math.floor(now.getTime() / 1000) + 86_400, notify: { sms: false, email: false }, reminder_enable: false,
    });
    if (typeof link.id !== "string" || typeof link.short_url !== "string" || !link.short_url.startsWith("https://")) throw new Error("Razorpay's answer made no sense");
    return { id: link.id, url: link.short_url };
  }

  /** Asks Razorpay itself, because anyone could open the address people come back to. */
  async status(id: string, paise: number): Promise<"open" | "paid" | "closed"> {
    const { status, amount_paid: paid, currency } = await this.#ask(`/${encodeURIComponent(id)}`);
    if (status === "paid" && Number(paid) >= paise && currency === "INR") return "paid";
    return status === "expired" || status === "cancelled" ? "closed" : "open";
  }
}
