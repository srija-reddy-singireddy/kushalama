import { createHash, randomBytes, randomUUID } from "node:crypto";
import { chargeable, PRICES, type Unpaid, unpaid, type Wallet } from "./billing.ts";
import { type CallRules, indiaClock, isQuiet } from "./calling.ts";
import { Db, type Query } from "./db.ts";
import type { Files } from "./files.ts";
import { DEFAULT_LANGUAGE } from "./languages.ts";
import type { Incoming } from "./incoming.ts";
import type { Message, NewsItem } from "./types.ts";
import { SealedFiles, type Vault } from "./vault.ts";
import type { WhatsAppPerson } from "./whatsapp.ts";

/** A linked member writing to us in a private chat. */
export interface Sender {
  familyId: string;
  memberId: string;
  userId: string;
  name: string;
  /** Who their family's calls go to, like "Ammamma and Thatha". */
  listeners: string;
  /** What the first listener speaks, for reading cards and certificates. */
  language: string;
}
export type WhatsAppSender = Sender & WhatsAppPerson;

/** One of the families that someone's private chat can send news to. */
export interface ChatFamily { memberId: string; name: string; listeners: string; current: boolean }

export interface Family {
  id: string;
  name: string;
  joinCode: string;
  /** The signed-in person, as this family knows them. */
  me: { id: string; name: string; role: "owner" | "member" };
}

export interface NewMessage {
  id: string;
  memberId: string;
  from: string;
  text: string;
  shown: string;
  photo?: { bytes: Uint8Array; type: string };
  voice: boolean;
}

export interface StoredMessage extends Message {
  at: string;
  shown: string;
  voice: boolean;
  /** The photo's type, if there is one. */
  photo: string | null;
  mine: boolean;
  bulletinId: string | null;
  /** Where it came from. */
  source: Source | "web";
  /** Waiting for a bulletin, skipped because it wasn't news, or what became of the news it was used for. */
  status: "new" | "skipped" | FoundNews["status"];
}

/** Part of a long list, newest first. */
export interface Page<T> { items: T[]; more: boolean }

export interface Reply {
  id: string;
  at: string;
  text: string;
  english: string;
  language: string;
  /** The listener who spoke. */
  from: string;
  forNames: string[];
}

export interface FoundNews {
  id: string;
  summary: string;
  /** Read out, waiting for someone to decide, approved for the next bulletin, or kept private. */
  status: "read" | "held" | "approved" | "private";
  canDecide: boolean;
  /** How many messages it was put together from. */
  messages: number;
}

export interface Bulletin {
  id: string;
  at: string;
  news: FoundNews[];
  /** One for each language. Empty when there was nothing to read out. */
  recordings: Array<{ id: string; language: string; script: string; listenerId: string | null; listener: string | null }>;
  /** Languages someone here speaks that it was never recorded in, because they were added or changed later. */
  missing: string[];
  /** `byHand` is null for calls from before it was kept. */
  calls: Array<{ listenerId: string | null; name: string; at: string; status: "placed" | "answered" | "missed"; byHand: boolean | null }>;
  replies: Reply[];
}

/** Who uploads the WhatsApp chat, and when they should next. */
export interface Reporter {
  id: string;
  name: string;
  me: boolean;
  /** Days between reminders. Null is never. */
  days: number | null;
  exportedAt: string | null;
  /** How many messages the uploads have added. */
  messages: number;
  due: boolean;
}

export interface Member {
  id: string;
  name: string;
  role: "owner" | "member";
  me: boolean;
}

export interface Listener {
  id: string;
  name: string;
  phone: string;
  language: string;
  /** Like "18:30", in Indian time. */
  callTime: string;
  /** Call at that time by itself when there is a new bulletin. */
  autoCall: boolean;
  /** The days for that, Monday being 1. */
  callDays: number[];
  /** On those days, ring with a question when there is no new bulletin. */
  checkIn: boolean;
  agreed: boolean;
}

export interface WaitingMessage extends Message {
  /** Set if it has already been described and checked, like a reel. */
  summary: string | null;
  listenerId: string | null;
}

/** A Telegram group, as the dashboard shows it. */
export interface LinkedGroup {
  id: string;
  title: string;
  by: string | null;
  messages: number;
  lastAt: string | null;
  canRemove: boolean;
}

/** Someone who shares reels from Instagram. */
export interface InstagramSender {
  familyId: string;
  memberId: string;
  userId: string;
  name: string;
}

/** A Telegram group, as the bot needs it. */
export interface Group {
  id: string;
  familyId: string;
  memberId: string | null;
  /** Whose spending limit it counts towards: whoever connected it, or the owner if they have left. */
  payer: string;
  language: string;
}

/** Why a call can't be placed. */
export type CallRefusal = "not agreed" | "abroad" | "testing" | "quiet" | "no recording" | "too soon" | "too many" | "site full" | Unpaid;

/** Someone who has agreed to be called. */
export type Callable = Pick<Listener, "id" | "name" | "language" | "phone" | "callTime" | "autoCall" | "callDays">;

export interface ListenerDetails extends Omit<Listener, "id"> {}

/** One line of a family's history. Money paid in is above zero, and what was used is below. */
export interface HistoryLine {
  id: string;
  at: string;
  kind: "free" | "topup" | "bulletin" | "call" | "checkin" | "reply" | "account";
  paise: number;
  amount: number | null;
  name: string | null;
}

export interface Payment {
  id: string;
  familyId: string;
  linkId: string;
  paise: number;
}

/** A call that only asks how they are, with whatever they said. */
export interface CheckIn {
  id: string;
  listenerId: string | null;
  name: string;
  at: string;
  status: "placed" | "answered" | "missed";
  replies: Reply[];
}

export interface Call {
  id: string;
  familyId: string;
  /** Both are null for a check-in call. */
  bulletinId: string | null;
  recordingId: string | null;
  /** The language the listener was called in. */
  language: string;
  /** Who made the bulletin or placed the call, and so whose limit the reply counts towards. Null once they have left. */
  placedBy: string | null;
  replied: boolean;
}

const MIN_GAP = "2 minutes";
/** How long after their usual time someone can still be called, if the server was busy or restarting. */
const LATE = "30 minutes";
/** How long before a call its bulletin is made, so there is time to listen to it first. */
const AHEAD = "30 minutes";
/** If making one fails, how long until it is tried again. Every try costs something. */
const RETRY = "15 minutes";
const MAX_WAITING = 200;

/**
 * Everything saved for families. Methods that take a `userId` act as that person, so the database
 * refuses anything outside their own families. The rest are for work the server does by itself.
 * Names, numbers and words are locked before they are saved, and everything read is opened here.
 */
export class Store {
  readonly #db: Db;
  readonly #files: Files;
  /** While this is off, nothing is charged for and nothing stops for lack of credits. */
  readonly charging: boolean;
  readonly #vault: Vault;

  constructor(db: Db, files: Files, vault: Vault, charging = false) {
    this.#db = new Db((work) => db.system((query) => work(async (sql, values) => vault.openAll(await query(sql, values)))));
    this.#files = new SealedFiles(files, vault);
    this.#vault = vault;
    this.charging = charging;
  }

  async welcome(userId: string): Promise<void> {
    await this.#db.system((query) => query("insert into public.users (id) values ($1) on conflict do nothing", [userId]));
  }

  /** The hackathon judges so far. */
  async judges(): Promise<number[]> {
    return (await this.#db.system((query) => query<{ number: number }>("select number from public.judges order by number"))).map((j) => j.number);
  }

  async addJudge(number: number, userId: string): Promise<void> {
    await this.#db.system((query) => query("insert into public.judges (number, user_id) values ($1, $2)", [number, userId]));
  }

  /** Null for everyone who isn't a judge. */
  async judgeNumber(userId: string): Promise<number | null> {
    const [judge] = await this.#db.system((query) => query<{ number: number }>("select number from public.judges where user_id = $1", [userId]));
    return judge?.number ?? null;
  }

  /** Whether a judge made this family, so its calls go to the developer. */
  async isJudgeFamily(familyId: string): Promise<boolean> {
    return (await this.#db.system((query) => query("select 1 from app.judge_families where family_id = $1", [familyId]))).length > 0;
  }

  families(userId: string): Promise<Family[]> {
    return this.#db.as(userId, (query) => query<Family>(
      `select f.id, f.name, f.join_code as "joinCode", json_build_object('id', m.id, 'name', m.name, 'role', m.role) as me
       from public.families f join public.members m on m.family_id = f.id and m.user_id = $1
       order by m.created_at`, [userId]));
  }

  async createFamily(userId: string, name: string, memberName: string): Promise<string> {
    const id = randomUUID();
    await this.#db.as(userId, (query) => query("select app.create_family($1, $2, $3)", [id, this.#vault.seal(id, name), this.#vault.seal(id, memberName)]));
    return id;
  }

  /** Null if no family has that code. */
  async joinFamily(userId: string, code: string, memberName: string): Promise<string | null> {
    const [family] = await this.#db.system((query) => query<{ id: string }>("select id from public.families where join_code = upper(trim($1))", [code]));
    if (!family) return null;
    const [row] = await this.#db.as(userId, (query) =>
      query<{ id: string | null }>("select app.join_family($1, $2) as id", [code, this.#vault.seal(family.id, memberName)]));
    return row!.id;
  }

  /** Older than the item with this id, or the newest. */
  messages(userId: string, familyId: string, before: string | null): Promise<Page<StoredMessage>> {
    return this.#db.as(userId, (query) => messagesIn(query, userId, familyId, before));
  }
  bulletins(userId: string, familyId: string, before: string | null): Promise<Page<Bulletin>> {
    return this.#db.as(userId, (query) => bulletinsIn(query, familyId, before));
  }
  checkIns(userId: string, familyId: string, before: string | null): Promise<Page<CheckIn>> {
    return this.#db.as(userId, (query) => checkInsIn(query, familyId, before));
  }

  async hasBulletin(userId: string, familyId: string, id: string): Promise<boolean> {
    return (await this.#db.as(userId, (query) => query("select 1 from public.bulletins where family_id = $1 and id = $2", [familyId, id]))).length > 0;
  }

  /**
   * The newest page of everything. `more` says which lists go further back.
   * `waiting` is what the next bulletin would cover: new messages, and held news that has been approved.
   */
  chat(userId: string, familyId: string): Promise<{ messages: StoredMessage[]; more: Record<"messages" | "bulletins" | "checkIns", boolean>; waiting: number; approved: number; reporter: Reporter; callable: Callable[]; checkIns: CheckIn[]; wallet: Wallet; groups: LinkedGroup[]; instagram: boolean; whatsapp: { askAt: string | null } | null; telegram: { askAt: string | null } | null; elsewhere: Record<"whatsapp" | "telegram", string | null>; bulletins: Bulletin[] }> {
    return this.#db.as(userId, async (query) => {
      const messages = await messagesIn(query, userId, familyId, null);
      const [count] = await query<{ waiting: number; approved: number }>(
        `select (select count(*)::int from public.messages where family_id = $1 and bulletin_id is null) as waiting,
                (select count(*)::int from public.news where family_id = $1 and status = 'approved') as approved`, [familyId]);
      const bulletins = await bulletinsIn(query, familyId, null);
      const [reporter] = await query<Reporter>(
        `select m.id, m.name, m.user_id = $2 as me, f.remind_days as days, f.exported_at as "exportedAt",
                (select count(*)::int from public.messages x where x.family_id = f.id and x.source = 'export') as messages,
                f.remind_days is not null and (f.exported_at is null or f.exported_at < now() - make_interval(days => f.remind_days)) as due
         from public.families f join public.members m on m.id = app.reporter_of(f.id) where f.id = $1`, [familyId, userId]);
      const groups = await query<LinkedGroup>(
        `select g.id, g.title, m.name as by, x.messages, x."lastAt", coalesce(m.user_id = $2, false) or g.family_id in (select app.my_owned_families()) as "canRemove"
         from public.telegram_groups g left join public.members m on m.id = g.member_id,
           lateral (select count(*)::int as messages, max(at) as "lastAt" from public.messages where group_id = g.id) x
         where g.family_id = $1 order by g.created_at`, [familyId, userId]);
      const linked = await query("select 1 from public.instagram_links i join public.members m on m.id = i.member_id where i.family_id = $1 and m.user_id = $2", [familyId, userId]);
      const [whatsapp] = await query<{ askAt: string | null }>(
        `select to_char(w.ask_at, 'HH24:MI') as "askAt" from public.whatsapp_links w join public.members m on m.id = w.member_id where w.family_id = $1 and m.user_id = $2`, [familyId, userId]);
      const [telegram] = await query<{ askAt: string | null }>(
        `select to_char(w.ask_at, 'HH24:MI') as "askAt" from public.telegram_links w join public.members m on m.id = w.member_id where w.family_id = $1 and m.user_id = $2`, [familyId, userId]);
      // Their own chat, if it sends to another of their families for now.
      const [elsewhere] = await query<Record<"whatsapp" | "telegram", string | null>>(
        `select ${(["whatsapp", "telegram"] as const).map((app) => `(select f.name from public.${app}_links w join public.members m on m.id = w.member_id join public.families f on f.id = w.family_id
           where m.user_id = $2 and w.family_id <> $1 limit 1) as ${app}`).join(", ")}`, [familyId, userId]);
      const callable = await query<Callable>(
        `select l.id, l.name, l.language, l.phone, to_char(l.call_time, 'HH24:MI') as "callTime", l.auto_call as "autoCall", l.call_days as "callDays" from public.listeners l where l.family_id = $1 and ${AGREED} order by l.created_at`, [familyId]);
      const checkIns = await checkInsIn(query, familyId, null);
      const wallet = await walletOf(query, familyId);
      return {
        messages: messages.items.reverse(), bulletins: bulletins.items, checkIns: checkIns.items, more: { messages: messages.more, bulletins: bulletins.more, checkIns: checkIns.more },
        ...count!, reporter: reporter!, callable, wallet, groups, instagram: linked.length > 0, whatsapp: whatsapp ?? null, telegram: telegram ?? null, elsewhere: elsewhere!,
      };
    });
  }

  async addMessage(userId: string, familyId: string, message: NewMessage): Promise<void> {
    // The photo goes first, so a saved message always has one to show.
    const photo = path(familyId, "photo", message.id);
    if (message.photo) await this.#files.save(photo, message.photo.bytes, message.photo.type);
    await this.#orRemove([photo], this.#db.as(userId, (query) => query(
      `insert into public.messages (id, family_id, member_id, sender, text, shown, photo_type, voice)
       values ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [message.id, familyId, message.memberId, ...[message.from, message.text, message.shown].map((t) => this.#vault.seal(familyId, t)), message.photo?.type ?? null, message.voice])));
  }

  // ---- Messages from other apps ----

  /** False if it isn't theirs to change. */
  async setReporter(userId: string, familyId: string, memberId: string, days: number | null): Promise<boolean> {
    const [row] = await this.#db.as(userId, (query) =>
      query<{ ok: boolean }>("select app.set_reporter($1, $2, $3) as ok", [familyId, memberId, days]));
    return row!.ok;
  }

  /** When the newest message in the family's last upload was sent. */
  async readUntil(userId: string, familyId: string): Promise<Date | null> {
    const [row] = await this.#db.as(userId, (query) =>
      query<{ at: Date | null }>("select read_until as at from public.families where id = $1", [familyId]));
    return row?.at ?? null;
  }

  /** Saves the reporter's upload and remembers how far it got. Null if they have since handed the role over. */
  saveExport(userId: string, familyId: string, messages: Incoming[], readUntil: Date): Promise<number | null> {
    return this.#db.system(async (query) => {
      await query("select 1 from public.families where id = $1 for update", [familyId]);
      const [reporter] = await query<{ id: string }>(
        `select m.id from public.families f join public.members m on m.family_id = f.id and m.user_id = $2
         where f.id = $1 and case when f.reporter_id is null then m.role = 'owner' else m.id = f.reporter_id end`, [familyId, userId]);
      if (!reporter) return null;
      const added = await receive(query, familyId, reporter.id, "export", messages.map((m) => ({
        // What it was made from can be guessed at, so without the key it must not be possible to check a guess.
        ...m, externalId: this.#vault.lookup(m.externalId), from: this.#vault.seal(familyId, m.from), text: this.#vault.seal(familyId, m.text),
      })));
      await query("update public.families set exported_at = now(), read_until = greatest(read_until, $2) where id = $1", [familyId, readUntil]);
      return added;
    });
  }

  /** A one-time code that lasts 15 minutes. Only its hash is kept. */
  async newLinkCode(familyId: string, memberId: string, kind: "telegram" | "telegram-chat" | "instagram" | "whatsapp"): Promise<string> {
    const code = randomBytes(5).toString("hex").toUpperCase();
    await this.#db.system(async (query) => {
      await query("delete from public.link_codes where expires_at < now() or (member_id = $1 and kind = $2)", [memberId, kind]);
      await query("insert into public.link_codes (code_hash, kind, family_id, member_id) values ($1, $2, $3, $4)", [hash(code), kind, familyId, memberId]);
    });
    return code;
  }

  /** The family's name, or null if the code is wrong, old or used. */
  linkGroup(code: string, chatId: number, title: string): Promise<string | null> {
    return this.#db.system(async (query) => {
      const owner = await useCode(query, code, "telegram");
      if (!owner) return null;
      await query("insert into public.telegram_groups (chat_id, title, family_id, member_id) values ($1, $2, $3, $4)",
        [chatId, this.#vault.seal(owner.familyId, title.slice(0, 200)), owner.familyId, owner.memberId]);
      const [family] = await query<{ name: string }>("select name from public.families where id = $1", [owner.familyId]);
      return family!.name;
    });
  }

  async group(chatId: number): Promise<Group | null> {
    const [row] = await this.#db.system((query) => query<Group>(
      `select g.id, g.family_id as "familyId", g.member_id as "memberId", coalesce(m.user_id, o.user_id) as payer,
              coalesce((select l.language from public.listeners l where l.family_id = g.family_id order by l.created_at limit 1), $2) as language
       from public.telegram_groups g join public.members o on o.family_id = g.family_id and o.role = 'owner'
       left join public.members m on m.id = g.member_id where g.chat_id = $1`, [chatId, DEFAULT_LANGUAGE]));
    return row ?? null;
  }

  async moveGroup(from: number, to: number): Promise<void> {
    await this.#db.system((query) => query("update public.telegram_groups set chat_id = $2 where chat_id = $1", [from, to]));
  }

  async hasMessage(source: Source, externalId: string): Promise<boolean> {
    return (await this.#db.system((query) => query("select 1 from public.messages where source = $1 and external_id = $2", [source, externalId]))).length > 0;
  }

  addGroupMessage(group: Group, message: Received): Promise<void> {
    return this.#addReceived("telegram", group.familyId, group.memberId, group.id, message);
  }

  async #addReceived(source: Source, familyId: string, memberId: string | null, groupId: string | null, message: Received): Promise<void> {
    const id = randomUUID();
    const photo = path(familyId, "photo", id);
    if (message.photo) await this.#files.save(photo, message.photo.bytes, message.photo.type);
    await this.#orRemove([photo], this.#db.system((query) => query(
      `insert into public.messages (id, family_id, member_id, group_id, source, external_id, sender, text, shown, photo_type, voice, at)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
      [id, familyId, memberId, groupId, source, message.externalId, ...[message.from, message.text, message.shown].map((t) => this.#vault.seal(familyId, t)),
        message.photo?.type ?? null, message.voice, message.at])));
  }

  /**
   * Disconnects a group and deletes what came from it: messages, photos, news, and every recording that
   * read some of it out, with the replies to those. Returns its Telegram id, or null if it is already gone.
   */
  forgetGroup(id: string): Promise<string | null> {
    return this.#db.system(async (query) => {
      const [group] = await query<{ chatId: string; familyId: string }>(
        `select chat_id::text as "chatId", family_id as "familyId" from public.telegram_groups where id = $1 for update`, [id]);
      if (!group) return null;
      const messages = (await query<{ id: string }>("select id from public.messages where group_id = $1", [id])).map((m) => m.id);
      const read = `select n.bulletin_id from public.news n where n.family_id = $1 and n.status = 'read' and n.message_ids && $2::uuid[]`;
      const of = [group.familyId, messages];
      const recordings = await query<{ id: string }>(`select id from public.recordings where bulletin_id in (${read})`, of);
      const replies = await query<{ id: string }>(
        `select r.id from public.replies r join public.calls c on c.id = r.call_id where c.bulletin_id in (${read})`, of);
      // The files go first. If that fails, the rows are still there and it can be tried again.
      for (const [kind, rows] of [["photo", messages.map((m) => ({ id: m }))], ["bulletin", recordings], ["reply", replies]] as const) {
        for (const row of rows) await this.#files.remove(path(group.familyId, kind, row.id));
      }
      await query("delete from public.recordings where id = any ($1::uuid[])", [recordings.map((r) => r.id)]);
      await query("delete from public.news where family_id = $1 and message_ids && $2::uuid[]", of);
      await query("delete from public.telegram_groups where id = $1", [id]);
      await query(
        `delete from public.bulletins b where b.family_id = $1 and not exists (select 1 from public.messages g where g.bulletin_id = b.id)
           and not exists (select 1 from public.news n where n.bulletin_id = b.id)`, [group.familyId]);
      return group.chatId;
    });
  }

  /** The Telegram groups whose news a call read out. */
  async groupsHeard(call: Call): Promise<string[]> {
    const rows = await this.#db.system((query) => query<{ id: string }>(
      `select distinct t.chat_id::text as id from public.news n join public.messages g on g.id = any (n.message_ids)
       join public.telegram_groups t on t.id = g.group_id where n.bulletin_id = $1 and n.status = 'read' and t.family_id = $2`, [call.bulletinId, call.familyId]));
    return rows.map((r) => r.id);
  }

  async instagramSender(senderId: string): Promise<InstagramSender | null> {
    const [row] = await this.#db.system((query) => query<InstagramSender>(
      `select i.family_id as "familyId", i.member_id as "memberId", m.user_id as "userId", m.name
       from public.instagram_links i join public.members m on m.id = i.member_id where i.sender_id = $1`, [senderId]));
    return row ?? null;
  }

  /** The family's name, or null if the code is wrong, old or used. */
  linkInstagram(code: string, senderId: string): Promise<string | null> {
    return this.#db.system(async (query) => {
      const owner = await useCode(query, code, "instagram");
      if (!owner) return null;
      await query("delete from public.instagram_links where member_id = $1", [owner.memberId]);
      await query("insert into public.instagram_links (sender_id, family_id, member_id) values ($1, $2, $3)", [senderId, owner.familyId, owner.memberId]);
      const [family] = await query<{ name: string }>("select name from public.families where id = $1", [owner.familyId]);
      return family!.name;
    });
  }

  async unlinkInstagram(memberId: string): Promise<void> {
    await this.#db.system((query) => query("delete from public.instagram_links where member_id = $1", [memberId]));
  }

  addReel(person: InstagramSender, externalId: string, summary: string): Promise<{ id: string; listeners: Array<{ id: string; name: string }> }> {
    return this.#db.system(async (query) => {
      const [row] = await query<{ id: string }>(
        `insert into public.messages (family_id, member_id, source, external_id, sender, text, shown, summary)
         values ($1, $2, 'instagram', $3, $4, $5, $5, $5) returning id`, [person.familyId, person.memberId, externalId, this.#vault.seal(person.familyId, person.name), this.#vault.seal(person.familyId, summary)]);
      const listeners = await query<{ id: string; name: string }>(
        "select id, name from public.listeners where family_id = $1 order by created_at limit 12", [person.familyId]);
      return { id: row!.id, listeners };
    });
  }

  /** Says who a reel is for, null being everyone. Returns their name, or null if it is too late or not theirs. */
  async aimReel(messageId: string, memberId: string, listenerId: string | null): Promise<string | null> {
    const [row] = await this.#db.system((query) => query<{ name: string }>(
      `update public.messages g set listener_id = $3::uuid
       where g.id = $1 and g.member_id = $2 and g.source = 'instagram' and g.bulletin_id is null
         and ($3::uuid is null or exists (select 1 from public.listeners l where l.id = $3 and l.family_id = g.family_id))
       returning coalesce((select name from public.listeners where id = $3), 'everyone') as name`, [messageId, memberId, listenerId]));
    return row?.name ?? null;
  }

  /** Who is writing, noting that they wrote just now. Null if they aren't linked. */
  async whatsappSender({ id, phone }: WhatsAppPerson, now: Date): Promise<WhatsAppSender | null> {
    const sender = this.#vault.lookup(id);
    const [link] = await this.#db.system((query) => query<{ familyId: string }>(`select family_id as "familyId" from public.whatsapp_links where sender_id = $1`, [sender]));
    if (!link) return null;
    const [row] = await this.#db.system((query) => query<WhatsAppSender>(
      `update public.whatsapp_links w set last_at = $3, phone = $2 from public.members m
       where w.sender_id = $1 and m.id = w.member_id
       returning w.person as id, w.phone, w.family_id as "familyId", w.member_id as "memberId", m.user_id as "userId", m.name, ${LISTENERS} as listeners,
                 coalesce((select l.language from public.listeners l where l.family_id = w.family_id order by l.created_at limit 1), $4) as language`, [sender, phone && this.#vault.seal(link.familyId, phone), now, DEFAULT_LANGUAGE]));
    return row ?? null;
  }

  /** The family's name and its listeners' names, or null if the code is wrong, old or used. */
  linkWhatsApp(code: string, { id, phone }: WhatsAppPerson, now: Date): Promise<{ family: string; listeners: string } | null> {
    return this.#db.system(async (query) => {
      const owner = await useCode(query, code, "whatsapp");
      if (!owner) return null;
      await query("delete from public.whatsapp_links where member_id = $1 or sender_id = $2", [owner.memberId, this.#vault.lookup(id)]);
      const [row] = await query<{ family: string; listeners: string }>(
        `insert into public.whatsapp_links as w (sender_id, phone, family_id, member_id, last_at, person) values ($1, $2, $3, $4, $5, $6)
         returning (select name from public.families where id = w.family_id) as family, ${LISTENERS} as listeners`, [this.#vault.lookup(id), phone && this.#vault.seal(owner.familyId, phone), owner.familyId, owner.memberId, now, this.#vault.seal(owner.familyId, id)]);
      return row!;
    });
  }

  addWhatsAppMessage(person: WhatsAppSender, message: Received): Promise<void> {
    return this.#addReceived("whatsapp", person.familyId, person.memberId, null, message);
  }

  async unlinkWhatsApp(memberId: string): Promise<void> {
    await this.#db.system((query) => query("delete from public.whatsapp_links where member_id = $1", [memberId]));
  }

  /** Every family the person behind this member is in, oldest first. */
  chatFamilies(memberId: string): Promise<ChatFamily[]> {
    return this.#db.system((query) => query<ChatFamily>(
      `select w.id as "memberId", f.name, ${LISTENERS} as listeners, w.id = $1 as current
       from public.members w join public.families f on f.id = w.family_id
       where w.user_id = (select user_id from public.members where id = $1) order by w.created_at, w.id`, [memberId]));
  }

  /** Points someone's private chat at another of their own families. Without `from`, whichever chat of theirs it is. False if there is none. */
  moveChat(app: "whatsapp" | "telegram", from: string | null, to: string): Promise<boolean> {
    return this.#db.system(async (query) => {
      const key = app === "whatsapp" ? "sender_id" : "chat_id";
      const [chat] = await query<{ key: string; familyId: string; person?: string | null; phone?: string | null }>(
        `select w.${key}::text as key, t.family_id as "familyId"${app === "whatsapp" ? ", w.person, w.phone" : ""}
         from public.${app}_links w join public.members m on m.id = w.member_id join public.members t on t.id = $2 and t.user_id = m.user_id
         where w.member_id <> $2 and ($1::uuid is null or w.member_id = $1) order by w.last_at desc limit 1 for update of w`, [from, to]);
      if (!chat) return false;
      await query(`delete from public.${app}_links where member_id = $1`, [to]);
      await query(`update public.${app}_links set family_id = $2, member_id = $3 where ${key}::text = $1`, [chat.key, chat.familyId, to]);
      // These are locked with the family's own key, so they are locked again with the new one.
      if (app === "whatsapp") {
        const lock = (text?: string | null) => text && this.#vault.seal(chat.familyId, text);
        await query("update public.whatsapp_links set person = $2, phone = $3 where sender_id = $1", [chat.key, lock(chat.person), lock(chat.phone)]);
      }
      return true;
    });
  }

  /** Null turns the daily question off. False if they aren't linked. */
  async setQuestionTime(app: "whatsapp" | "telegram", memberId: string, time: string | null): Promise<boolean> {
    const links = app === "whatsapp" ? "whatsapp_links" : "telegram_links";
    return (await this.#db.system((query) => query(`update public.${links} set ask_at = $2 where member_id = $1 returning 1`, [memberId, time]))).length > 0;
  }

  /**
   * Who to ask for news now, each at most once a day. Nobody is asked if they already sent something today,
   * if they haven't written for a week, or if there is nobody to call. `anytime` includes people WhatsApp only
   * lets us reach with an approved message.
   */
  dueQuestions(now: Date, anytime: boolean): Promise<Array<WhatsAppPerson & { listeners: string; open: boolean }>> {
    return this.#db.system((query) => query(
      `update public.whatsapp_links w set asked_on = ($1::timestamptz at time zone 'Asia/Kolkata')::date
       where $2::time - w.ask_at between interval '0' and interval '${LATE}'
         and w.asked_on is distinct from ($1::timestamptz at time zone 'Asia/Kolkata')::date
         and w.last_at > $1::timestamptz - interval '7 days' and ($3 or ${OPEN("$1")})
         and exists (select 1 from public.listeners l where l.family_id = w.family_id)
         and not exists (select 1 from public.messages g where g.member_id = w.member_id and g.source = 'whatsapp'
           and (g.at at time zone 'Asia/Kolkata')::date = ($1::timestamptz at time zone 'Asia/Kolkata')::date)
       returning w.person as id, w.phone, ${LISTENERS} as listeners, ${OPEN("$1")} as open`, [now, indiaClock(now), anytime]));
  }

  /** The linked members whose news a call read out, if WhatsApp still lets us write to them. */
  whatsappHeard(call: Call, now: Date): Promise<WhatsAppPerson[]> {
    return this.#db.system((query) => query<WhatsAppPerson>(
      `select w.person as id, w.phone from public.whatsapp_links w where ${OPEN("$3")}
         and exists (select 1 from public.news n join public.messages g on g.id = any (n.message_ids)
                     where n.bulletin_id = $1 and n.family_id = $2 and n.status = 'read' and g.member_id in ${SAME_PERSON})`, [call.bulletinId, call.familyId, now]));
  }

  /** Who is writing to the Telegram bot in private, noting that they wrote just now. Null if they aren't linked. */
  async telegramSender(chatId: number, now: Date): Promise<Sender | null> {
    const [row] = await this.#db.system((query) => query<Sender>(
      `update public.telegram_links w set last_at = $2 from public.members m where w.chat_id = $1 and m.id = w.member_id
       returning w.family_id as "familyId", w.member_id as "memberId", m.user_id as "userId", m.name, ${LISTENERS} as listeners,
                 coalesce((select l.language from public.listeners l where l.family_id = w.family_id order by l.created_at limit 1), $3) as language`, [chatId, now, DEFAULT_LANGUAGE]));
    return row ?? null;
  }

  /** The family's name and its listeners' names, or null if the code is wrong, old or used. */
  linkTelegram(code: string, chatId: number, now: Date): Promise<{ family: string; listeners: string } | null> {
    return this.#db.system(async (query) => {
      const owner = await useCode(query, code, "telegram-chat");
      if (!owner) return null;
      await query("delete from public.telegram_links where member_id = $1 or chat_id = $2", [owner.memberId, chatId]);
      const [row] = await query<{ family: string; listeners: string }>(
        `insert into public.telegram_links as w (chat_id, family_id, member_id, last_at) values ($1, $2, $3, $4)
         returning (select name from public.families where id = w.family_id) as family, ${LISTENERS} as listeners`, [chatId, owner.familyId, owner.memberId, now]);
      return row!;
    });
  }

  addTelegramMessage(person: Sender, message: Received): Promise<void> {
    return this.#addReceived("telegram", person.familyId, person.memberId, null, message);
  }

  async unlinkTelegram(memberId: string): Promise<void> {
    await this.#db.system((query) => query("delete from public.telegram_links where member_id = $1", [memberId]));
  }

  /** They blocked the bot, so it can't write to them. */
  async telegramBlocked(chatId: number): Promise<void> {
    await this.#db.system((query) => query("delete from public.telegram_links where chat_id = $1", [chatId]));
  }

  /** Like dueQuestions. Messages from a group don't count as theirs, because the group belongs to whoever linked it. */
  dueTelegramQuestions(now: Date): Promise<Array<{ chatId: string; listeners: string }>> {
    return this.#db.system((query) => query(
      `update public.telegram_links w set asked_on = ($1::timestamptz at time zone 'Asia/Kolkata')::date
       where $2::time - w.ask_at between interval '0' and interval '${LATE}'
         and w.asked_on is distinct from ($1::timestamptz at time zone 'Asia/Kolkata')::date
         and w.last_at > $1::timestamptz - interval '7 days'
         and exists (select 1 from public.listeners l where l.family_id = w.family_id)
         and not exists (select 1 from public.messages g where g.member_id = w.member_id and g.source = 'telegram' and g.group_id is null
           and (g.at at time zone 'Asia/Kolkata')::date = ($1::timestamptz at time zone 'Asia/Kolkata')::date)
       returning w.chat_id::text as "chatId", ${LISTENERS} as listeners`, [now, indiaClock(now)]));
  }

  /** The private chats whose news a call read out. */
  async telegramHeard(call: Call): Promise<string[]> {
    const rows = await this.#db.system((query) => query<{ id: string }>(
      `select w.chat_id::text as id from public.telegram_links w
       where exists (select 1 from public.news n join public.messages g on g.id = any (n.message_ids)
                     where n.bulletin_id = $1 and n.family_id = $2 and n.status = 'read' and g.member_id in ${SAME_PERSON} and g.source = 'telegram' and g.group_id is null)`, [call.bulletinId, call.familyId]));
    return rows.map((r) => r.id);
  }

  /** If the rows can't be saved, their files go too. Otherwise nothing would point to them, and nobody could delete them. */
  async #orRemove<T>(files: string[], saving: Promise<T>): Promise<T> {
    try {
      return await saving;
    } catch (error) {
      for (const file of files) await this.#files.remove(file).catch(() => {});
      throw error;
    }
  }

  async photo(userId: string, familyId: string, id: string): Promise<{ bytes: Uint8Array<ArrayBuffer>; type: string } | null> {
    const [row] = await this.#db.as(userId, (query) => query<{ type: string }>(
      "select photo_type as type from public.messages where id = $1 and family_id = $2 and photo_type is not null", [id, familyId]));
    return row ? { bytes: await this.#files.read(path(familyId, "photo", id)), type: row.type } : null;
  }

  async recordingAudio(userId: string, familyId: string, id: string): Promise<Uint8Array<ArrayBuffer> | null> {
    const [row] = await this.#db.as(userId, (query) =>
      query("select 1 from public.recordings where id = $1 and family_id = $2", [id, familyId]));
    return row ? this.#files.read(path(familyId, "bulletin", id)) : null;
  }

  async replyAudio(userId: string, familyId: string, id: string): Promise<Uint8Array<ArrayBuffer> | null> {
    const [row] = await this.#db.as(userId, (query) =>
      query("select 1 from public.replies where id = $1 and family_id = $2", [id, familyId]));
    return row ? this.#files.read(path(familyId, "reply", id)) : null;
  }

  /** The oldest messages that haven't been in a bulletin yet, in the order they were sent. */
  waiting(userId: string, familyId: string): Promise<WaitingMessage[]> {
    return this.#db.as(userId, (query) => query<WaitingMessage>(
      `select id, sender as "from", text, wanted, summary, listener_id as "listenerId" from public.messages
       where family_id = $1 and bulletin_id is null order by at limit ${MAX_WAITING}`, [familyId]));
  }

  /** Held news that someone has approved, or that didn't fit last time, oldest first. */
  approved(userId: string, familyId: string): Promise<Array<NewsItem & { id: string }>> {
    return this.#db.as(userId, (query) => query<NewsItem & { id: string }>(
      `select n.id, n.message_ids as "messageIds", n.summary, n.listener_id as "listenerId"
       from public.news n join public.bulletins b on b.id = n.bulletin_id
       where n.family_id = $1 and n.status = 'approved' order by b.at, n.position`, [familyId]));
  }

  /** What a bulletin read out, and who has no recording of it that they would understand. */
  readOut(userId: string, familyId: string, bulletinId: string): Promise<{ news: Array<NewsItem & { id: string }>; without: string[] }> {
    return this.#db.as(userId, async (query) => ({
      news: await query<NewsItem & { id: string }>(
        `select id, message_ids as "messageIds", summary, listener_id as "listenerId" from public.news
         where family_id = $1 and bulletin_id = $2 and status = 'read' order by position`, [familyId, bulletinId]),
      without: (await query<{ id: string }>(
        `select l.id from public.listeners l where l.family_id = $1
           and exists (select 1 from public.recordings v where v.bulletin_id = $2 and v.family_id = $1)
           and not exists (select 1 from public.recordings v where v.bulletin_id = $2 and ${THEIRS})`, [familyId, bulletinId])).map((l) => l.id),
    }));
  }

  /** Adds recordings to a bulletin that was made earlier. `read` is the news they tell. */
  async addRecordings(familyId: string, bulletinId: string, read: string[], recordings: Array<{ language: string; script: string; listenerId: string | null; audio: Uint8Array }>): Promise<void> {
    const made = recordings.map((r) => ({ ...r, id: randomUUID() }));
    const files = made.map((r) => path(familyId, "bulletin", r.id));
    const saving = async () => {
      for (const [i, { audio }] of made.entries()) await this.#files.save(files[i]!, audio, "audio/mpeg");
      await this.#db.system(async (query) => {
        const still = await query("select 1 from public.news where family_id = $1 and bulletin_id = $2 and status = 'read' and id = any($3::uuid[]) for share", [familyId, bulletinId, read]);
        // A group was disconnected meanwhile, and what it said must not be read out.
        if (still.length < read.length) throw new ChangedError();
        for (const r of made) await query(
          "insert into public.recordings (id, family_id, bulletin_id, language, script, listener_id) values ($1, $2, $3, $4, $5, $6)", [r.id, familyId, bulletinId, r.language, this.#vault.seal(familyId, r.script), r.listenerId]);
        await this.#chargeBulletin(query, familyId, made);
      });
    };
    await this.#orRemove(files, saving());
  }

  /** False if it isn't theirs to decide. */
  async decide(userId: string, id: string, readOut: boolean): Promise<boolean> {
    const [row] = await this.#db.as(userId, (query) =>
      query<{ ok: boolean }>("select app.decide_news($1, $2) as ok", [id, readOut]));
    return row!.ok;
  }

  /** Puts a skipped message in the next bulletin. False if it wasn't skipped. */
  async want(userId: string, id: string): Promise<boolean> {
    const [row] = await this.#db.as(userId, (query) => query<{ ok: boolean }>("select app.want_message($1) as ok", [id]));
    return row!.ok;
  }

  /** False if someone is already making this family's bulletin. A crash frees it after ten minutes. */
  async startMaking(familyId: string): Promise<boolean> {
    const rows = await this.#db.system((query) => query(
      `update public.families set making_since = now()
       where id = $1 and (making_since is null or making_since < now() - interval '10 minutes') returning id`, [familyId]));
    return rows.length > 0;
  }

  async stopMaking(familyId: string): Promise<void> {
    await this.#db.system((query) => query("update public.families set making_since = null where id = $1", [familyId]));
  }

  /**
   * `read` is in the recordings, `later` waits for the next bulletin, and `held` waits for someone to decide.
   * Items with an `id` were found in an earlier one.
   */
  async saveBulletin(
    userId: string, familyId: string, covered: Message[],
    { read, later, held }: Record<"read" | "later" | "held", Array<NewsItem & { id?: string }>>,
    recordings: Array<{ language: string; script: string; listenerId?: string | null; audio: Uint8Array }>,
  ): Promise<string> {
    const id = randomUUID();
    const made = recordings.map((r) => ({ ...r, id: randomUUID() }));
    const files = made.map((r) => path(familyId, "bulletin", r.id));
    const saving = async () => {
      for (const [i, { audio }] of made.entries()) await this.#files.save(files[i]!, audio, "audio/mpeg");
      await this.#db.system(async (query) => {
        await query("insert into public.bulletins (id, family_id, created_by) values ($1, $2, $3)", [id, familyId, userId]);
        for (const r of made) await query(
          "insert into public.recordings (id, family_id, bulletin_id, language, script, listener_id) values ($1, $2, $3, $4, $5, $6)", [r.id, familyId, id, r.language, this.#vault.seal(familyId, r.script), r.listenerId ?? null]);
        const items = [
          ...read.map((n) => ({ ...n, status: "read" })),
          ...later.map((n) => ({ ...n, status: "approved" })),
          ...held.map((n) => ({ ...n, status: "held" })),
        ];
        for (const [position, item] of items.entries()) {
          if (item.id) {
            const moved = await query(
              `update public.news set bulletin_id = $1, status = $2, position = $3
               where id = $4 and family_id = $5 and status = 'approved' returning id`, [id, item.status, position, item.id, familyId]);
            // Someone made it private while the bulletin was being made, so this one must not be kept.
            if (moved.length === 0) throw new ChangedError();
          } else await query(
            `insert into public.news (family_id, bulletin_id, message_ids, summary, status, position, listener_id)
             values ($1, $2, $3::uuid[], $4, $5, $6, $7)`, [familyId, id, item.messageIds, this.#vault.seal(familyId, item.summary), item.status, position, item.listenerId ?? null]);
        }
        const kept = await query("update public.messages set bulletin_id = $1 where family_id = $2 and id = any($3::uuid[]) returning id",
          [id, familyId, covered.map((m) => m.id)]);
        // A group was disconnected meanwhile, and what it said must not be read out.
        if (kept.length < covered.length) throw new ChangedError();
        await this.#chargeBulletin(query, familyId, made);
      });
    };
    await this.#orRemove(files, saving());
    return id;
  }

  /**
   * Notes a call before it is dialled, so two quick taps can't ring a phone twice. The rules are checked
   * here, so they hold for every call. Without a bulletin it is a check-in call.
   */
  startCall(userId: string | null, familyId: string, bulletinId: string | null, listenerId: string, { perDay, sitePerDay, onlyTo, anytime = [], judgesTo }: CallRules, now: Date, byHand = true): Promise<{ id: string; phone: string } | CallRefusal> {
    return this.#db.system(async (query) => {
      // One at a time for everyone, because two families can have the same phone.
      await query("select pg_advisory_xact_lock(724002)");
      const [listener] = await query<{ id: string; phone: string; language: string; recording: string | null; agreed: boolean | null }>(
        `select l.id, l.phone, l.language, ${AGREED} as agreed,
                (select v.id from public.recordings v where v.bulletin_id = $2 and v.family_id = l.family_id and ${THEIRS} order by v.listener_id nulls last limit 1) as recording
         from public.listeners l where l.family_id = $1 and l.id = $3`, [familyId, bulletinId, listenerId]);
      if (!listener?.agreed) return "not agreed";
      const judges = new Set((await query<{ familyId: string }>('select family_id as "familyId" from app.judge_families')).map((f) => f.familyId));
      const judge = judges.has(familyId);
      // Anyone can open a judge's account and type any number there, so only the developer's own phone is ever rung.
      if (judge && (!judgesTo || !byHand)) return "testing";
      const rung = (family: string, phone: string | null) => (judges.has(family) ? judgesTo : phone);
      const phone = rung(familyId, listener.phone)!;
      if (!/^\+91\d{10}$/.test(phone)) return "abroad";
      if (!onlyTo.includes(phone)) return "testing";
      if (isQuiet(now) && (judge || !anytime.includes(phone))) return "quiet";
      if (bulletinId && !listener.recording) return "no recording";
      // Numbers are locked, so they are compared here. There are never more than a day's calls.
      const today = await query<{ familyId: string; phone: string | null; recent: boolean }>(
        `select c.family_id as "familyId", l.phone, c.at > $1::timestamptz - interval '${MIN_GAP}' as recent
         from public.calls c left join public.listeners l on l.id = c.listener_id
         where c.status <> 'failed' and c.at >= date_trunc('day', $1::timestamptz at time zone 'Asia/Kolkata') at time zone 'Asia/Kolkata'`, [now]);
      const toPhone = today.filter((c) => rung(c.familyId, c.phone) === phone);
      if (toPhone.some((c) => c.recent)) return "too soon";
      if (Math.max(today.filter((c) => c.familyId === familyId).length, toPhone.length) >= perDay) return "too many";
      const [site] = await query<{ calls: number }>(
        `select count(*)::int as calls from public.call_counts
         where at >= date_trunc('day', $1::timestamptz at time zone 'Asia/Kolkata') at time zone 'Asia/Kolkata'`, [now]);
      if (site!.calls >= sitePerDay) return "site full";
      const problem = this.charging && unpaid(await walletOf(query, familyId), PRICES.minute);
      if (problem) return problem;
      const [call] = await query<{ id: string }>(
        "insert into public.calls (family_id, bulletin_id, listener_id, placed_by, recording_id, at, language, by_hand) values ($1, $2, $3, $4, $5, $6, $7, $8) returning id",
        [familyId, bulletinId, listener.id, userId, listener.recording, now, listener.language, byHand]);
      await query("insert into public.call_counts (call_id, at) values ($1, $2)", [call!.id, now]);
      return { id: call!.id, phone };
    });
  }

  async callStatus(id: string, status: "answered" | "missed" | "failed"): Promise<void> {
    // The end of an answered call must not turn it into a missed one.
    await this.#db.system(async (query) => {
      await query(`update public.calls set status = $2, answered_at = case when $2 = 'answered' then coalesce(answered_at, now()) else answered_at end
                   where id = $1 and (status = 'placed' or $2 = 'answered')`, [id, status]);
      // It never rang, so it doesn't use up the day.
      if (status === "failed") await query("delete from public.call_counts where call_id = $1", [id]);
    });
  }

  /**
   * Charges for a call that was picked up, once, and notes one that wasn't. `seconds` is the phone service's
   * own count. Without it, the time since it was picked up is used.
   */
  async callEnded(id: string, seconds: number | null): Promise<void> {
    await this.callStatus(id, "missed");
    await this.#db.system(async (query) => {
      const [call] = await query<{ familyId: string; listenerId: string | null; bulletinId: string | null; seconds: number }>(
        `select family_id as "familyId", listener_id as "listenerId", bulletin_id as "bulletinId", extract(epoch from now() - answered_at)::int as seconds
         from public.calls where id = $1 and status = 'answered'`, [id]);
      if (!call) return;
      const minutes = Math.min(MOST_MINUTES, Math.max(1, Math.ceil((seconds ?? call.seconds ?? 0) / 60)));
      await this.#charge(query, call.familyId, minutes * PRICES.minute, { kind: call.bulletinId ? "call" : "checkin", amount: minutes, listenerId: call.listenerId, ref: `call:${id}` });
    });
  }

  /**
   * Families with news waiting and a call coming up that has nothing to read out yet. Only for phones that can
   * really be rung, because making a bulletin costs money. News that comes around the call waits for the next one,
   * so nobody is rung twice in a row. Each is noted as tried. `userId` is the owner.
   */
  dueBulletins(now: Date, onlyTo: string[]): Promise<Array<{ familyId: string; userId: string }>> {
    return this.#db.system(async (query) => {
      const rows = await query<{ familyId: string; userId: string; phone: string }>(
        `select l.family_id as "familyId", o.user_id as "userId", l.phone from public.listeners l
         join public.families f on f.id = l.family_id join public.members o on o.family_id = f.id and o.role = 'owner'
         where ${DUE(AHEAD)} and (f.auto_tried_at is null or f.auto_tried_at <= $1::timestamptz - interval '${RETRY}')
           and (exists (select 1 from public.messages g where g.family_id = f.id and g.bulletin_id is null)
             or exists (select 1 from public.news n where n.family_id = f.id and n.status = 'approved'))
           and not exists (select 1 from public.calls c where c.listener_id = l.id and c.status <> 'failed' and c.at > $1::timestamptz - interval '1 hour')
           and not exists (${UNHEARD})`, [now, indiaClock(now)]);
      const due = [...new Map(rows.filter((r) => onlyTo.includes(r.phone)).map(({ familyId, userId }) => [familyId, { familyId, userId }])).values()];
      await query("update public.families set auto_tried_at = $2 where id = any($1::uuid[])", [due.map((d) => d.familyId), now]);
      return due;
    });
  }

  /** Listeners whose usual time has come, with the newest bulletin in their language that they haven't been called about. */
  dueCalls(now: Date): Promise<Array<{ familyId: string; bulletinId: string; listenerId: string; userId: string | null }>> {
    return this.#db.system((query) => query(
      `select l.family_id as "familyId", l.id as "listenerId", b.id as "bulletinId", b.created_by as "userId"
       from public.listeners l
       join lateral (select b.id, b.created_by from public.bulletins b join public.recordings v on v.bulletin_id = b.id and ${THEIRS}
                     where b.family_id = l.family_id and b.at > $1::timestamptz - interval '3 days' order by b.at desc limit 1) b on true
       where ${DUE()}
         and not exists (select 1 from public.calls c where c.bulletin_id = b.id and c.listener_id = l.id)`, [now, indiaClock(now)]));
  }

  /**
   * Listeners whose usual time has come, who want to be asked how they are when there is no news for them.
   * Only once dueCalls has nothing for them, and never after another call that day.
   */
  dueCheckIns(now: Date): Promise<Array<{ familyId: string; listenerId: string; language: string }>> {
    return this.#db.system((query) => query(
      `select l.family_id as "familyId", l.id as "listenerId", l.language from public.listeners l
       where l.check_in and ${DUE()}
         and not exists (select 1 from public.calls c where c.listener_id = l.id
           and (c.at at time zone 'Asia/Kolkata')::date = ($1::timestamptz at time zone 'Asia/Kolkata')::date)
         and not exists (${UNHEARD})`, [now, indiaClock(now)]));
  }

  /** The question of a check-in call, which is recorded once for each language and says nothing about any family. */
  async checkInAudio(language: string, script: string, make: () => Promise<Uint8Array>): Promise<Uint8Array<ArrayBuffer>> {
    const file = `check-in/${language}-${hash(script).slice(0, 16)}`;
    const saved = await this.#files.read(file).catch(() => null);
    if (saved) return saved;
    const audio = new Uint8Array(await make());
    await this.#files.save(file, audio, "audio/mpeg");
    return audio;
  }

  /** The people whose news a call read out, and everyone in the family. */
  async namesFor(call: Call): Promise<{ sharers: string[]; members: string[]; listener: string }> {
    const [row] = await this.#db.system((query) => query<{ sharers: string[]; members: string[]; listener: string }>(
      `select array(select g.sender from public.news n join public.messages g on g.id = any (n.message_ids) and g.family_id = n.family_id
                    where n.bulletin_id = $1 and n.status = 'read') as sharers,
              array(select name from public.members where family_id = $2) as members,
              coalesce((select l.name from public.calls c join public.listeners l on l.id = c.listener_id where c.id = $3), 'Someone') as listener`,
      [call.bulletinId, call.familyId, call.id]));
    return { ...row!, sharers: [...new Set(row!.sharers)] };
  }

  /** For the phone service's signed links, which have no signed-in person. */
  async call(id: string): Promise<Call | null> {
    const [row] = await this.#db.system((query) => query<Call>(
      `select c.id, c.family_id as "familyId", c.bulletin_id as "bulletinId", v.id as "recordingId", coalesce(v.language, c.language) as language, c.placed_by as "placedBy",
              exists (select 1 from public.replies r where r.call_id = c.id) as replied
       from public.calls c left join public.recordings v on v.id = c.recording_id where c.id = $1`, [id]));
    return row ?? null;
  }

  callAudio(familyId: string, recordingId: string): Promise<Uint8Array<ArrayBuffer>> {
    return this.#files.read(path(familyId, "bulletin", recordingId));
  }

  async saveReply(call: Call, audio: Uint8Array, { text, english, language, forNames }: { text: string; english: string; language: string; forNames: string[] }): Promise<void> {
    const id = randomUUID();
    const file = path(call.familyId, "reply", id);
    await this.#files.save(file, audio, "audio/mpeg");
    await this.#orRemove([file], this.#db.system(async (query) => {
      const [saved] = await query<{ listenerId: string | null }>(
        `insert into public.replies (id, family_id, call_id, text, english, language, for_names) values ($1, $2, $3, $4, $5, $6, $7)
         on conflict (call_id) do nothing returning (select listener_id from public.calls where id = call_id) as "listenerId"`, [id, call.familyId, call.id, this.#vault.seal(call.familyId, text), this.#vault.seal(call.familyId, english), language, forNames.map((n) => this.#vault.seal(call.familyId, n))]);
      // Only the words cost anything, so there is no charge if they couldn't be made out.
      if (saved && text) await this.#charge(query, call.familyId, PRICES.reply, { kind: "reply", listenerId: saved.listenerId, ref: `reply:${call.id}` });
    }));
  }

  // ---- People ----

  people(userId: string, familyId: string): Promise<{ members: Member[]; listeners: Listener[] }> {
    return this.#db.as(userId, async (query) => ({
      members: await query<Member>(
        `select id, name, role, user_id = $2 as me from public.members where family_id = $1 order by created_at`, [familyId, userId]),
      listeners: await query<Listener>(
        `select l.id, l.name, l.phone, l.language, to_char(l.call_time, 'HH24:MI') as "callTime", l.auto_call as "autoCall",
                l.call_days as "callDays", l.check_in as "checkIn",
                coalesce(${AGREED}, false) as agreed
         from public.listeners l where l.family_id = $1 order by l.created_at`, [familyId]),
    }));
  }

  /** What this family's listeners speak, the first one added first. Telugu until there is one. */
  async languages(userId: string, familyId: string): Promise<string[]> {
    const rows = await this.#db.as(userId, (query) => query<{ language: string }>(
      "select language from public.listeners where family_id = $1 group by language order by min(created_at)", [familyId]));
    return rows.length > 0 ? rows.map((r) => r.language) : [DEFAULT_LANGUAGE];
  }

  /** Adds a listener, or changes the one with this id. False if there is no such listener. */
  saveListener(userId: string, familyId: string, details: ListenerDetails, id?: string): Promise<boolean> {
    return this.#db.as(userId, async (query) => {
      const values = [familyId, this.#vault.seal(familyId, details.name), this.#vault.seal(familyId, details.phone), details.language, details.callTime, details.autoCall, details.callDays, details.checkIn];
      const [row] = id
        ? await query<{ id: string }>(
          `update public.listeners set name = $2, phone = $3, language = $4, call_time = $5::time, auto_call = $6, call_days = $7, check_in = $8 where family_id = $1 and id = $9 returning id`, [...values, id])
        : await query<{ id: string }>(
          `insert into public.listeners (family_id, name, phone, language, call_time, auto_call, call_days, check_in) values ($1, $2, $3, $4, $5::time, $6, $7, $8) returning id`, values);
      if (!row) return false;
      // Every save writes down the answer again, so a new number never borrows the old one's yes.
      await query("insert into public.consents (family_id, listener_id, kind, agreed, recorded_by) values ($1, $2, 'calls', $3, $4)",
        [familyId, row.id, details.agreed, userId]);
      return true;
    });
  }

  async removeListener(userId: string, familyId: string, id: string): Promise<boolean> {
    const rows = await this.#db.as(userId, (query) =>
      query("delete from public.listeners where id = $1 and family_id = $2 returning id", [id, familyId]));
    return rows.length > 0;
  }

  /** For leaving, or for an owner removing someone. An owner's removal also changes the join code, or they could walk back in. */
  removeMember(userId: string, familyId: string, id: string): Promise<boolean> {
    return this.#db.as(userId, async (query) => {
      const rows = await query("delete from public.members where id = $1 and family_id = $2 returning id", [id, familyId]);
      if (rows.length > 0) await query("select app.new_join_code($1)", [familyId]);
      return rows.length > 0;
    });
  }

  /** Null for anyone but the owner. */
  async newJoinCode(userId: string, familyId: string): Promise<string | null> {
    const [row] = await this.#db.as(userId, (query) =>
      query<{ code: string | null }>("select app.new_join_code($1) as code", [familyId]));
    return row!.code;
  }

  // ---- Paying ----

  /** Null if the family can pay this much now. */
  async mayUse(familyId: string, paise: number): Promise<Unpaid | null> {
    if (!this.charging) return null;
    return this.#db.system(async (query) => unpaid(await walletOf(query, familyId), paise));
  }

  billing(userId: string, familyId: string): Promise<{ wallet: Wallet; history: HistoryLine[] }> {
    return this.#db.as(userId, async (query) => ({
      wallet: await walletOf(query, familyId),
      history: await query<HistoryLine>(
        `select e.id, e.at, e.kind, e.paise, e.amount, l.name from public.credit_entries e left join public.listeners l on l.id = e.listener_id where e.family_id = $1
         union all select p.id, p.paid_at, 'account', p.paise, null, null from public.payments p where p.family_id = $1 and p.kind = 'account' and p.status = 'paid'
         order by at desc limit 200`, [familyId]),
    }));
  }

  /** Null is no limit. The caller checks it is the owner asking. */
  async setMonthLimit(familyId: string, paise: number | null): Promise<void> {
    await this.#db.system((query) => query("update public.families set month_limit = $2 where id = $1", [familyId, paise]));
  }

  /** A payment page that was made for this but not used yet, if it still works for a few hours. */
  async openPayment(familyId: string, kind: "account" | "credits", paise: number): Promise<string | null> {
    const [row] = await this.#db.system((query) => query<{ url: string }>(
      `select url from public.payments where family_id = $1 and kind = $2 and paise = $3 and status = 'open' and at > now() - interval '20 hours'
       order by at desc limit 1`, [familyId, kind, paise]));
    return row?.url ?? null;
  }

  async addPayment(userId: string, familyId: string, id: string, kind: "account" | "credits", paise: number, page: { id: string; url: string }): Promise<void> {
    await this.#db.system((query) => query(
      "insert into public.payments (id, family_id, kind, paise, link_id, url, created_by) values ($1, $2, $3, $4, $5, $6, $7)", [id, familyId, kind, paise, page.id, page.url, userId]));
  }

  /** Payments nobody has heard back about: one page's, one family's, or everyone's from the last half hour. */
  openPayments(of: { linkId: string } | { familyId: string } | null): Promise<Payment[]> {
    const [where, values] = !of ? ["at > now() - interval '30 minutes'", []] : "linkId" in of ? ["link_id = $1", [of.linkId]] : ["family_id = $1", [of.familyId]];
    return this.#db.system((query) => query<Payment>(
      `select id, family_id as "familyId", link_id as "linkId", paise from public.payments where status = 'open' and ${where} order by at desc limit 20`, values));
  }

  async wasPaid(linkId: string): Promise<boolean> {
    return (await this.#db.system((query) => query("select 1 from public.payments where link_id = $1 and status = 'paid'", [linkId]))).length > 0;
  }

  /** Gives the family what they paid for, once, however often it is called. */
  async finishPayment(id: string, status: "paid" | "closed"): Promise<void> {
    await this.#db.system(async (query) => {
      const [payment] = await query<{ familyId: string; kind: string; paise: number }>(
        `update public.payments set status = $2, paid_at = case when $2 = 'paid' then now() end where id = $1 and status = 'open'
         returning family_id as "familyId", kind, paise`, [id, status]);
      if (!payment || status !== "paid") return;
      if (payment.kind === "account") await query("update public.families set paid_until = greatest(paid_until, now()) + interval '30 days' where id = $1", [payment.familyId]);
      else await query("insert into public.credit_entries (family_id, kind, paise, ref) values ($1, 'topup', $2, $3)", [payment.familyId, payment.paise, `payment:${id}`]);
    });
  }

  /** Takes credits for something that has been done. The family's row is locked, so two at once can't use the same credits. */
  async #charge(query: Query, familyId: string, paise: number, { kind, amount = null, listenerId = null, ref }: { kind: string; amount?: number | null; listenerId?: string | null; ref: string }): Promise<void> {
    if (!this.charging) return;
    await query("select 1 from public.families where id = $1 for update", [familyId]);
    const taken = chargeable(await walletOf(query, familyId), paise);
    if (taken > 0) await query(
      "insert into public.credit_entries (family_id, kind, paise, amount, listener_id, ref) values ($1, $2, $3, $4, $5, $6) on conflict (ref) do nothing",
      [familyId, kind, -taken, amount, listenerId, ref]);
  }

  async #chargeBulletin(query: Query, familyId: string, made: Array<{ id: string; language: string }>): Promise<void> {
    const languages = new Set(made.map((r) => r.language)).size;
    if (languages > 0) await this.#charge(query, familyId, languages * PRICES.bulletin, { kind: "bulletin", amount: languages, ref: `bulletin:${made[0]!.id}` });
  }

  /** Returns its number. */
  async raiseTicket(kind: string, email: string, message: string): Promise<number> {
    const [row] = await this.#db.system((query) => query<{ number: string }>(
      "insert into public.support_tickets (kind, email, message) values ($1, $2, $3) returning number", [kind, email, message]));
    return Number(row!.number);
  }

  /** Deletes the family, everything in it and all its files. The caller checks it is the owner asking. */
  async deleteFamily(userId: string, familyId: string): Promise<void> {
    // The files go first. If that fails partway, the family is still there and can be deleted again.
    for (const kind of KINDS) await this.#files.empty(`${familyId}/${kind}`);
    await this.#db.as(userId, (query) => query("delete from public.families where id = $1", [familyId]));
    // Anything saved while that was happening.
    for (const kind of KINDS) await this.#files.empty(`${familyId}/${kind}`);
  }

  /**
   * Notes what a request is about to cost. False means it would go over today's limit.
   * With no person, because they have left, it only counts towards the site's.
   */
  async spend(userId: string | null, paise: number, limits: { person: number; site: number }): Promise<boolean> {
    const [row] = await this.#db.system((query) =>
      query<{ ok: boolean }>("select app.spend($1, $2, $3, $4) as ok", [userId, paise, userId ? limits.person : limits.site, limits.site]));
    return row!.ok;
  }
}

const MESSAGES = 30;
const BULLETINS = 10;
/** One extra is asked for, to know if there are more. */
const pageOf = <T>(rows: T[], size: number): Page<T> => ({ items: rows.slice(0, size), more: rows.length > size });
/** Rows that come after the one with this id in a list that is newest first, or all of them if it is null. */
const OLDER = (table: string, row: string, id: string) => `(${id}::uuid is null or (${row}.at, ${row}.id) < (select x.at, x.id from public.${table} x where x.id = ${id} and x.family_id = ${row}.family_id))`;

async function messagesIn(query: Query, userId: string, familyId: string, before: string | null): Promise<Page<StoredMessage>> {
  return pageOf(await query<StoredMessage>(
    `select g.id, g.sender as "from", g.text, g.shown, g.voice, g.photo_type as photo, g.at, g.bulletin_id as "bulletinId", g.source,
            coalesce(m.user_id = $2 and g.source = 'web', false) as mine,
            case when g.bulletin_id is null then 'new' else coalesce((select n.status from public.news n where n.family_id = g.family_id and n.message_ids @> array[g.id]
              order by n.status = 'read' desc limit 1), 'skipped') end as status
     from public.messages g left join public.members m on m.id = g.member_id
     where g.family_id = $1 and ${OLDER("messages", "g", "$3")} order by g.at desc, g.id desc limit ${MESSAGES + 1}`, [familyId, userId, before]), MESSAGES);
}

async function bulletinsIn(query: Query, familyId: string, before: string | null): Promise<Page<Bulletin>> {
  return pageOf(await query<Bulletin>(
    `select b.id, b.at,
       (select coalesce(json_agg(json_build_object('id', v.id, 'language', v.language, 'script', v.script, 'listenerId', v.listener_id, 'listener', l.name)
                 order by not exists (select 1 from public.listeners s where s.family_id = b.family_id and s.language = v.language), v.language <> $2, v.language, l.created_at), '[]')
          from public.recordings v left join public.listeners l on l.id = v.listener_id where v.bulletin_id = b.id) as recordings,
       (select coalesce(json_agg(distinct l.language), '[]') from public.listeners l
          where l.family_id = b.family_id and exists (select 1 from public.recordings v where v.bulletin_id = b.id)
            and not exists (select 1 from public.recordings v where v.bulletin_id = b.id and ${THEIRS})) as missing,
       (select coalesce(json_agg(json_build_object('id', n.id, 'summary', n.summary, 'status', n.status, 'messages', cardinality(n.message_ids),
                 'canDecide', n.status <> 'read' and app.can_decide(n)) order by n.position), '[]')
          from public.news n where n.bulletin_id = b.id) as news,
       (select coalesce(json_agg(json_build_object('listenerId', l.id, 'name', coalesce(l.name, 'Someone'), 'at', c.at, 'status', c.status, 'byHand', c.by_hand) order by c.at), '[]')
          from public.calls c left join public.listeners l on l.id = c.listener_id where c.bulletin_id = b.id and c.status <> 'failed') as calls,
       (select coalesce(json_agg(json_build_object('id', r.id, 'at', r.at, 'text', r.text, 'english', r.english, 'language', r.language,
                 'from', coalesce(l.name, 'Someone'), 'forNames', r.for_names) order by r.at), '[]')
          from public.replies r join public.calls c on c.id = r.call_id left join public.listeners l on l.id = c.listener_id where c.bulletin_id = b.id) as replies
     from public.bulletins b where b.family_id = $1 and ${OLDER("bulletins", "b", "$3")} order by b.at desc, b.id desc limit ${BULLETINS + 1}`, [familyId, DEFAULT_LANGUAGE, before]), BULLETINS);
}

async function checkInsIn(query: Query, familyId: string, before: string | null): Promise<Page<CheckIn>> {
  return pageOf(await query<CheckIn>(
    `select c.id, l.id as "listenerId", coalesce(l.name, 'Someone') as name, c.at, c.status,
       (select coalesce(json_agg(json_build_object('id', r.id, 'at', r.at, 'text', r.text, 'english', r.english, 'language', r.language,
                 'from', coalesce(l.name, 'Someone'), 'forNames', r.for_names)), '[]') from public.replies r where r.call_id = c.id) as replies
     from public.calls c left join public.listeners l on l.id = c.listener_id
     where c.family_id = $1 and c.bulletin_id is null and c.status <> 'failed' and ${OLDER("calls", "c", "$2")} order by c.at desc, c.id desc limit ${BULLETINS + 1}`, [familyId, before]), BULLETINS);
}

/** The recordings `v` that can be played to listener `l`: their own, or the one for everyone in their language. */
const THEIRS = "v.language = l.language and (v.listener_id is null or v.listener_id = l.id)";

/** The newest answer is the one that counts. For a listener called `l`. */
const AGREED = `(select c.agreed from public.consents c where c.listener_id = l.id and c.kind = 'calls' order by c.number desc limit 1)`;

/** A recent bulletin that listener `l` hasn't been called about. $1 is now. */
const UNHEARD = `select 1 from public.bulletins b join public.recordings v on v.bulletin_id = b.id and ${THEIRS}
           where b.family_id = l.family_id and b.at > $1::timestamptz - interval '3 days'
             and not exists (select 1 from public.calls c where c.bulletin_id = b.id and c.listener_id = l.id)`;

/** It is one of listener `l`'s days, and their time, or up to this long before it. For a query where $1 is now, and $2 the clock in India. */
const DUE = (ahead = "0") => `l.auto_call and ${AGREED} and extract(isodow from $1::timestamptz at time zone 'Asia/Kolkata')::int = any (l.call_days)
         and $2::time - l.call_time between -interval '${ahead}' and interval '${LATE}'`;

/** The phone services are told to hang up long before this. */
const MOST_MINUTES = 10;

/** A call that is still going on has its first minute set aside. After ten minutes, it is taken to have ended without telling us. */
async function walletOf(query: Query, familyId: string): Promise<Wallet> {
  const [wallet] = await query<Wallet>(
    `select coalesce(sum(e.paise), 0)::int as credits,
            coalesce(-sum(e.paise) filter (where e.paise < 0 and e.at >= date_trunc('month', now() at time zone 'Asia/Kolkata') at time zone 'Asia/Kolkata'), 0)::int as used,
            f.month_limit as "monthLimit", f.paid_until as "paidUntil", f.paid_until > now() as open,
            (select count(*)::int * ${PRICES.minute} from public.calls c where c.family_id = f.id and c.status in ('placed', 'answered') and c.at > now() - interval '10 minutes'
               and not exists (select 1 from public.credit_entries x where x.ref = 'call:' || c.id)) as held
     from public.families f left join public.credit_entries e on e.family_id = f.id where f.id = $1 group by f.id`, [familyId]);
  if (!wallet) throw new Error("There is no such family");
  return wallet;
}

/** The names of the people a family's calls go to, as someone would say them. For a query where `w` is a link to someone's private chat. */
const LISTENERS = `coalesce((select case when count(*) > 3 then 'your grandparents' else string_agg(l.name, ' and ' order by l.created_at) end from public.listeners l where l.family_id = w.family_id having count(*) > 0), 'your family')`;
/** The owner of linked chat `w`, in each of their families, because it may send to another one by now. */
const SAME_PERSON = "(select s.id from public.members s join public.members t on t.user_id = s.user_id where t.id = w.member_id)";
/** WhatsApp closes the chat to us 24 hours after their last message. The spare minutes are for sending. */
const OPEN = (now: string) => `w.last_at > ${now}::timestamptz - interval '23 hours 50 minutes'`;

/** A message from another app, once its photo or voice note is understood. */
type Received = Incoming & { shown: string; voice: boolean; photo?: { bytes: Uint8Array; type: string } };

/** Something changed while a bulletin was being made. */
export class ChangedError extends Error {}

type Source = "export" | "telegram" | "instagram" | "whatsapp";

const hash = (code: string) => createHash("sha256").update(code.trim().toUpperCase()).digest("hex");

/** Each code works once. */
async function useCode(query: Query, code: string, kind: string): Promise<{ familyId: string; memberId: string } | null> {
  const [row] = await query<{ familyId: string; memberId: string }>(
    `delete from public.link_codes where code_hash = $1 and kind = $2 and expires_at > now() returning family_id as "familyId", member_id as "memberId"`, [hash(code), kind]);
  return row ?? null;
}

/** Saves messages from another app, skipping any already there. Returns how many were new. */
async function receive(query: Query, familyId: string, memberId: string | null, source: Source, messages: Incoming[]): Promise<number> {
  const rows = await query(
    `insert into public.messages (family_id, member_id, source, external_id, sender, text, shown, at)
     select $1, $2, $3, m."externalId", m."from", m.text, m.text, m.at
     from jsonb_to_recordset($4::jsonb) as m ("externalId" text, "from" text, text text, at timestamptz)
     on conflict (source, external_id) do nothing returning id`, [familyId, memberId, source, JSON.stringify(messages)]);
  return rows.length;
}

const KINDS = ["photo", "bulletin", "reply"] as const;
/** Ids come from saved rows, so a request can never choose a path. */
const path = (familyId: string, kind: (typeof KINDS)[number], id: string) => `${familyId}/${kind}/${id}`;
