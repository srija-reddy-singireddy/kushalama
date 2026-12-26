/** Signed links for one call. */
export interface CallLinks {
  answer: string;
  audio: string;
  recorded: string;
  empty: string;
  ended: string;
}

/** What the app needs from a company that places phone calls. Another one can be added by writing these four. */
export interface CallService {
  /** Rings the phone. Finishing doesn't mean anyone picked up. */
  call(to: string, links: CallLinks): Promise<void>;
  /** What to do once it is answered: play the bulletin, then record a reply. */
  answer(links: CallLinks): string;
  /** Where the recorded reply is, from what the service sent to the `recorded` link. */
  recordingUrl(form: FormData): string;
  downloadRecording(url: string): Promise<Uint8Array<ArrayBuffer>>;
}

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

  /** Recordings need our login, which is only ever sent to Vobiz itself, even after a redirect. */
  async downloadRecording(url: string): Promise<Uint8Array<ArrayBuffer>> {
    const { authId, authToken, fetch: fetchImpl = fetch } = this.#options;
    let next = new URL(url);
    if (!isVobiz(next)) throw new Error("The recording link is not from Vobiz");
    for (let hop = 0; hop < 4; hop++) {
      const res = await fetchImpl(next.href, {
        headers: isVobiz(next) ? { "x-auth-id": authId, "x-auth-token": authToken } : {},
        redirect: "manual",
        signal: AbortSignal.timeout(30_000),
      });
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
}

const isVobiz = (url: URL) => url.protocol === "https:" && url.hostname.endsWith(".vobiz.ai");

const escapeXml = (s: string) =>
  s.replace(/[<>&"']/g, (c) => `&#${c.charCodeAt(0)};`);

export const EMPTY_XML = `<?xml version="1.0" encoding="UTF-8"?>\n<Response></Response>`;
