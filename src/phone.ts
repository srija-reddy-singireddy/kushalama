export interface PhoneOptions {
  authId: string;
  authToken: string;
  /** Our number and the listener's, both like +919876543210. */
  from: string;
  to: string;
  fetch?: typeof fetch;
}

/** Places calls through Vobiz. It can only ever dial the one configured listener. */
export class Phone {
  readonly #options: PhoneOptions;

  constructor(options: PhoneOptions) {
    for (const number of [options.from, options.to]) {
      if (!/^\+\d{8,15}$/.test(number)) throw new Error("Phone numbers must look like +919876543210");
    }
    this.#options = options;
  }

  async call(answerUrl: string): Promise<string> {
    const { authId, authToken, from, to, fetch: fetchImpl = fetch } = this.#options;
    const res = await fetchImpl(`https://api.vobiz.ai/api/v1/Account/${encodeURIComponent(authId)}/Call/`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-auth-id": authId, "x-auth-token": authToken },
      body: JSON.stringify({ from, to, answer_url: answerUrl, answer_method: "POST", ring_timeout: 45, time_limit: 300 }),
      signal: AbortSignal.timeout(20_000),
    });
    // A failed or timed-out call is not retried, so the phone never rings twice by accident.
    if (!res.ok) throw new Error(`The call could not be placed (${res.status}): ${(await res.text()).slice(0, 300)}`);
    return ((await res.json()) as { request_uuid: string }).request_uuid;
  }
}

const escapeXml = (s: string) =>
  s.replace(/[<>&"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** What happens when the call is answered: play the bulletin, then record a reply. */
export function answerXml(audioUrl: string, recordedUrl: string, emptyUrl: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<Response>
  <Play>${escapeXml(audioUrl)}</Play>
  <Record action="${escapeXml(emptyUrl)}" method="POST" callbackUrl="${escapeXml(recordedUrl)}" callbackMethod="POST" maxLength="29" timeout="5" playBeep="true" fileFormat="mp3"/>
  <Hangup/>
</Response>`;
}

export const EMPTY_XML = `<?xml version="1.0" encoding="UTF-8"?>\n<Response></Response>`;
