const BASE_URL = "https://api.sarvam.ai";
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

  async #post<T>(path: string, body: FormData | object): Promise<T> {
    const isForm = body instanceof FormData;
    for (let attempt = 0; ; attempt++) {
      const res = await this.#fetch(BASE_URL + path, {
        method: "POST",
        headers: {
          "api-subscription-key": this.#apiKey,
          ...(isForm ? {} : { "content-type": "application/json" }),
        },
        body: isForm ? body : JSON.stringify(body),
        signal: AbortSignal.timeout(90_000),
      });
      if (res.ok) return (await res.json()) as T;
      const text = await res.text();
      if (!RETRYABLE.has(res.status) || attempt === 2) throw new SarvamError(res.status, path, text);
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
    const content = await this.#chat({
      model: "sarvam-105b",
      reasoning_effort: "low",
      max_tokens: 6000,
      messages: [
        { role: "system", content: system },
        { role: "user", content: user },
      ],
      response_format: { type: "json_schema", json_schema: { name, strict: true, schema } },
    });
    return JSON.parse(content) as T;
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
    });
    const audio = res.audios[0];
    if (!audio) throw new Error("Text to speech returned no audio");
    return Buffer.from(audio, "base64");
  }
}
