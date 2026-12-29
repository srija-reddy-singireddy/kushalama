// Stand-ins for Supabase, for tests and `npm run dev`. The database is a real Postgres that runs
// inside Node, so row-level security is really enforced. None of this is used by `npm start`.
import { randomInt, randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { type Auth, judgeEmail, type Session } from "../src/auth.ts";
import { Db, migrate, type Query } from "../src/db.ts";
import type { Files } from "../src/files.ts";

// The parts of a Supabase database that the migrations rely on, including its open default grants.
const SUPABASE = `
  create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
  create schema auth; create schema storage;
  grant usage on schema auth, storage, public to anon, authenticated, service_role;
  alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
  alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
  create table auth.users (id uuid primary key default gen_random_uuid(), email text unique);
  create function auth.uid() returns uuid language sql stable as
    $$ select (nullif(current_setting('request.jwt.claims', true), '')::json ->> 'sub')::uuid $$;
  create table storage.buckets (id text primary key, name text, public boolean, file_size_limit bigint);`;

export async function localDatabase(folder?: string): Promise<{ db: Db; pg: PGlite }> {
  const pg = await PGlite.create(folder ? { dataDir: folder } : {});
  const found = await pg.query("select 1 from pg_roles where rolname = 'authenticated'");
  if (found.rows.length === 0) await pg.exec(SUPABASE);
  const db = new Db((work) => pg.transaction((tx) => {
    const query: Query = async <T>(sql: string, values?: unknown[]) =>
      (values ? (await tx.query<T>(sql, values)).rows : ((await tx.exec(sql)).at(-1)?.rows ?? [])) as T[];
    return work(query);
  }) as Promise<never>);
  await migrate(db);
  return { db, pg };
}

export class LocalFiles implements Files {
  readonly #folder: string;
  constructor(folder: string) {
    this.#folder = folder;
    mkdirSync(folder, { recursive: true });
  }
  #path = (path: string) => join(this.#folder, path.replaceAll("/", "_"));
  save = (path: string, bytes: Uint8Array) => writeFile(this.#path(path), bytes);
  read = async (path: string) => new Uint8Array(await readFile(this.#path(path)));
  remove = (path: string) => rm(this.#path(path), { force: true });
  empty = async (folder: string) => {
    const start = `${folder.replaceAll("/", "_")}_`;
    for (const name of await readdir(this.#folder)) if (name.startsWith(start)) await rm(join(this.#folder, name));
  };
}

/** Codes are handed to `deliver` instead of being emailed. */
export class LocalAuth implements Auth {
  readonly #db: Db;
  readonly #deliver: (email: string, code: string) => void;
  readonly #codes = new Map<string, string>();
  readonly #access = new Map<string, string>();
  readonly #refresh = new Map<string, string>();

  constructor(db: Db, deliver: (email: string, code: string) => void) {
    this.#db = db;
    this.#deliver = deliver;
  }
  #session(id: string): Session {
    const session = { access: randomUUID(), refresh: randomUUID(), lasts: 3600 };
    this.#access.set(session.access, id);
    this.#refresh.set(session.refresh, id);
    return session;
  }
  async sendCode(email: string) {
    const code = String(randomInt(100_000, 1_000_000));
    this.#codes.set(email, code);
    this.#deliver(email, code);
  }
  async checkCode(email: string, code: string) {
    if (this.#codes.get(email) !== code) return null;
    this.#codes.delete(email);
    return this.#session(await this.#account(email));
  }
  async #account(email: string): Promise<string> {
    const [user] = await this.#db.system((query) => query<{ id: string }>(
      "insert into auth.users (email) values ($1) on conflict (email) do update set email = excluded.email returning id", [email]));
    return user!.id;
  }
  async judge(number: number) {
    const userId = await this.#account(judgeEmail(number));
    return { session: this.#session(userId), userId };
  }
  async refresh(token: string) {
    const id = this.#refresh.get(token);
    this.#refresh.delete(token);
    return id ? this.#session(id) : null;
  }
  async user(access: string) {
    const id = this.#access.get(access);
    if (!id) return null;
    const [user] = await this.#db.system((query) => query<{ email: string }>("select email from auth.users where id = $1", [id]));
    return { id, email: user!.email };
  }
  signOut = async (access: string) => void this.#access.delete(access);
  ways = async () => ({ google: false, email: true });
  googleUrl = () => "";
  finishGoogle = async () => null;
}
