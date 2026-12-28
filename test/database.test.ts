import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
import { connect, type Db, migrate } from "../src/db.ts";
import { logError } from "../src/log.ts";
import { Store } from "../src/store.ts";
import { Vault } from "../src/vault.ts";
import { localDatabase } from "./local.ts";

const VAULT = new Vault("a made-up key that is only for tests");

const noFiles = { save: async () => {}, read: async () => new Uint8Array(), remove: async () => {}, empty: async () => {} };
const TABLES = ["families", "members", "listeners", "consents", "messages", "news", "bulletins", "recordings", "calls", "replies", "telegram_groups", "instagram_links", "telegram_links", "credit_entries", "payments"];

let phones = 0;

/** A family with one row in every table. */
async function fill(db: Db, name: string) {
  const store = new Store(db, noFiles, VAULT);
  const user = randomUUID();
  await db.system((query) => query("insert into auth.users (id) values ($1)", [user]));
  await store.welcome(user);
  const family = await store.createFamily(user, name, name);
  const member = (await store.families(user))[0]!.me.id;
  const message = { id: randomUUID(), memberId: member, from: name, text: `${name} news`, shown: name, voice: false };
  await store.addMessage(user, family, message);
  const phone = `+9199${String(phones++).padStart(8, "0")}`;
  const listener = await db.as(user, async (query) => {
    const [row] = await query<{ id: string }>(
      "insert into public.listeners (family_id, name, phone) values ($1, 'Listener', $2) returning id", [family, phone]);
    await query("insert into public.consents (family_id, listener_id, kind, agreed, recorded_by) values ($1, $2, 'calls', true, $3)",
      [family, row!.id, user]);
    return row!.id;
  });
  const bulletin = await store.saveBulletin(user, family, await store.waiting(user, family),
    { read: [{ messageIds: [message.id], summary: "News" }], later: [], held: [] },
    [{ language: "te-IN", script: "script", audio: new Uint8Array([1]) }]);
  const started = await store.startCall(user, family, bulletin, listener, { perDay: 100, sitePerDay: 1000, onlyTo: [phone], anytime: [phone] }, new Date());
  assert.ok(typeof started === "object");
  await store.saveReply((await store.call(started.id))!, new Uint8Array([1]), { text: "reply", english: "reply", language: "te-IN", forNames: [name] });
  await store.linkGroup(await store.newLinkCode(family, member, "telegram"), phones, name);
  await store.linkInstagram(await store.newLinkCode(family, member, "instagram"), String(phones));
  await store.linkTelegram(await store.newLinkCode(family, member, "telegram-chat"), phones, new Date());
  await store.spend(user, 5, { person: 100, site: 1000 });
  await store.addPayment(user, family, randomUUID(), "credits", 10_000, { id: `plink_${phones}`, url: "https://rzp.io/x" });
  return { user, family, member, listener, message: message.id, bulletin };
}

const denied = (work: Promise<unknown>, what: string) =>
  assert.rejects(work, /permission denied|row-level security|violates/, what);

async function checkWalls(db: Db) {
  const a = await fill(db, "Asha");
  const b = await fill(db, "Bala");
  const asB = <T = Record<string, unknown>>(sql: string, values?: unknown[]) => db.as(b.user, (query) => query<T>(sql, values));

  for (const table of TABLES) {
    const column = table === "families" ? "id" : "family_id";
    const rows = await asB<{ family: string }>(`select distinct ${column} as family from public.${table}`);
    assert.deepEqual(rows.map((r) => r.family), [b.family], `${table} shows only their own family`);
  }
  assert.equal((await asB("select * from public.users")).length, 1);
  assert.equal((await asB("select * from public.spending")).length, 1);

  // Changing or deleting another family's rows finds nothing to change.
  for (const table of ["families", "members", "listeners", "messages"]) {
    assert.equal((await asB(`delete from public.${table} where ${table === "families" ? "id" : "family_id"} = $1 returning 1`, [a.family])).length, 0, table);
  }
  assert.equal((await asB("update public.listeners set phone = '+10000000000' where id = $1 returning 1", [a.listener])).length, 0);
  assert.equal((await asB("update public.families set name = 'x' where id = $1 returning 1", [a.family])).length, 0);

  const message = "insert into public.messages (family_id, member_id, sender, text) values ($1, $2, 'x', 'x')";
  await denied(asB(message, [a.family, a.member]), "write as someone else");
  await denied(asB(message, [a.family, b.member]), "write into another family");
  await denied(asB("insert into public.listeners (family_id, name, phone) values ($1, 'x', '+919900000001')", [a.family]), "add a listener elsewhere");
  await denied(asB("insert into public.consents (family_id, listener_id, kind, agreed, recorded_by) values ($1, $2, 'calls', true, $3)",
    [b.family, a.listener, b.user]), "agree for another family's listener");
  await denied(asB("insert into public.members (family_id, user_id, name) values ($1, $2, 'x')", [a.family, b.user]), "let themselves in");
  await denied(asB("update public.members set role = 'owner'"), "make themselves owner");
  await denied(asB("update public.families set join_code = 'EASY'"), "choose a join code");
  await denied(asB("insert into public.bulletins (family_id) values ($1)", [b.family]), "write a bulletin");
  await denied(asB("update public.recordings set script = 'x'"), "change what is read out");
  await denied(asB("update public.consents set agreed = true"), "rewrite an answer");
  await denied(asB("select * from public.link_codes"), "see connecting codes");
  await denied(asB("delete from public.spending"), "clear their spending");
  await denied(asB("insert into public.credit_entries (family_id, kind, paise, ref) values ($1, 'topup', 100000, 'x')", [b.family]), "give themselves credits");
  await denied(asB("delete from public.credit_entries"), "clear what they used");
  await denied(asB("update public.payments set status = 'paid'"), "say they paid");
  await denied(asB("update public.families set paid_until = now() + interval '1 year'"), "keep the account open");
  await denied(asB("update public.users set free_start_at = null"), "start free again");
  const [aNews] = await db.system((query) => query<{ id: string }>("select id from public.news where family_id = $1", [a.family]));
  await db.system((query) => query("update public.news set status = 'held' where id = $1", [aNews!.id]));
  assert.equal(await new Store(db, noFiles, VAULT).decide(b.user, aNews!.id, true), false, "decide another family's news");
  assert.equal(await new Store(db, noFiles, VAULT).newJoinCode(b.user, a.family), null, "change another family's code");
  await denied(asB("update public.news set status = 'approved'"), "skip the deciding");
  await denied(asB("select app.spend($1, 1, 1, 1)", [a.user]), "spend for someone else");

  // Someone who isn't signed in gets nothing at all.
  await denied(db.system(async (query) => {
    await query("select set_config('role', 'anon', true)");
    return query("select * from public.families");
  }), "read without signing in");

  // Asha is untouched, and deleting a family takes everything with it.
  assert.equal((await new Store(db, noFiles, VAULT).chat(a.user, a.family)).messages.length, 1);
  assert.equal((await db.as(a.user, (query) => query("delete from public.families where id = $1 returning 1", [a.family]))).length, 1);
  for (const table of TABLES.slice(1)) {
    const rows = await db.system((query) => query(`select 1 from public.${table} where family_id = $1`, [a.family]));
    assert.equal(rows.length, 0, `${table} was cleared`);
  }
}

test("the database keeps families apart by itself", async () => {
  await checkWalls((await localDatabase()).db);
});

test("the same is true through the connection the real server uses", async () => {
  const { pg } = await localDatabase();
  const server = new PGLiteSocketServer({ db: pg, port: 55_433, host: "127.0.0.1", maxConnections: 20 });
  await server.start();
  const { db, close } = connect("postgres://postgres:postgres@127.0.0.1:55433/postgres");
  try {
    assert.deepEqual(await migrate(db), [], "nothing is run twice");
    await checkWalls(db);
  } finally {
    await close();
    await server.stop();
  }
});

test("every table has row-level security, and no function is open to everyone", async () => {
  const { db } = await localDatabase();
  const open = await db.system((query) => query("select relname from pg_class where relnamespace = 'public'::regnamespace and relkind = 'r' and not relrowsecurity"));
  assert.deepEqual(open, []);
  const loose = await db.system((query) => query("select proname from pg_proc where pronamespace = 'app'::regnamespace and has_function_privilege('anon', oid, 'execute')"));
  assert.deepEqual(loose, []);
});

test("nobody signed in can see or change the site's call count", async () => {
  const { db } = await localDatabase();
  const { user } = await fill(db, "Asha");
  await denied(db.as(user, (query) => query("select * from public.call_counts")), "see the count");
  await denied(db.as(user, (query) => query("delete from public.call_counts")), "clear the count");
});

test("two people spending at once can't slip past the limit", async () => {
  const { db } = await localDatabase();
  const store = new Store(db, noFiles, VAULT);
  const { user } = await fill(db, "Asha"); // 5 paise used
  const limits = { person: 25, site: 1000 };
  const answers = await Promise.all(Array.from({ length: 6 }, () => store.spend(user, 10, limits)));
  assert.equal(answers.filter(Boolean).length, 2);
  assert.equal(await store.spend(user, 1, { person: 1000, site: 25 }), false, "the whole site has a limit too");
});

test("logs never quote messages, numbers or keys", (t) => {
  const lines: string[] = [];
  t.mock.method(console, "error", (line: string) => lines.push(line));
  logError(Object.assign(new Error("Key (phone)=(+919900000000) secret-key\nNanna is ill"), { code: "23505", detail: "+919900000000" }));
  assert.match(lines[0]!, /23505/);
  assert.doesNotMatch(lines.join(), /9900|secret|Nanna/);
});

test("a remote database without its certificate is refused", () => {
  assert.throws(() => connect("postgres://u:p@db.example.com:5432/postgres"), /certificate/);
});

test("the last answer about calls always wins, however quickly it follows the one before", async () => {
  const { db } = await localDatabase();
  const store = new Store(db, noFiles, VAULT);
  const { user, family, listener } = await fill(db, "Asha");
  const details = { name: "Listener", phone: "+919900000000", language: "te-IN", callTime: "18:00", autoCall: false, callDays: [1, 7], checkIn: false };
  const agreed = async () => (await store.people(user, family)).listeners[0]!.agreed;
  for (let i = 0; i < 60; i++) {
    await store.saveListener(user, family, { ...details, agreed: true }, listener);
    await store.saveListener(user, family, { ...details, agreed: false }, listener);
    assert.equal(await agreed(), false, `round ${i}`);
  }
});
