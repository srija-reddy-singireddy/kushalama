/** Signed links for one call. */
export interface CallLinks {
  answer: string;
  audio: string;
  recorded: string;
  empty: string;
  ended: string;
}

/** What the app needs from a company that places phone calls. Another one can be added by writing these five. */
export interface CallService {
  /** Rings the phone. Finishing doesn't mean anyone picked up. */
  call(to: string, links: CallLinks): Promise<void>;
  /** What to do once it is answered: play the bulletin, then record a reply. */
  answer(links: CallLinks): string;
  /** Where the recorded reply is, from what the service sent to the `recorded` link. */
  recordingUrl(form: FormData): string;
  downloadRecording(url: string): Promise<Uint8Array<ArrayBuffer>>;
  /** How long the call was, from what the service sent to the `ended` link. Null if it doesn't say. */
  seconds(form: FormData): number | null;
}

const secondsIn = (value: FormDataEntryValue | null) => (/^\d{1,6}$/.test(String(value)) ? Number(value) : null);

export interface VobizOptions {
  authId: string;
  authToken: string;
  /** Our number, like +919876543210. */
  from: string;
  fetch?: typeof fetch;
}

const checkNumber = (number: string) => {
  if (!/^\+\d{8,15}$/.test(number)) throw new Error("Phone numbers must look like +919876543210");
};

/** Places calls through Vobiz. The app decides who may be called. */
export class Vobiz implements CallService {
  readonly #options: VobizOptions;

  constructor(options: VobizOptions) {
    checkNumber(options.from);
    this.#options = options;
  }

  async call(to: string, links: CallLinks): Promise<void> {
    checkNumber(to);
    const { authId, authToken, from, fetch: fetchImpl = fetch } = this.#options;
    const res = await fetchImpl(`https://api.vobiz.ai/api/v1/Account/${encodeURIComponent(authId)}/Call/`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-auth-id": authId, "x-auth-token": authToken },
      body: JSON.stringify({
        from, to, answer_url: links.answer, answer_method: "POST", hangup_url: links.ended, hangup_method: "POST",
        ring_timeout: 45, time_limit: 300,
      }),
      signal: AbortSignal.timeout(20_000),
    });
    // A failed or timed-out call is not retried, so the phone never rings twice by accident.
    if (!res.ok) throw new Error(`The call could not be placed (${res.status}): ${(await res.text()).slice(0, 300)}`);
  }

  answer = ({ audio, recorded, empty }: CallLinks) => `<?xml version="1.0" encoding="UTF-8"?>
<Response>
  <Play>${escapeXml(audio)}</Play>
  <Record action="${escapeXml(empty)}" method="POST" callbackUrl="${escapeXml(recorded)}" callbackMethod="POST" maxLength="29" timeout="5" playBeep="true" fileFormat="mp3"/>
  <Hangup/>
</Response>`;

  recordingUrl = (form: FormData) => String(form.get("RecordUrl") ?? form.get("RecordFile") ?? "");

  seconds = (form: FormData) => secondsIn(form.get("Duration"));

  downloadRecording(url: string): Promise<Uint8Array<ArrayBuffer>> {
    const { authId, authToken, fetch: fetchImpl = fetch } = this.#options;
    return download(url, ".vobiz.ai", { "x-auth-id": authId, "x-auth-token": authToken }, fetchImpl);
  }
}

export interface TwilioOptions {
  accountSid: string;
  authToken: string;
  /** Twilio's number, like +15551234567. */
  from: string;
  fetch?: typeof fetch;
}

/** Twilio's own code says what went wrong. Its words can include the phone number, so they are left out. */
export class TwilioError extends Error {
  readonly status: number;
  readonly code: number;
  constructor(status: number, code: number) {
    super("Twilio refused a request");
    this.status = status;
    this.code = code;
  }
}

/** Places calls through Twilio. A trial account can play the bulletin, but can't record the reply. */
export class Twilio implements CallService {
  readonly #options: TwilioOptions;

  constructor(options: TwilioOptions) {
    checkNumber(options.from);
    if (!/^AC[0-9a-f]{32}$/i.test(options.accountSid)) throw new Error("TWILIO_ACCOUNT_SID should be AC and then 32 letters and digits");
    this.#options = options;
  }

  #login = () => ({ authorization: `Basic ${Buffer.from(`${this.#options.accountSid}:${this.#options.authToken}`).toString("base64")}` });

  async #ask(path: string, form?: Record<string, string>): Promise<Response> {
    const { accountSid, fetch: fetchImpl = fetch } = this.#options;
    const res = await fetchImpl(`https://api.twilio.com/2010-04-01/Accounts/${accountSid}${path}`, {
      headers: this.#login(), ...(form ? { method: "POST", body: new URLSearchParams(form) } : {}), signal: AbortSignal.timeout(20_000),
    });
    if (res.ok) return res;
    const { code } = (await res.json().catch(() => ({}))) as { code?: number };
    throw new TwilioError(res.status, Number(code) || 0);
  }

  /** A trial only lets a few settings be sent, so the rest are left as they usually are. A failed call is not retried. */
  async call(to: string, links: CallLinks): Promise<void> {
    checkNumber(to);
    await this.#ask("/Calls.json", { To: to, From: this.#options.from, Url: links.answer, StatusCallback: links.ended });
  }

  answer = ({ audio, recorded, empty }: CallLinks) => `<?xml version="1.0" encoding="UTF-8"?>
<Response>
  <Play>${escapeXml(audio)}</Play>
  <Record action="${escapeXml(empty)}" method="POST" recordingStatusCallback="${escapeXml(recorded)}" recordingStatusCallbackMethod="POST" maxLength="29" timeout="5" playBeep="true"/>
  <Hangup/>
</Response>`;

  /** Without the ending, Twilio sends a much bigger WAV file. */
  recordingUrl = (form: FormData) => {
    const url = String(form.get("RecordingUrl") ?? "");
    return url && `${url}.mp3`;
  };

  seconds = (form: FormData) => secondsIn(form.get("CallDuration"));

  downloadRecording = (url: string) => download(url, ".twilio.com", this.#login(), this.#options.fetch ?? fetch);

  /** Checks the login. Says whether this is a trial. */
  async check(): Promise<{ trial: boolean }> {
    const { type } = (await (await this.#ask(".json")).json()) as { type: string };
    return { trial: type === "Trial" };
  }
}

/** Recordings need our login, which is only ever sent to the phone service itself, even after a redirect. */
async function download(url: string, host: string, login: Record<string, string>, fetchImpl: typeof fetch): Promise<Uint8Array<ArrayBuffer>> {
  const isTheirs = (link: URL) => link.protocol === "https:" && link.hostname.endsWith(host);
  let next = new URL(url);
  if (!isTheirs(next)) throw new Error("The recording link is not from the phone service");
  for (let hop = 0; hop < 4; hop++) {
    const res = await fetchImpl(next.href, { headers: isTheirs(next) ? login : {}, redirect: "manual", signal: AbortSignal.timeout(30_000) });
    const location = res.headers.get("location");
    if (res.status >= 300 && res.status < 400 && location) {
      next = new URL(location, next);
      if (next.protocol !== "https:") throw new Error("The recording link is not secure");
      continue;
    }
    if (!res.ok) throw new Error(`Could not download the reply (${res.status})`);
    return new Uint8Array(await res.arrayBuffer());
  }
  throw new Error("The recording link redirected too many times");
}

const escapeXml = (s: string) =>
  s.replace(/[<>&"']/g, (c) => `&#${c.charCodeAt(0)};`);

export const EMPTY_XML = `<?xml version="1.0" encoding="UTF-8"?>\n<Response></Response>`;
