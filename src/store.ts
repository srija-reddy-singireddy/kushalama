import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Message, NewsItem } from "./types.ts";

export interface StoredMessage extends Message {
  at: string;
  bulletinId?: string;
  /** What the family sees in the chat, without the photo description written for the filter. */
  shown?: string;
  voice?: boolean;
  /** The photo's type, if there is one. */
  photo?: string;
}

export interface Bulletin {
  id: string;
  at: string;
  news: NewsItem[];
  held: NewsItem[];
  /** Empty when there was nothing to read out. */
  script: string;
  calledAt?: string;
  reply?: { at: string; text: string; english?: string };
}

interface Data {
  messages: StoredMessage[];
  bulletins: Bulletin[];
}

/** One family's data in a JSON file, with audio beside it. */
export class Store {
  readonly #dir: string;
  readonly data: Data;

  constructor(dir: string) {
    this.#dir = dir;
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    this.data = this.#load();
  }

  #load(): Data {
    try {
      return JSON.parse(readFileSync(join(this.#dir, "data.json"), "utf8")) as Data;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      return { messages: [], bulletins: [] };
    }
  }

  save(): void {
    const path = join(this.#dir, "data.json");
    writeFileSync(`${path}.tmp`, JSON.stringify(this.data, null, 2), { mode: 0o600 });
    renameSync(`${path}.tmp`, path);
  }

  bulletin(id: string): Bulletin | undefined {
    return this.data.bulletins.find((b) => b.id === id);
  }

  /** `id` must come from a bulletin in this store, never straight from a request. */
  saveAudio(kind: "bulletin" | "reply", id: string, audio: Uint8Array): void {
    writeFileSync(join(this.#dir, `${kind}-${id}.mp3`), audio, { mode: 0o600 });
  }

  /** `id` must come from a message in this store. */
  savePhoto(id: string, photo: Uint8Array): void {
    writeFileSync(join(this.#dir, `photo-${id}`), photo, { mode: 0o600 });
  }

  readPhoto(id: string): Promise<Buffer> {
    return readFile(join(this.#dir, `photo-${id}`));
  }

  readAudio(kind: "bulletin" | "reply", id: string): Promise<Buffer> {
    return readFile(join(this.#dir, `${kind}-${id}.mp3`));
  }
}
