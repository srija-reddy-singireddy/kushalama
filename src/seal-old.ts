import type { Db } from "./db.ts";
import type { Files } from "./files.ts";
import { logError } from "./log.ts";
import type { Vault } from "./vault.ts";

const ID = "00000000-0000-0000-0000-000000000000";
/** Every column that holds someone's words, name or number. */
const TEXTS: Array<[table: string, columns: string[], id?: string, family?: string]> = [
  ["families", ["name"], "id", "id"], ["members", ["name"]], ["listeners", ["name", "phone"]], ["messages", ["sender", "text", "shown", "summary"]],
  ["news", ["summary"]], ["recordings", ["script"]], ["replies", ["text", "english"]], ["telegram_groups", ["title"]],
];

/** Stops the server if this isn't the key the data was locked with, before anything is locked with another one. */
export async function checkKey(db: Db, vault: Vault): Promise<void> {
  await db.system(async (query) => {
    await query("insert into app.key_check (sealed) values ($1) on conflict do nothing", [vault.seal(ID, "ok")]);
    const [check] = await query<{ sealed: string }>("select sealed from app.key_check");
    try { vault.open(check!.sealed); } catch { throw new Error("DATA_KEY isn't the key this data was locked with. Put the old one back."); }
  });
}

/** Locks everything saved before there was a key. It can be stopped and run again. Returns how many rows it locked. */
export async function sealOldRows(db: Db, vault: Vault): Promise<number> {
  let count = 0;
  for (const [table, columns, id = "id", family = "family_id"] of TEXTS) {
    const open = columns.map((c) => `(${c} <> '' and ${c} not like 'enc1.%')`).join(" or ");
    for (let more = true; more;) {
      more = await db.system(async (query) => {
        const rows = await query<Record<string, string | null>>(`select ${id} as _id, ${family} as _family, ${columns.join(", ")} from public.${table} where ${open} limit 200 for update skip locked`);
        for (const row of rows) {
          const sealed = columns.map((c) => (row[c] && !row[c].startsWith("enc1.") ? vault.seal(row._family!, row[c]) : row[c]));
          await query(`update public.${table} set ${columns.map((c, i) => `${c} = $${i + 2}`).join(", ")} where ${id} = $1`, [row._id, ...sealed]);
        }
        count += rows.length;
        return rows.length > 0;
      });
    }
  }
  await db.system(async (query) => {
    for (const { id, family, phone } of await query<{ id: string; family: string; phone: string | null }>("select sender_id as id, family_id as family, phone from public.whatsapp_links where person is null")) {
      await query("update public.whatsapp_links set sender_id = $2, person = $3, phone = $4 where sender_id = $1", [id, vault.lookup(id), vault.seal(family, id), phone && vault.seal(family, phone)]);
      count++;
    }
    for (const { id, was } of await query<{ id: string; was: string }>("select id, external_id as was from public.messages where source = 'export' and external_id ~ '^[0-9a-f]{64}$'")) {
      await query("update public.messages set external_id = $2 where id = $1", [id, vault.lookup(was)]);
    }
    for (const { id, family, names } of await query<{ id: string; family: string; names: string[] }>(
      "select id, family_id as family, for_names as names from public.replies where exists (select 1 from unnest(for_names) n where n not like 'enc1.%')")) {
      await query("update public.replies set for_names = $2 where id = $1", [id, names.map((n) => (n.startsWith("enc1.") ? n : vault.seal(family, n)))]);
      count++;
    }
  });
  return count;
}

/** The same for photos and audio. Each start looks again, until one finds nothing left to lock. */
export async function sealOldFiles(db: Db, files: Files, vault: Vault): Promise<number> {
  const [check] = await db.system((query) => query<{ done: boolean }>("select files_done as done from app.key_check"));
  if (check?.done) return 0;
  const all = `select family_id || '/photo/' || id as path, photo_type as type from public.messages where photo_type is not null
     union all select family_id || '/bulletin/' || id, 'audio/mpeg' from public.recordings
     union all select family_id || '/reply/' || id, 'audio/mpeg' from public.replies`;
  const paths = await db.system((query) => query<{ path: string; type: string }>(all));
  let [count, failed] = [0, 0];
  for (const { path, type } of paths) {
    try {
      const bytes = await files.read(path);
      if (vault.isSealedFile(bytes)) continue;
      await files.save(path, vault.sealFile(path.split("/")[0]!, bytes), type);
      // If it was deleted meanwhile, it must stay deleted.
      if ((await db.system((query) => query(`select 1 from (${all}) f where path = $1`, [path]))).length === 0) await files.remove(path);
      count++;
    } catch (error) { failed++; logError(error); }
  }
  if (count + failed === 0) await db.system((query) => query("update app.key_check set files_done = true"));
  return count;
}
