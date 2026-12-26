/** Private photos and audio. Paths are built by the store, never taken from a request. */
export interface Files {
  save(path: string, bytes: Uint8Array, type: string): Promise<void>;
  read(path: string): Promise<Uint8Array<ArrayBuffer>>;
  remove(path: string): Promise<void>;
  /** Removes everything directly inside a folder. */
  empty(folder: string): Promise<void>;
}

export class SupabaseFiles implements Files {
  readonly #storage: string;
  readonly #bucket: string;
  readonly #headers: Record<string, string>;
  readonly #fetch: typeof fetch;

  constructor(url: string, secretKey: string, fetchImpl: typeof fetch = fetch) {
    this.#storage = `${url}/storage/v1/object`;
    this.#bucket = `${this.#storage}/family`;
    this.#headers = { apikey: secretKey };
    this.#fetch = fetchImpl;
  }

  async save(path: string, bytes: Uint8Array, type: string): Promise<void> {
    const res = await this.#fetch(`${this.#bucket}/${path}`, {
      method: "POST",
      headers: { ...this.#headers, "content-type": type, "x-upsert": "true" },
      body: Buffer.from(bytes),
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) throw new Error(`Saving a file failed with ${res.status}`);
  }

  async read(path: string): Promise<Uint8Array<ArrayBuffer>> {
    const res = await this.#fetch(`${this.#bucket}/${path}`, { headers: this.#headers, signal: AbortSignal.timeout(30_000) });
    if (!res.ok) throw new Error(`Reading a file failed with ${res.status}`);
    return new Uint8Array(await res.arrayBuffer());
  }

  async #json<T>(method: string, url: string, body: object): Promise<T> {
    const res = await this.#fetch(url, {
      method, headers: { ...this.#headers, "content-type": "application/json" }, body: JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) throw new Error(`Removing files failed with ${res.status}`);
    return (await res.json()) as T;
  }

  async remove(path: string): Promise<void> {
    await this.#json("DELETE", this.#bucket, { prefixes: [path] });
  }

  async empty(folder: string): Promise<void> {
    // Listed in pages, and always from the start, because each page is gone once it has been read.
    for (let page = 0; page < 1_000; page++) {
      const files = await this.#json<Array<{ name: string }>>("POST", `${this.#storage}/list/family`, { prefix: folder, limit: 1000, offset: 0 });
      if (files.length === 0) return;
      await this.#json("DELETE", this.#bucket, { prefixes: files.map((f) => `${folder}/${f.name}`) });
    }
    throw new Error("Removing files did not finish");
  }
}
