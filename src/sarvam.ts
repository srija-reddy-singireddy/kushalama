const BASE_URL = "https://api.sarvam.ai";
/** Slower than normal, so it is easy to follow on a phone. */
const PACE = 0.8;
const RETRYABLE = new Set([429, 500, 502, 503, 504]);

export class SarvamError extends Error {
  readonly status: number;
  constructor(status: number, path: string, body: string) {
    super(`Sarvam ${path} failed with ${status}: ${body.slice(0, 500)}`);
    this.status = status;
  }
}

export interface SarvamOptions {
  apiKey: string;
  fetch?: typeof fetch;
  retryDelayMs?: number;
}

export type ChatContent =
  | string
  | Array<{ type: "text"; text: string } | { type: "image_url"; image_url: { url: string } }>;

export class Sarvam {
  readonly #apiKey: string;
  readonly #fetch: typeof fetch;
  readonly #retryDelayMs: number;

  constructor({ apiKey, fetch: fetchImpl = fetch, retryDelayMs = 1000 }: SarvamOptions) {
    if (!apiKey) throw new Error("SARVAM_API_KEY is not set");
    this.#apiKey = apiKey;
    this.#fetch = fetchImpl;
    this.#retryDelayMs = retryDelayMs;
  }

  #post<T>(path: string, body: FormData | object): Promise<T> {
    return this.#request<T>("POST", path, body);
  }

  async #request<T>(method: "GET" | "POST", path: string, body?: FormData | object): Promise<T> {
    const isForm = body instanceof FormData;
    for (let attempt = 0; ; attempt++) {
      const res = await this.#fetch(BASE_URL + path, {
        method,
        headers: {
          "api-subscription-key": this.#apiKey,
          ...(isForm || !body ? {} : { "content-type": "application/json" }),
        },
        ...(body ? { body: isForm ? body : JSON.stringify(body) } : {}),
        signal: AbortSignal.timeout(90_000),
      });
      if (res.ok) return (await res.json()) as T;
      const text = await res.text();
      // Being asked to slow down is worth more patience than a server error.
      const lastTry = res.status === 429 ? 5 : 2;
      if (!RETRYABLE.has(res.status) || attempt >= lastTry) throw new SarvamError(res.status, path, text);
      await new Promise((r) => setTimeout(r, this.#retryDelayMs * 2 ** attempt));
    }
  }

  async #chat(body: object): Promise<string> {
    const res = await this.#post<{
      choices: Array<{ finish_reason: string; message: { content: string | null } }>;
    }>("/v2/chat/completions", body);
    const choice = res.choices[0];
    if (!choice?.message.content || choice.finish_reason === "length") {
      throw new Error(`Chat reply was incomplete (finish_reason: ${choice?.finish_reason})`);
    }
    return choice.message.content;
  }

  /** Ask Sarvam-105B for a reply that matches a JSON schema. */
  async chatJson<T>(system: string, user: string, name: string, schema: object): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      try {
        const content = await this.#chat({
          model: "sarvam-105b",
          reasoning_effort: "low",
          // Steady first, then a little variety, so a retry doesn't repeat the same mistake.
          temperature: attempt === 0 ? 0 : 0.4,
          max_tokens: 2500,
          messages: [
            { role: "system", content: system },
            { role: "user", content: user },
          ],
          response_format: { type: "json_schema", json_schema: { name, strict: true, schema } },
        });
        return JSON.parse(content) as T;
      } catch (error) {
        // The model sometimes rambles past the limit. Network and key errors are handled in #post.
        if (error instanceof SarvamError || attempt === 4) throw error;
      }
    }
  }

  /** Ask Prism to sort something. It returns choices and probabilities, never free text. */
  async classify<T>(state: object, questions: object): Promise<T> {
    const res = await this.#post<{ answers: T }>("/v2/systemone", { model: "sarvam-prism", state, questions });
    return res.answers;
  }

  /** Describe a photo in plain English. The image must be inlined as base64. */
  async describePhoto(image: Uint8Array, mimeType: string): Promise<string> {
    const url = `data:${mimeType};base64,${Buffer.from(image).toString("base64")}`;
    const content: ChatContent = [
      {
        type: "text",
        text:
          "Describe this family photo in one or two plain sentences. Read out any text on " +
          "certificates, medals or banners. Do not guess names, relationships or places.",
      },
      { type: "image_url", image_url: { url } },
    ];
    return this.#chat({ model: "gemma4", max_tokens: 800, messages: [{ role: "user", content }] });
  }

  /** Transcribe a clip of up to 30 seconds. The language is detected automatically. */
  async transcribe(audio: Blob, filename: string): Promise<{ text: string; language: string }> {
    const form = new FormData();
    form.set("file", audio, filename);
    form.set("model", "saaras:v4");
    form.set("mode", "codemix");
    const res = await this.#post<{ transcript: string; language_code: string }>("/speech-to-text", form);
    return { text: res.transcript, language: res.language_code };
  }

  /** Turn a relative's voice note of up to 30 seconds into tidy text, without the ums. */
  async dictate(audio: Blob, filename: string): Promise<string> {
    const form = new FormData();
    form.set("file", audio, filename);
    return (await this.#post<{ text: string }>("/v2/dictate", form)).text;
  }

  /** One sentence at a time. Given a whole reply, the model once turned "Very happy, Anil" into "Goodbye Anil". */
  async toEnglish(telugu: string): Promise<string> {
    const sentences = telugu.slice(0, 2000).match(/[^.?!]+[.?!]*/g) ?? [];
    const translated: string[] = [];
    for (const sentence of sentences.map((s) => s.trim()).filter(Boolean)) {
      translated.push(await this.#translate(sentence, "te-IN", "en-IN"));
    }
    return translated.join(" ");
  }

  /** Casual Telugu. The model writes "అనిల్-కి", and the hyphen would be heard as a pause. */
  async toTelugu(english: string): Promise<string> {
    const text = await this.#translate(english, "en-IN", "te-IN", {
      model: "mayura:v1", mode: "modern-colloquial", output_script: "fully-native",
    });
    return text.replace(/-(?=\p{Script=Telugu})/gu, "\u200c").replaceAll("జాన్యువరి", "జనవరి");
  }

  async #translate(
    input: string, source: string, target: string,
    style: Record<string, string> = { model: "sarvam-translate:v1", mode: "formal" },
  ): Promise<string> {
    const res = await this.#post<{ translated_text: string }>("/translate", {
      input,
      source_language_code: source,
      target_language_code: target,
      ...style,
    });
    return res.translated_text.trim();
  }

  /** Read every line on an invitation or certificate. Returns "" if there is no text. */
  async readDocument(image: Blob, filename: string): Promise<string> {
    const form = new FormData();
    form.set("file", image, filename);
    form.set("language", "te-IN");
    form.set("output_format", "md");
    const { job_id } = await this.#post<{ job_id: string }>("/doc-ai/v1/job/parse", form);
    const job = `/doc-ai/v1/job/${encodeURIComponent(job_id)}`;
    for (let check = 0; check < 15; check++) {
      const { status } = await this.#request<{ status: string }>("GET", `${job}/status`);
      if (status === "failed" || status === "rejected") throw new Error(`Reading the document ${status}`);
      if (status === "completed" || status === "partially_completed") {
        const { documents } = await this.#request<{
          documents: Array<{ pages: Array<{ blocks: Array<{ text?: string; reading_order: number }> }> }>;
        }>("GET", `${job}/results`);
        return (documents[0]?.pages ?? [])
          .flatMap((page) => [...page.blocks].sort((a, b) => a.reading_order - b.reading_order))
          .map((block) => block.text?.trim() ?? "")
          .filter(Boolean)
          .join("\n");
      }
      await new Promise((r) => setTimeout(r, this.#retryDelayMs));
    }
    throw new Error("Reading the document took too long");
  }

  /** Save a voice. Only call this with a clip its speaker agreed to have cloned. */
  async createVoice(clip: Blob, filename: string, name: string, language: string): Promise<string> {
    const form = new FormData();
    form.set("file", clip, filename);
    form.set("name", name);
    form.set("language", language);
    const res = await this.#post<{ data: { voice_id: string } }>("/voices/create", form);
    return res.data.voice_id;
  }

  async speakCloned(text: string, voiceId: string): Promise<Buffer> {
    const form = new FormData();
    form.set("text", text);
    form.set("voice_id", voiceId);
    form.set("language_code", "te-IN");
    form.set("enable_qc", "true");
    form.set("output_audio_codec", "mp3");
    const res = await this.#post<{ audio_b64: string }>("/voices/clone", form);
    return Buffer.from(res.audio_b64, "base64");
  }

  async speakStock(text: string, speaker = "shubh_enhi_ads"): Promise<Buffer> {
    const res = await this.#post<{ audios: string[] }>("/text-to-speech", {
      text,
      language_code: "te-IN",
      model: "bulbul:v4-flash",
      speaker,
      output_audio_codec: "mp3",
      pace: PACE,
    });
    const audio = res.audios[0];
    if (!audio) throw new Error("Text to speech returned no audio");
    return Buffer.from(audio, "base64");
  }
}
