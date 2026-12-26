import { readdirSync, readFileSync } from "node:fs";
import pg from "pg";

export type Query = <T = Record<string, unknown>>(sql: string, values?: unknown[]) => Promise<T[]>;
/** Runs its work inside one transaction. */
export type Transaction = <T>(work: (query: Query) => Promise<T>) => Promise<T>;

export class Db {
  /** Full access, past row-level security. Only for work people can't do themselves. */
  readonly system: Transaction;

  constructor(transaction: Transaction) {
    this.system = transaction;
  }

  /** Acts as one signed-in person, so the database itself refuses other families' rows. */
  as<T>(userId: string, work: (query: Query) => Promise<T>): Promise<T> {
    return this.system(async (query) => {
      // Both last only until the end of this transaction.
      await query("select set_config('request.jwt.claims', $1, true), set_config('role', 'authenticated', true)", [
        JSON.stringify({ sub: userId, role: "authenticated" }),
      ]);
      return work(query);
    });
  }
}

/** `ca` is the certificate that proves we reached the real database. Only a database on this computer can go without. */
export function connect(url: string, ca?: string): { db: Db; close: () => Promise<void> } {
  const local = /@(localhost|127\.0\.0\.1)[:/]/.test(url);
  if (!local && !ca) throw new Error("The database certificate is missing. See DATABASE_CA in .env.example");
  const pool = new pg.Pool({
    connectionString: url, max: 5, connectionTimeoutMillis: 10_000,
    ...(local ? {} : { ssl: { ca } }),
  });
  // A dropped idle connection is replaced on the next query. Without this it would stop the server.
  pool.on("error", () => console.error("A database connection dropped."));
  const db = new Db(async (work) => {
    const client = await pool.connect();
    let broken = false;
    try {
      await client.query("begin");
      const result = await work(async (sql, values) => (await client.query(sql, values)).rows);
      await client.query("commit");
      return result;
    } catch (error) {
      await client.query("rollback").catch(() => { broken = true; });
      throw error;
    } finally {
      client.release(broken);
    }
  });
  return { db, close: () => pool.end() };
}

const MIGRATIONS = new URL("../supabase/migrations/", import.meta.url);

/** Runs each new file in supabase/migrations once, in order. Returns the names it ran. */
export async function migrate(db: Db): Promise<string[]> {
  const files = readdirSync(MIGRATIONS).filter((f) => f.endsWith(".sql")).sort();
  return db.system(async (query) => {
    await query("select pg_advisory_xact_lock(724000)");
    await query("create schema if not exists app");
    await query("create table if not exists app.migrations (name text primary key, at timestamptz not null default now())");
    const done = new Set((await query<{ name: string }>("select name from app.migrations")).map((r) => r.name));
    const fresh = files.filter((f) => !done.has(f));
    for (const name of fresh) {
      await query(readFileSync(new URL(name, MIGRATIONS), "utf8"));
      await query("insert into app.migrations (name) values ($1)", [name]);
    }
    return fresh;
  });
}
