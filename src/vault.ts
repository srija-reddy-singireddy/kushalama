import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes } from "node:crypto";
import type { Files } from "./files.ts";

const SEALED = /enc1\.([\w-]{22})\.([\w-]{38,})/g;
/** At the start of a locked file. */
const MARK = Buffer.from("KUSH-ENC1");
const IV = 12, TAG = 16;

/**
 * Locks what families store, with AES-256-GCM, so the database and its backups never hold it in the clear.
 * Each family has its own key, made from one secret and the family's id. To keep keys somewhere else later,
 * such as a key vault, `#key` is the only part to change. "enc1" in front lets old and new keys live side by side.
 */
export class Vault {
  readonly #secret: string;
  readonly #keys = new Map<string, Buffer>();

  constructor(secret: string) {
    if (secret.trim().length < 32) throw new Error("DATA_KEY must be at least 32 characters long");
    this.#secret = secret.trim();
  }

  #key(owner: string): Buffer {
    let key = this.#keys.get(owner);
    if (!key) {
      if (this.#keys.size > 1_000) this.#keys.clear();
      key = Buffer.from(hkdfSync("sha256", this.#secret, "kushalama", owner, 32));
      this.#keys.set(owner, key);
    }
    return key;
  }

  #lock(owner: string, plain: Uint8Array): Buffer {
    const iv = randomBytes(IV);
    const cipher = createCipheriv("aes-256-gcm", this.#key(owner), iv).setAAD(Buffer.from(owner));
    const locked = Buffer.concat([cipher.update(plain), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), locked]);
  }

  /** Throws if the key is wrong, or if anything was changed. */
  #unlock(owner: string, sealed: Uint8Array): Buffer {
    const bytes = Buffer.from(sealed);
    const decipher = createDecipheriv("aes-256-gcm", this.#key(owner), bytes.subarray(0, IV), { authTagLength: TAG })
      .setAAD(Buffer.from(owner)).setAuthTag(bytes.subarray(IV, IV + TAG));
    return Buffer.concat([decipher.update(bytes.subarray(IV + TAG)), decipher.final()]);
  }

  /** Nothing stays nothing, so an empty message still looks empty. */
  seal(familyId: string, text: string): string {
    if (!text) return text;
    const id = familyId.toLowerCase();
    return `enc1.${Buffer.from(id.replaceAll("-", ""), "hex").toString("base64url")}.${this.#lock(id, Buffer.from(text)).toString("base64url")}`;
  }

  /** Opens every locked piece in a text. Words around them, and texts from before there was a key, stay as they are. */
  open(text: string): string {
    return text.replace(SEALED, (_, owner: string, sealed: string) => {
      const id = Buffer.from(owner, "base64url").toString("hex").replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5");
      return this.#unlock(id, Buffer.from(sealed, "base64url")).toString();
    });
  }

  /** Opens everything in what the database answered. */
  openAll<T>(value: T): T {
    if (typeof value === "string") return (value.includes("enc1.") ? this.open(value) : value) as T;
    if (Array.isArray(value)) return value.map((v) => this.openAll(v)) as T;
    if (value && typeof value === "object" && [Object.prototype, null].includes(Object.getPrototypeOf(value))) {
      return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, this.openAll(v)])) as T;
    }
    return value;
  }

  /** Always the same for the same text, so something can be found again without keeping it. It can't be turned back. */
  lookup = (text: string) => createHmac("sha256", this.#key("lookup")).update(text).digest("base64url");

  sealFile = (owner: string, bytes: Uint8Array) => Buffer.concat([MARK, this.#lock(owner, bytes)]);
  isSealedFile = (bytes: Uint8Array) => MARK.equals(bytes.subarray(0, MARK.length));
  openFile(owner: string, bytes: Uint8Array<ArrayBuffer>): Uint8Array<ArrayBuffer> {
    return this.isSealedFile(bytes) ? new Uint8Array(this.#unlock(owner, bytes.subarray(MARK.length))) : bytes;
  }
}

/** Locks each file before it leaves the server. The first part of a path is the family it belongs to. */
export class SealedFiles implements Files {
  readonly #files: Files;
  readonly #vault: Vault;

  constructor(files: Files, vault: Vault) {
    this.#files = files;
    this.#vault = vault;
  }
  #owner = (path: string) => path.split("/")[0]!;
  save = (path: string, bytes: Uint8Array, type: string) => this.#files.save(path, this.#vault.sealFile(this.#owner(path), bytes), type);
  read = async (path: string) => this.#vault.openFile(this.#owner(path), await this.#files.read(path));
  remove = (path: string) => this.#files.remove(path);
  empty = (folder: string) => this.#files.empty(folder);
}
