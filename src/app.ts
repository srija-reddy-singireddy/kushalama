import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { type Auth, AuthError, newVerifier, type Person, type Session } from "./auth.ts";
import { inBatches } from "./batches.ts";
import { PRICES, UNPAID } from "./billing.ts";
import { type CallRules, isQuiet, replyFor } from "./calling.ts";
import { parseChatExport } from "./chat-export.ts";
import { filterNews } from "./filter.ts";
import { telegramBot } from "./groups.ts";
import type { Instagram } from "./instagram.ts";
import { newMessages } from "./incoming.ts";
import { judgeDoor, madeUpListener, MOST_JUDGES } from "./judges.ts";
import { LANGUAGES } from "./languages.ts";
import { logError } from "./log.ts";
import { type CallLinks, type CallService, EMPTY_XML } from "./phone.ts";
import type { Razorpay } from "./razorpay.ts";
import { reelBox } from "./reel-box.ts";
import type { WatchReel } from "./reels.ts";
import { type Sarvam, SpendingLimitError } from "./sarvam.ts";
import { writeScripts } from "./script.ts";
import type { Voice } from "./settings.ts";
import { type Call, type CallRefusal, ChangedError, type Family, type ListenerDetails, type Store } from "./store.ts";
import type { NewsItem } from "./types.ts";
import type { Telegram, TelegramUpdate } from "./telegram.ts";
import { hearVoice, understandPhoto } from "./understand.ts";
import type { WhatsApp } from "./whatsapp.ts";
import { whatsappBox } from "./whatsapp-box.ts";

export interface AppOptions {
  sarvam: Sarvam;
  store: Store;
  auth: Auth;
  /** Leave out to run without calling. */
  phone?: CallService;
  callRules: CallRules;
  /** Leave out to run without the Telegram bot. */
  telegram?: Telegram;
  /** Leave out to run without Instagram. */
  instagram?: { api: Instagram; watch: WatchReel };
  /** Leave out to run without texting on WhatsApp. */
  whatsapp?: WhatsApp;
  /** Whether Meta lets us answer on WhatsApp, which takes a verified business. Until then the page says that it can't. */
  whatsappAnswers?: boolean;
  /** Whether the phone plan can record replies. Until then the page shows made-up examples, and says so. */
  repliesRecorded?: boolean;
  /** Whether anyone may sign in as a hackathon judge, in accounts made only for that. */
  judgeLogin?: boolean;
  /** A recording of the parts that can't be shown live yet. */
  demoVideo?: string;
  /** Leave out to run without taking payments. */
  payments?: Razorpay;
  /** How one family's bulletins open, and the voice that reads them. */
  voiceFor: (familyId: string) => Voice;
  /** Signs the links given to the phone service. */
  secret: string;
  /** Public https address of this server. */
  publicUrl: string;
  /** The most Sarvam credit that can be used in a day, in paise. */
  limits: { person: number; site: number };
  now?: () => Date;
  /** The website's front page, and the page for families. */
  pages: { site: string; app: string; privacy: string; support: string };
  /** Files anyone may see, such as the logo, by path. */
  assets: Map<string, { body: Uint8Array<ArrayBuffer>; type: string }>;
}

const MAX_BYTES = 9 * 1024 * 1024;
const REFRESH_DAYS = 60;
const ID = "[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}";

class UserError extends Error {
  readonly status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

const notFound = () => new UserError("Not found", 404);

const same = (a: string, b: string) => {
  const [x, y] = [a, b].map((s) => createHmac("sha256", "compare").update(s).digest());
  return timingSafeEqual(x!, y!);
};

/** Slows down guessing. Kept in memory, because it only has to outlast someone trying many codes. */
function tries(max: number, minutes: number) {
  const seen = new Map<string, { count: number; until: number }>();
  return (key: string) => {
    const now = Date.now();
    if (seen.size > 5_000) for (const [k, v] of seen) if (v.until < now) seen.delete(k);
    const entry = seen.get(key);
    if (!entry || entry.until < now) seen.set(key, { count: 1, until: now + minutes * 60_000 });
    else if (++entry.count > max) throw new UserError("Too many tries. Wait a few minutes and try again.", 429);
  };
}

const REFUSALS: Record<CallRefusal, string> = {
  "not agreed": "They haven't agreed to be called.",
  abroad: "Only Indian numbers can be called for now.",
  testing: "For now, only phones on our own list can be called.",
  quiet: "It's too late or too early to call. Calls go out from 9 AM to 9 PM, India time.",
  "no recording": "This bulletin isn't in their language yet. Add it in Bulletins first.",
  "too soon": "They were called in the last two minutes. Wait a little first.",
  "too many": "That's all the calls for today. You can call again tomorrow.",
  "site full": "Kushalama has made all the calls it can today. You can call again tomorrow.",
  ...UNPAID,
};

export interface App {
  /** `visitor` is the address the request came from, for slowing down guessing. */
  fetch: (request: Request, visitor?: string) => Promise<Response>;
  /** Calls everyone whose usual time has come. Run it every minute. */
  callDue: () => Promise<void>;
  /** Asks for news on WhatsApp and Telegram, for everyone whose chosen time has come. Run it every minute. */
  askDue: () => Promise<void>;
  /** Looks for payments that have gone through, for people who closed the page early. Run it every minute. */
  payDue: () => Promise<void>;
  /** Something that happened in a Telegram group. */
  onTelegram: (update: TelegramUpdate) => Promise<void>;
}

export function createApp(options: AppOptions): App {
  const { sarvam, store, auth, phone, telegram, instagram, whatsapp, whatsappAnswers = false, repliesRecorded = false, judgeLogin = false, demoVideo, payments, voiceFor, callRules, secret, publicUrl, limits, pages, assets, now = () => new Date() } = options;
  const origin = new URL(publicUrl).origin;
  const secure = origin.startsWith("https:");

  const sign = (id: string) => createHmac("sha256", secret).update(id).digest("hex");
  const links = (id: string) => Object.fromEntries(["answer", "audio", "recorded", "empty", "ended"].map((action) =>
    [action, `${publicUrl}/call/${id}/${sign(id)}/${action}`])) as unknown as CallLinks;
  /** Sarvam, with every paid request counted towards this person's day and the site's, or only the site's if they have left. */
  const sarvamFor = (userId: string | null) => sarvam.limited((paise) => store.spend(userId, paise, limits));

  // ---- Signing in. The tokens stay in cookies that scripts on the page can't read. ----

  const cookie = (name: string, value: string, seconds: number) =>
    `${name}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${seconds}${secure ? "; Secure" : ""}`;
  const readCookie = (request: Request, name: string) =>
    new RegExp(`(?:^|;\\s*)${name}=([^;]+)`).exec(request.headers.get("cookie") ?? "")?.[1];
  const sessionCookies = (session: Session) => [
    cookie("access", session.access, Math.max(session.lasts - 60, 1)),
    cookie("refresh", session.refresh, REFRESH_DAYS * 86_400),
  ];
  const noCookies = [cookie("access", "", 0), cookie("refresh", "", 0)];

  // A refresh token works once, and one page can send several requests together, so they share the answer.
  const refreshing = new Map<string, Promise<Session | null>>();
  function refreshOnce(token: string) {
    let result = refreshing.get(token);
    if (!result) {
      result = auth.refresh(token);
      refreshing.set(token, result);
      result.catch(() => {}).finally(() => setTimeout(() => refreshing.delete(token), 10_000).unref());
    }
    return result;
  }

  const known = new Map<string, { person: Person; until: number }>();
  async function whoHas(access: string): Promise<Person | null> {
    const hit = known.get(access);
    if (hit && hit.until > Date.now()) return hit.person;
    known.delete(access);
    const person = await auth.user(access);
    if (person) {
      if (known.size > 1_000) known.clear();
      known.set(access, { person, until: Date.now() + 60_000 });
    }
    return person;
  }

  /** The signed-in person, and any new cookies to send back. */
  async function signedIn(request: Request, cookies: string[]): Promise<Person | null> {
    const access = readCookie(request, "access");
    const user = access && (await whoHas(access));
    if (user) return user;
    const refresh = readCookie(request, "refresh");
    const session = refresh && (await refreshOnce(refresh));
    if (!session) return null;
    cookies.push(...sessionCookies(session));
    return whoHas(session.access);
  }

  async function begin(session: Session, cookies: string[]) {
    const user = await auth.user(session.access);
    if (!user) throw new UserError("Signing in didn't work. Try again.", 401);
    await store.welcome(user.id);
    cookies.push(...sessionCookies(session));
  }

  // Many homes can share one address on a mobile network, so an address gets more tries than an email.
  const codeSent = { visitor: tries(10, 15), email: tries(5, 15), site: tries(60, 60) };
  const codeTried = { visitor: tries(30, 15), email: tries(8, 15) };
  const familyTried = tries(10, 60);
  // Judges may all be in one room, behind one address.
  const judgeTried = { visitor: tries(40, 15), site: tries(120, 15) };
  const enterAsJudge = judgeDoor(auth, store);

  async function judgeSignIn(request: Request, cookies: string[], visitor: string): Promise<Response> {
    if (!judgeLogin) throw notFound();
    judgeTried.visitor(visitor);
    judgeTried.site("all");
    const which = String((await request.formData()).get("judge") ?? "");
    const session = which === "new" || /^[1-9]\d?$/.test(which) ? await enterAsJudge(which === "new" ? "new" : Number(which)) : null;
    if (!session) throw new UserError("That judge account couldn't be opened. Choose one from the list.", 409);
    cookies.push(...sessionCookies(session));
    return Response.json({ ok: true });
  }

  async function signIn(request: Request, action: string, cookies: string[], visitor: string): Promise<Response> {
    if (action === "out") {
      const access = readCookie(request, "access");
      if (access) {
        known.delete(access);
        await auth.signOut(access).catch(logError);
      }
      cookies.push(...noCookies);
      return Response.json({ ok: true });
    }
    if (!(await auth.ways()).email) throw new UserError("Sign in with Google instead.", 403);
    const form = await request.formData();
    const email = String(form.get("email") ?? "").trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) throw new UserError("Check the email address.");
    if (action === "code") {
      codeSent.visitor(visitor);
      codeSent.email(email);
      codeSent.site("all");
      await auth.sendCode(email).catch((error) => {
        logError(error);
        if (error instanceof AuthError && error.status === 429) throw new UserError("Wait a minute before asking for another code.", 429);
        throw new UserError("The code couldn't be sent. Check the address, or try again later.", 502);
      });
      return Response.json({ ok: true });
    }
    codeTried.visitor(visitor);
    codeTried.email(email);
    const code = String(form.get("code") ?? "").replace(/\s/g, "");
    const session = /^\d{6,10}$/.test(code) ? await auth.checkCode(email, code) : null;
    if (!session) throw new UserError("That code is wrong or too old. Check it, or ask for a new one.", 401);
    await begin(session, cookies);
    return Response.json({ ok: true });
  }

  async function google(request: Request, cookies: string[]): Promise<Response> {
    const url = new URL(request.url);
    const home = (problem = "") => new Response(null, { status: 303, headers: { location: `/app${problem}` } });
    if (url.pathname === "/auth/google") {
      if (!(await auth.ways()).google) throw notFound();
      const { verifier, challenge } = newVerifier();
      cookies.push(cookie("verifier", verifier, 600));
      return new Response(null, { status: 303, headers: { location: auth.googleUrl(`${publicUrl}/auth/callback`, challenge) } });
    }
    const code = url.searchParams.get("code");
    const verifier = readCookie(request, "verifier");
    cookies.push(cookie("verifier", "", 0));
    const session = code && verifier ? await auth.finishGoogle(code, verifier, `${publicUrl}/auth/callback`) : null;
    if (!session) return home("?signin=failed");
    await begin(session, cookies);
    return home();
  }

  // ---- Messages and bulletins ----

  async function addMessage(userId: string, family: Family, form: FormData) {
    const sarvam = sarvamFor(userId);
    const typed = String(form.get("text") ?? "").trim().slice(0, 4000);
    const photo = form.get("photo");
    const voice = form.get("voice");

    const parts = typed ? [typed] : [];
    const shown = [...parts];
    let saved: { bytes: Uint8Array; type: string } | undefined;
    if (photo instanceof File && photo.size > 0) {
      if (!/^image\/(jpeg|png|webp)$/.test(photo.type)) throw new UserError("Send the photo as a JPEG, PNG or WebP.");
      const [language] = await store.languages(userId, family.id);
      parts.push(`[Photo: ${await understandPhoto(sarvam, photo, language!)}]`);
      saved = { bytes: new Uint8Array(await photo.arrayBuffer()), type: photo.type };
    }
    const spoken = voice instanceof File && voice.size > 0;
    if (spoken) {
      const text = await hearVoice(sarvam, voice);
      if (!text) throw new UserError("We couldn't hear any words in that voice note. Try recording it again.");
      parts.push(text);
      shown.push(text);
    }
    if (parts.length === 0) throw new UserError("Write a message, or add a photo or voice note.");

    const message = {
      id: randomUUID(), memberId: family.me.id, from: family.me.name,
      text: parts.join("\n").slice(0, 12_000), shown: shown.join("\n"), voice: spoken, ...(saved ? { photo: saved } : {}),
    };
    await store.addMessage(userId, family.id, message);
    return { id: message.id, text: message.text, shown: message.shown };
  }

  /** The browser has already taken the text out of the file, so photos and videos never get here. */
  async function readExport(userId: string, family: Family, form: FormData) {
    const chat = form.get("chat");
    const zone = Number(form.get("zone"));
    if (!(chat instanceof File) || !Number.isInteger(zone) || Math.abs(zone) > 900) throw new UserError("Choose the file WhatsApp made.");
    return importChat(userId, family.id, await chat.text(), zone);
  }

  /** `zone` is how many minutes the phone that made the export is behind UTC. */
  async function importChat(userId: string, familyId: string, chat: string, zone: number) {
    const messages = parseChatExport(chat, Date.now() - zone * 60_000);
    if (messages.length === 0) throw new UserError("There are no messages we can read in that file. Export the chat from WhatsApp again.");
    const { recent, leftOut } = newMessages(messages, familyId, await store.readUntil(userId, familyId), zone);
    const newest = Math.min(Date.now(), Math.max(...messages.map((m) => m.at)) + zone * 60_000);
    const added = await store.saveExport(userId, familyId, recent, new Date(newest));
    if (added === null) throw new UserError("Only the family reporter can upload the chat.", 403);
    return { added, leftOut };
  }

  async function changeReporter(userId: string, family: Family, form: FormData) {
    const [member, days] = [String(form.get("member")), Number(form.get("days") || 0)];
    if (!new RegExp(`^${ID}$`).test(member) || ![0, 1, 3, 7, 14].includes(days)) throw new UserError("Choose one of the options in the list.");
    if (!(await store.setReporter(userId, family.id, member, days || null))) {
      throw new UserError("Only the family reporter, or the person who created the family, can change this.", 403);
    }
    return { ok: true };
  }

  /** One script for each language, and one more for each listener who has something meant only for them. */
  async function writeForListeners(sarvam: Sarvam, userId: string, family: Family, news: Array<NewsItem & { id?: string }>, only?: string[]) {
    const everyone = (await store.people(userId, family.id)).listeners;
    const listeners = only ? everyone.filter((l) => only.includes(l.id)) : everyone;
    const forAll = news.filter((n) => !n.listenerId);
    const chosen = listeners.filter((l) => news.some((n) => n.listenerId === l.id));
    const others = listeners.filter((l) => !chosen.includes(l)).map((l) => l.language);
    const languages = listeners.length > 0 ? [...new Set(others)] : await store.languages(userId, family.id);
    const versions = [
      ...(languages.length > 0 ? [{ listenerId: null, languages, news: forAll }] : []),
      // Theirs goes after the biggest news, and before what might not fit.
      ...chosen.map((l) => ({ listenerId: l.id, languages: [l.language], news: [...forAll.slice(0, 3), ...news.filter((n) => n.listenerId === l.id), ...forAll.slice(3)] })),
    ].filter((v) => v.news.length > 0);
    const written = [];
    for (const { listenerId, languages, news } of versions) {
      const { scripts, ...rest } = await writeScripts(sarvam, news, languages, voiceFor(family.id).options);
      written.push({ ...rest, scripts: scripts.map((s) => ({ ...s, listenerId })) });
    }
    const [read, unsaid] = [new Set(written.flatMap((w) => w.read)), new Set(written.flatMap((w) => w.unsaid))];
    return {
      scripts: written.flatMap((w) => w.scripts), read: news.filter((n) => read.has(n)),
      unsaid: news.filter((n) => !read.has(n) && unsaid.has(n)), later: news.filter((n) => !read.has(n) && !unsaid.has(n)),
    };
  }

  /** Stops before anything is made, if the family can't pay for this many languages. */
  async function afford(familyId: string, languages: number) {
    const problem = await store.mayUse(familyId, languages * PRICES.bulletin);
    if (problem) throw new UserError(UNPAID[problem], 402);
  }

  async function makeBulletin(userId: string, family: Family) {
    const sarvam = sarvamFor(userId);
    if (!(await store.startMaking(family.id))) throw new UserError("A bulletin is already being made.", 409);
    try {
      const [waiting, approved] = [await store.waiting(userId, family.id), await store.approved(userId, family.id)];
      if (waiting.length + approved.length === 0) throw new UserError("There are no new messages yet.");
      await afford(family.id, (await store.languages(userId, family.id)).length);
      const found = await filterNews(sarvam, waiting.filter((m) => !m.summary));
      const described = waiting.flatMap(({ id, summary, listenerId }) => (summary ? [{ messageIds: [id], summary, listenerId }] : []));
      const { scripts, read, later, unsaid } = await writeForListeners(sarvam, userId, family, [...approved, ...found.news, ...described]);
      const recordings = await inBatches(scripts, 3, async (s) => ({ ...s, audio: await voiceFor(family.id).speak(sarvam, s.script, s.language) }));
      const id = await store.saveBulletin(userId, family.id, waiting, { read, later, held: [...unsaid, ...found.held] }, recordings);
      return { id };
    } catch (error) {
      if (error instanceof ChangedError) throw new UserError("Someone changed or deleted news while this was being made. Make it again.", 409);
      throw error;
    } finally {
      await store.stopMaking(family.id);
    }
  }

  /** Records a bulletin again for anyone who was added, or changed language, after it was made. */
  async function addLanguages(userId: string, family: Family, bulletinId: string) {
    const sarvam = sarvamFor(userId);
    if (!(await store.startMaking(family.id))) throw new UserError("A bulletin is already being made.", 409);
    try {
      const { news, without } = await store.readOut(userId, family.id, bulletinId);
      if (news.length === 0 || without.length === 0) throw new UserError("This bulletin is already in everyone's language.", 409);
      await afford(family.id, 1);
      const { scripts, read } = await writeForListeners(sarvam, userId, family, news, without);
      if (scripts.length === 0) throw new UserError("This news couldn't be put into their language safely. You could tell them yourself.", 409);
      await afford(family.id, new Set(scripts.map((s) => s.language)).size);
      const recordings = await inBatches(scripts, 3, async (s) => ({ ...s, audio: await voiceFor(family.id).speak(sarvam, s.script, s.language) }));
      await store.addRecordings(family.id, bulletinId, read.map((n) => n.id!), recordings);
      return { leftOut: news.filter((n) => !n.listenerId || without.includes(n.listenerId)).length - read.length };
    } catch (error) {
      if (error instanceof ChangedError) throw new UserError("Someone deleted news while this was being made. Try again.", 409);
      throw error;
    } finally {
      await store.stopMaking(family.id);
    }
  }

  // ---- People ----

  function listenerFrom(form: FormData): ListenerDetails {
    const name = nameFrom(form, "name", "Add their name.");
    let phone = String(form.get("phone") ?? "").replace(/[\s().-]/g, "");
    if (/^0?[6-9]\d{9}$/.test(phone)) phone = `+91${phone.slice(-10)}`;
    if (!/^\+\d{8,15}$/.test(phone)) throw new UserError("Check the phone number. For India, type the 10 digits. For anywhere else, start with + and the country code.");
    const language = String(form.get("language") ?? "te-IN");
    if (!Object.hasOwn(LANGUAGES, language)) throw new UserError("Choose one of the languages in the list.");
    const callTime = String(form.get("callTime") ?? "");
    if (!/^(09|1\d|20):[0-5]\d$/.test(callTime)) throw new UserError("Choose a time from 9 in the morning until just before 9 at night.");
    const days = [...new Set(form.getAll("day").map(Number))].sort();
    if (days.some((day) => ![1, 2, 3, 4, 5, 6, 7].includes(day))) throw new UserError("Choose the days again.");
    const autoCall = days.length > 0 || form.get("autoCall") === "yes";
    return { name, phone, language, callTime, autoCall, callDays: days.length > 0 ? days : [1, 2, 3, 4, 5, 6, 7], checkIn: autoCall && form.get("checkIn") === "yes", agreed: form.get("agreed") === "yes" };
  }

  const ownerOnly = (family: Family) => {
    if (family.me.role !== "owner") throw new UserError("Only the person who created the family can do that.", 403);
  };

  /** What someone typed about a grandparent, or the made-up kind if a judge typed it. */
  const listenerIn = async (request: Request, family: Family) => {
    const details = listenerFrom(await request.formData());
    return (await store.isJudgeFamily(family.id)) ? madeUpListener(details) : details;
  };

  async function managePeople(request: Request, user: string, family: Family, rest: string): Promise<Response | null> {
    const key = `${request.method} ${rest}`;
    if (key === "GET people") return Response.json(await store.people(user, family.id));
    if (key === "POST code") {
      ownerOnly(family);
      return Response.json({ joinCode: await store.newJoinCode(user, family.id) });
    }
    if (key === "POST delete") {
      ownerOnly(family);
      if (await store.judgeNumber(user)) throw new UserError("Judge accounts can't be deleted.", 403);
      const typed = String((await request.formData()).get("name") ?? "").trim();
      if (typed !== family.name) throw new UserError("Type the family's name exactly as it's shown.");
      await store.deleteFamily(user, family.id);
      return Response.json({ ok: true });
    }
    if (key === "POST listeners") {
      ownerOnly(family);
      await store.saveListener(user, family.id, await listenerIn(request, family));
      return Response.json({ ok: true }, { status: 201 });
    }
    const [, method, kind, id = ""] = new RegExp(`^(POST|DELETE) (listeners|members)/(${ID})$`).exec(key) ?? [];
    if (kind === "listeners") {
      ownerOnly(family);
      const done = method === "POST"
        ? await store.saveListener(user, family.id, await listenerIn(request, family), id)
        : await store.removeListener(user, family.id, id);
      if (!done) throw notFound();
      return Response.json({ ok: true });
    }
    if (kind === "members" && method === "DELETE") {
      if (id !== family.me.id) ownerOnly(family);
      if (!(await store.removeMember(user, family.id, id))) throw new UserError("The person who created the family can't leave it. Delete the family instead.", 409);
      return Response.json({ ok: true });
    }
    return null;
  }

  async function manageLinks(request: Request, user: string, family: Family, rest: string): Promise<Response | null> {
    if (request.method === "POST" && rest === "telegram") {
      if (!telegram?.username) throw new UserError("Telegram isn't switched on here yet.", 503);
      const code = await store.newLinkCode(family.id, family.me.id, "telegram");
      return Response.json({ url: `https://t.me/${telegram.username}?startgroup=${code}` });
    }
    if (request.method === "POST" && rest === "telegram/chat") {
      if (!telegram?.username) throw new UserError("Telegram isn't switched on here yet.", 503);
      return Response.json({ url: `https://t.me/${telegram.username}?start=${await store.newLinkCode(family.id, family.me.id, "telegram-chat")}` });
    }
    if (request.method === "POST" && (rest === "telegram/here" || rest === "whatsapp/here")) {
      if (!(await store.moveChat(rest === "telegram/here" ? "telegram" : "whatsapp", null, family.me.id))) throw new UserError("Connect your chat first.", 409);
      return Response.json({ ok: true });
    }
    if (request.method === "DELETE" && rest === "telegram/chat") {
      await store.unlinkTelegram(family.me.id);
      return Response.json({ ok: true });
    }
    if (request.method === "POST" && rest === "instagram") {
      if (!instagram) throw new UserError("Instagram isn't switched on here yet.", 503);
      return Response.json({ code: await store.newLinkCode(family.id, family.me.id, "instagram"), account: instagram.api.username });
    }
    if (request.method === "DELETE" && rest === "instagram") {
      await store.unlinkInstagram(family.me.id);
      return Response.json({ ok: true });
    }
    if (request.method === "POST" && rest === "whatsapp") {
      if (!whatsapp) throw new UserError("WhatsApp messages aren't switched on here yet.", 503);
      return Response.json({ url: whatsapp.link(`Join kushalama ${await store.newLinkCode(family.id, family.me.id, "whatsapp")}`) });
    }
    if (request.method === "POST" && (rest === "whatsapp/ask" || rest === "telegram/ask")) {
      const time = String((await request.formData()).get("time") ?? "");
      if (time && !/^(09|1\d|20):(00|30)$/.test(time)) throw new UserError("Choose one of the times in the list.");
      const [app, name] = rest === "whatsapp/ask" ? ["whatsapp", "WhatsApp"] as const : ["telegram", "Telegram"] as const;
      if (!(await store.setQuestionTime(app, family.me.id, time || null))) throw new UserError(`Connect ${name} first.`, 409);
      return Response.json({ ok: true });
    }
    if (request.method === "DELETE" && rest === "whatsapp") {
      await store.unlinkWhatsApp(family.me.id);
      return Response.json({ ok: true });
    }
    const id = request.method === "DELETE" && new RegExp(`^telegram/(${ID})$`).exec(rest)?.[1];
    if (!id) return null;
    const group = (await store.chat(user, family.id)).groups.find((g) => g.id === id);
    if (!group) throw notFound();
    if (!group.canRemove) throw new UserError("Only the person who connected it, or who created the family, can do that.", 403);
    const chatId = await store.forgetGroup(id);
    if (chatId) await telegram?.leave(chatId).catch(logError);
    return Response.json({ ok: true });
  }

  // ---- Paying. Razorpay's own page takes the money, and we ask Razorpay whether it went through. ----

  const paid = tries(12, 60);

  async function settle(of: Parameters<Store["openPayments"]>[0]) {
    for (const payment of payments ? await store.openPayments(of) : []) {
      const status = await payments!.status(payment.linkId, payment.paise);
      if (status !== "open") await store.finishPayment(payment.id, status);
    }
  }

  async function manageBilling(request: Request, user: string, family: Family, rest: string): Promise<Response | null> {
    const key = `${request.method} ${rest}`;
    if (key === "GET billing") {
      await settle({ familyId: family.id }).catch(logError);
      return Response.json(await store.billing(user, family.id));
    }
    if (key === "POST billing/pay") {
      if (!store.charging) throw new UserError("Free during the hackathon. Plans coming soon.", 409);
      if (!payments) throw new UserError("Payments aren't connected yet.", 503);
      const what = String((await request.formData()).get("what") ?? "");
      const paise = what === "account" ? PRICES.account : PRICES.topUps.find((amount) => String(amount) === what);
      if (!paise) throw new UserError("Choose one of the amounts.");
      paid(user);
      // One that was just paid must not be offered again.
      await settle({ familyId: family.id });
      const kind = what === "account" ? "account" : "credits";
      const ready = await store.openPayment(family.id, kind, paise);
      if (ready) return Response.json({ url: ready });
      const id = randomUUID();
      const page = await payments.page({
        paise, reference: id, back: `${publicUrl}/billing/paid`, now: now(),
        about: kind === "account" ? "Kushalama account for 30 days" : "Kushalama credits",
      }).catch((error) => {
        logError(error);
        throw new UserError("The payment page couldn't be opened. Try again in a minute.", 502);
      });
      await store.addPayment(user, family.id, id, kind, paise, page);
      return Response.json({ url: page.url }, { status: 201 });
    }
    if (key === "POST billing/limit") {
      ownerOnly(family);
      const typed = String((await request.formData()).get("rupees") ?? "").trim();
      if (typed && !/^[1-9]\d{0,4}$/.test(typed)) throw new UserError("Type the limit in whole rupees, or leave it empty for no limit.");
      await store.setMonthLimit(family.id, typed ? Number(typed) * 100 : null);
      return Response.json({ ok: true });
    }
    return null;
  }

  /** Where Razorpay sends people back to. What the address says isn't trusted, only which payment to ask about. */
  async function backFromPaying(request: Request): Promise<Response> {
    const linkId = new URL(request.url).searchParams.get("razorpay_payment_link_id") ?? "";
    await settle({ linkId }).catch(logError);
    return new Response(null, { status: 303, headers: { location: `/app?paid=${(await store.wasPaid(linkId)) ? "done" : "waiting"}` } });
  }

  // ---- Calls. Off until a phone service is passed in. ----

  /** The question a check-in call asks, in a stock voice. */
  const question = (language: string) => {
    const script = LANGUAGES[language]!.checkIn;
    return store.checkInAudio(language, script, () => voiceFor("").speak(sarvamFor(null), script, language));
  };

  /** Without a bulletin, it is a check-in call. */
  async function placeCall(userId: string | null, familyId: string, bulletinId: string | null, listenerId: string, byHand: boolean, language?: string) {
    if (!phone) throw new UserError("Calling isn't switched on here yet.", 503);
    const call = await store.startCall(userId, familyId, bulletinId, listenerId, callRules, now(), byHand);
    if (typeof call === "string") throw new UserError(REFUSALS[call], 409);
    try {
      // Ready before it rings, so nobody picks up to silence.
      if (language) await question(language);
      await phone.call(call.phone, links(call.id));
    } catch (error) {
      await store.callStatus(call.id, "failed");
      throw error;
    }
  }

  /** Makes the bulletin for calls that are coming up, so nobody has to press anything. */
  async function makeDue() {
    for (const { familyId, userId } of await store.dueBulletins(now(), callRules.onlyTo)) {
      const family = (await store.families(userId)).find((f) => f.id === familyId);
      if (family) await makeBulletin(userId, family).catch((error) => { if (!(error instanceof UserError || error instanceof SpendingLimitError)) logError(error); });
    }
  }

  // Making a bulletin takes longer than a minute sometimes. Until it is done, nobody must be told there is no news.
  let busyCalling = false;
  async function callDue() {
    if (!phone || busyCalling) return;
    busyCalling = true;
    try {
      await makeDue();
      await ringDue();
    } finally { busyCalling = false; }
  }

  async function ringDue() {
    if (isQuiet(now())) return;
    // One family's problem must not stop the next family's call.
    const quietly = (call: Promise<void>) => call.catch((error) => { if (!(error instanceof UserError)) logError(error); });
    for (const due of await store.dueCalls(now())) await quietly(placeCall(due.userId, due.familyId, due.bulletinId, due.listenerId, false));
    for (const due of await store.dueCheckIns(now())) await quietly(placeCall(null, due.familyId, null, due.listenerId, false, due.language));
  }

  async function askDue() {
    if (isQuiet(now())) return;
    for (const { chatId, listeners } of telegram?.username ? await store.dueTelegramQuestions(now()) : []) {
      await telegram!.say(chatId, `Any news for ${listeners} today? Send a text, a photo or a voice note. Send /quiet to end these.`).catch(logError);
    }
    if (!whatsapp) return;
    for (const { listeners, open, ...person } of await store.dueQuestions(now(), whatsapp.canAskAnytime)) {
      await (open
        ? whatsapp.say(person, `Any news for ${listeners} today? Send a text, a photo or a voice note. Send STOP to end these.`)
        : whatsapp.askForNews(person, listeners)).catch(logError);
    }
  }

  async function saveReply(call: Call, form: FormData) {
    const url = phone?.recordingUrl(form);
    if (!url || !phone || call.replied) return;
    const audio = await phone.downloadRecording(url);
    const heard = sarvamFor(call.placedBy);
    // The voice matters more than the words on screen, so a failed transcript doesn't lose the reply.
    const { text, language: spoken } = await heard.transcribe(new Blob([audio], { type: "audio/mpeg" }), "reply.mp3")
      .catch((error) => (logError(error), { text: "", language: "" }));
    // They may answer in another language. If it can't be told which, it is most likely their own.
    const language = spoken === "en-IN" || Object.hasOwn(LANGUAGES, spoken) ? spoken : call.language;
    const english = text && language !== "en-IN" && (await heard.toEnglish(text, language).catch((error) => (logError(error), "")));
    const { sharers, members, listener } = await store.namesFor(call);
    const forNames = replyFor(english || (language === "en-IN" ? text : ""), sharers, members);
    await store.saveReply(call, audio, { text, english: english || "", language, forNames });
    // Families who shared their news in a group or a private chat hear the answer there too.
    for (const chatId of telegram ? [...await store.groupsHeard(call), ...await store.telegramHeard(call)] : []) {
      await telegram!.sendVoice(chatId, audio, [`${listener}'s reply${forNames.length > 0 ? `, for ${forNames.join(", ")}` : ""}`, english && `Automatic English translation: ${english}`]
        .filter(Boolean).join("\n")).catch(logError);
    }
    for (const person of whatsapp ? await store.whatsappHeard(call, now()) : []) {
      await (async () => {
        await whatsapp!.say(person, [`${listener} replied${forNames.length > 0 ? `, for ${forNames.join(", ")}` : ""}:`, english && `"${english}"\n(Automatic English translation)`].filter(Boolean).join("\n"));
        await whatsapp!.sendAudio(person, audio);
      })().catch(logError);
    }
  }

  /** Links used by the phone service. The signature is the only way in. */
  async function callHook(request: Request, id: string, signature: string, action: string): Promise<Response> {
    const call = same(signature, sign(id)) ? await store.call(id) : null;
    if (!call) throw notFound();
    if (action === "audio" && request.method === "GET") return audio(await (call.recordingId ? store.callAudio(call.familyId, call.recordingId) : question(call.language)));
    if (request.method !== "POST" || !phone) throw notFound();
    const xml = { "content-type": "application/xml; charset=utf-8" };
    if (action === "answer") {
      await store.callStatus(id, "answered");
      return new Response(phone.answer(links(id)), { headers: xml });
    }
    if (action === "ended") await store.callEnded(id, phone.seconds(await request.formData().catch(() => new FormData())));
    if (action === "recorded") await saveReply(call, await request.formData());
    return new Response(EMPTY_XML, { headers: xml });
  }

  const onReel = instagram && reelBox(instagram.api, instagram.watch, store, sarvamFor, tries(8, 15));

  /** Anyone can send a wrong signature, so each is only logged once. */
  const warned = new Set<string>();
  function badSignature(setting: string): never {
    if (!warned.has(setting)) console.warn(`Turned away a message with the wrong signature. If it was a real one, check ${setting}.`);
    warned.add(setting);
    throw notFound();
  }

  /** Meta checks this address once, then sends each direct message here, signed. */
  async function instagramHook(request: Request): Promise<Response> {
    if (!instagram || !onReel) throw notFound();
    if (request.method === "GET") {
      const answer = instagram.api.challenge(new URL(request.url).searchParams);
      if (answer === null) throw notFound();
      return new Response(answer, { headers: { "content-type": "text/plain" } });
    }
    const messages = request.method === "POST" && instagram.api.open(new Uint8Array(await request.arrayBuffer()), request.headers.get("x-hub-signature-256") ?? "");
    if (!messages) return badSignature("INSTAGRAM_APP_SECRET");
    // Watching a reel takes longer than Meta waits, so it is answered first.
    void (async () => {
      for (const message of messages) await onReel(message).catch((error) => { if (!(error instanceof UserError)) logError(error); });
    })();
    return new Response("ok");
  }

  /** What went wrong, for someone who is chatting with us. Anything unexpected is passed on. */
  const orTell = (work: Promise<string>) => work.catch((error) => {
    if (error instanceof SpendingLimitError) return "That's all for today, to keep costs down. It starts fresh at midnight.";
    if (error instanceof UserError) return error.message;
    throw error;
  });

  /** Makes a bulletin from everything waiting, and calls everyone who agreed. */
  async function callFromChat(userId: string, familyId: string): Promise<string> {
    const family = (await store.families(userId)).find((f) => f.id === familyId);
    if (!family) throw notFound();
    const { id } = await makeBulletin(userId, family);
    const { bulletins, callable } = await store.chat(userId, familyId);
    const { news, recordings } = bulletins.find((b) => b.id === id)!;
    const held = news.filter((n) => n.status === "held").length;
    const told = [], toDeveloper = await store.isJudgeFamily(familyId);
    if (recordings.length === 0) told.push("There was nothing to read out this time.");
    else if (!phone) told.push(`The bulletin is ready, but calling isn't switched on yet. Listen to it at ${publicUrl}/app`);
    else if (callable.length === 0) told.push(`The bulletin is ready, but nobody has agreed to be called yet. Listen to it at ${publicUrl}/app`);
    else for (const { id: listenerId, name } of callable) {
      told.push(await orTell(placeCall(userId, familyId, id, listenerId, true).then(() => toDeveloper ? `Calling the developer's test phone now, not ${name}'s. Listen to it yourself at ${publicUrl}/app` : `Calling ${name} now. If they talk back, I'll send you their reply.`))
        .then((said) => (said.startsWith("Calling ") ? said : `${name}: ${said}`)));
    }
    if (held > 0) told.push(`${held === 1 ? "One thing was" : `${held} things were`} left out for someone to decide on first. Open ${publicUrl}/app`);
    return told.join("\n\n");
  }

  const onWhatsApp = whatsapp && whatsappBox(whatsapp, store, sarvamFor, tries(8, 15), {
    makeCall: (person) => orTell(callFromChat(person.userId, person.familyId)),
    // India's time. The file doesn't say which zone it is in.
    readExport: (person, text) => orTell(importChat(person.userId, person.familyId, text, -330).then(({ added }) =>
      added === 0 ? "I've read that chat, and there's nothing new since last time." : `I found ${added} new message${added === 1 ? "" : "s"} in that chat. The news in ${added === 1 ? "it" : "them"} goes in the next call to ${person.listeners}.`)),
  }, publicUrl, now);

  /** Works like the Instagram one. */
  async function whatsappHook(request: Request): Promise<Response> {
    if (!whatsapp || !onWhatsApp) throw notFound();
    if (request.method === "GET") {
      const answer = whatsapp.challenge(new URL(request.url).searchParams);
      if (answer === null) throw notFound();
      return new Response(answer, { headers: { "content-type": "text/plain" } });
    }
    const sent = request.method === "POST" && whatsapp.open(new Uint8Array(await request.arrayBuffer()), request.headers.get("x-hub-signature-256") ?? "");
    if (!sent) return badSignature("WHATSAPP_APP_SECRET");
    if (sent.otherNumber) console.error("A WhatsApp message came to a number other than ours. Check WHATSAPP_NUMBER_ID, which is the phone number ID and not the account ID.");
    for (const code of sent.undelivered) console.error(`A WhatsApp message didn't arrive (Meta's code ${Number(code) || "unknown"})`);
    void (async () => {
      for (const message of sent.messages) await onWhatsApp(message).catch((error) => { if (!(error instanceof UserError)) logError(error); });
    })();
    return new Response("ok");
  }

  // ---- Support ----

  const ticketSent = { visitor: tries(5, 60), site: tries(100, 24 * 60) };

  async function raiseTicket(form: FormData, visitor: string): Promise<string> {
    const field = (name: string) => String(form.get(name) ?? "").trim();
    const [kind, email, message] = [field("kind"), field("email"), field("message")];
    if (!["help", "problem", "idea"].includes(kind)) throw new UserError("Choose what this is about.");
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) throw new UserError("Check the email address. The answer goes there.");
    if (!message) throw new UserError("Write a few words first.");
    if (message.length > 4000) throw new UserError("That's too long. Keep it under 4,000 letters.");
    // A hidden box that only programs fill in.
    if (field("website")) throw new UserError("That couldn't be sent. Write to the address on the privacy page.");
    ticketSent.visitor(visitor);
    ticketSent.site("all");
    const number = await store.raiseTicket(kind, email, message);
    console.log(`New support ticket: KU-${number}`);
    return `KU-${number}`;
  }

  // ---- Routes ----

  const audio = (bytes: Uint8Array<ArrayBuffer> | null) => {
    if (!bytes) throw notFound();
    return new Response(bytes, { headers: { "content-type": "audio/mpeg" } });
  };
  const nameFrom = (form: FormData, field: string, problem: string) => {
    const name = String(form.get(field) ?? "").trim().slice(0, 60);
    if (!name) throw new UserError(problem);
    return name;
  };

  async function route(request: Request, cookies: string[], visitor: string): Promise<Response> {
    const { pathname } = new URL(request.url);
    const key = `${request.method} ${pathname}`;
    const html = request.method === "GET" && ({ "/": pages.site, "/app": pages.app, "/sample": pages.app, "/privacy": pages.privacy, "/support": pages.support } as Record<string, string>)[pathname];
    if (html) return new Response(html, { headers: { "content-type": "text/html; charset=utf-8" } });
    if (key === "GET /health") return new Response("ok");
    const asset = request.method === "GET" && assets.get(pathname);
    if (asset) return new Response(asset.body, { headers: { "content-type": asset.type, "cache-control": "public, max-age=3600" } });

    const hook = new RegExp(`^/call/(${ID})/([0-9a-f]{64})/(\\w+)$`).exec(pathname);
    if (hook) return callHook(request, hook[1]!, hook[2]!, hook[3]!);

    if (pathname === "/instagram") return instagramHook(request);
    if (pathname === "/whatsapp") return whatsappHook(request);
    if (key === "GET /billing/paid") return backFromPaying(request);
    if (key === "GET /auth/google" || key === "GET /auth/callback") return google(request, cookies);

    // Browsers always say where a change came from, so other websites can't act for someone signed in here.
    if (request.method !== "GET" && request.headers.get("origin") !== origin) throw new UserError("Open the website and try again.", 403);
    if (key === "POST /auth/judge") return judgeSignIn(request, cookies, visitor);
    const auths = /^POST \/auth\/(code|check|out)$/.exec(key);
    if (auths) return signIn(request, auths[1]!, cookies, visitor);

    if (key === "POST /support") return Response.json({ number: await raiseTicket(await request.formData(), visitor) }, { status: 201 });

    if (!pathname.startsWith("/api/")) throw notFound();
    const person = await signedIn(request, cookies);
    const user = person?.id;
    if (key === "GET /api/me") {
      const judge = user ? await store.judgeNumber(user) : null;
      const judges = judgeLogin && !user ? await store.judges() : null;
      return Response.json({
        signedIn: Boolean(user), account: judge ? `Judge ${judge}` : person?.email ?? "", judge: Boolean(judge), judges, moreJudges: Boolean(judges && Math.max(0, ...judges) < MOST_JUDGES), ...(user ? { google: false, email: false } : await auth.ways()), canCall: Boolean(phone), charging: store.charging, canPay: store.charging && Boolean(payments), prices: PRICES, telegram: telegram?.username || null, instagram: instagram?.api.username ?? null, whatsapp: Boolean(whatsapp), whatsappAnswers, repliesRecorded, demoVideo,
        families: user ? await store.families(user) : [],
      });
    }
    if (!user) throw new UserError("Sign in first.", 401);

    if (key === "POST /api/families") {
      const form = await request.formData();
      const name = nameFrom(form, "name", "Add your name first.");
      if (form.has("code")) {
        // Anyone can open a judge's account, so a real family must never be in one.
        if (await store.judgeNumber(user)) throw new UserError("Judge accounts can't join another family, because anyone can open them.", 403);
        familyTried(user);
        const joined = await store.joinFamily(user, String(form.get("code")).slice(0, 40), name);
        if (!joined) throw new UserError("No family has that code. Check it with whoever sent it.", 404);
        return Response.json({ id: joined });
      }
      return Response.json({ id: await store.createFamily(user, nameFrom(form, "family", "Give your family a name."), name) }, { status: 201 });
    }

    const inFamily = new RegExp(`^/api/families/(${ID})/(.+)$`).exec(pathname);
    const family = inFamily && (await store.families(user)).find((f) => f.id === inFamily[1]);
    // The same answer whether a family is missing or someone else's.
    if (!inFamily || !family) throw notFound();
    const rest = inFamily[2]!;
    const get = request.method === "GET";
    if (get && rest === "chat") {
      const chat = await store.chat(user, family.id);
      if (await store.isJudgeFamily(family.id)) {
        const rings = Boolean(callRules.judgesTo && callRules.onlyTo.includes(callRules.judgesTo));
        return Response.json({ ...chat, toDeveloper: true, callable: rings ? chat.callable.map(({ phone, ...l }) => ({ ...l, rings, openNow: !isQuiet(now()) })) : [] });
      }
      // For now only some phones are rung, and the page has to say so rather than promise a call.
      return Response.json({ ...chat, callable: chat.callable.map(({ phone, ...l }) => ({ ...l, rings: callRules.onlyTo.includes(phone), openNow: !isQuiet(now()) || Boolean(callRules.anytime?.includes(phone)) })) });
    }
    if (get && (rest === "messages" || rest === "bulletins" || rest === "check-ins")) {
      const before = new URL(request.url).searchParams.get("before");
      if (before && !new RegExp(`^${ID}$`).test(before)) throw notFound();
      return Response.json(await store[rest === "check-ins" ? "checkIns" : rest](user, family.id, before));
    }
    const post = request.method === "POST";
    if (post && rest === "messages") return Response.json(await addMessage(user, family, await request.formData()), { status: 201 });
    if (post && rest === "export") return Response.json(await readExport(user, family, await request.formData()), { status: 201 });
    if (post && rest === "reporter") return Response.json(await changeReporter(user, family, await request.formData()));
    if (post && rest === "bulletins") return Response.json(await makeBulletin(user, family), { status: 201 });

    const again = post && new RegExp(`^bulletins/(${ID})/languages$`).exec(rest);
    if (again) return Response.json(await addLanguages(user, family, again[1]!), { status: 201 });

    const managed = (await managePeople(request, user, family, rest)) ?? (await manageLinks(request, user, family, rest)) ?? (await manageBilling(request, user, family, rest));
    if (managed) return managed;

    const decided = post && new RegExp(`^news/(${ID})/(approve|private)$`).exec(rest);
    if (decided) {
      if (!(await store.decide(user, decided[1]!, decided[2] === "approve"))) {
        throw new UserError("Only the person who shared this, or who created the family, can decide.", 403);
      }
      return Response.json({ ok: true });
    }

    const wanted = post && new RegExp(`^messages/(${ID})/want$`).exec(rest);
    if (wanted) {
      if (!(await store.want(user, wanted[1]!))) throw new UserError("That message wasn't skipped, so there is nothing to change.", 409);
      return Response.json({ ok: true });
    }

    const one = new RegExp(`^(messages|bulletins|recordings|replies)/(${ID})/(photo|audio|call)$`).exec(rest);
    const [, kind, id = "", action] = one ?? [];
    if (get && kind === "messages" && action === "photo") {
      const photo = await store.photo(user, family.id, id);
      if (!photo) throw notFound();
      return new Response(photo.bytes, { headers: { "content-type": photo.type } });
    }
    if (get && kind === "recordings" && action === "audio") return audio(await store.recordingAudio(user, family.id, id));
    if (get && kind === "replies" && action === "audio") return audio(await store.replyAudio(user, family.id, id));
    if (post && kind === "bulletins" && action === "call") {
      const listener = String((await request.formData()).get("listener"));
      if (!(await store.hasBulletin(user, family.id, id))) throw notFound();
      if (!(await store.people(user, family.id)).listeners.some((l) => l.id === listener && l.agreed)) throw new UserError(REFUSALS["not agreed"], 409);
      await placeCall(user, family.id, id, listener, true);
      return Response.json({ ok: true });
    }
    throw notFound();
  }

  const fetch = async (request: Request, visitor = "unknown") => {
    const cookies: string[] = [];
    let response: Response;
    try {
      if (Number(request.headers.get("content-length") ?? 0) > MAX_BYTES) {
        throw new UserError("That file is too big. Keep it under 9 MB.", 413);
      }
      response = await route(request, cookies, visitor);
    } catch (error) {
      if (error instanceof SpendingLimitError) error = new UserError("That's all for today, to keep costs down. It starts fresh at midnight.", 429);
      if (error instanceof UserError) response = Response.json({ error: error.message }, { status: error.status });
      else {
        logError(error);
        response = Response.json({ error: "Something went wrong on our side. Try again in a minute." }, { status: 500 });
      }
    }
    for (const value of cookies) response.headers.append("set-cookie", value);
    response.headers.set("x-content-type-options", "nosniff");
    response.headers.set("x-frame-options", "DENY");
    // Browsers that have been here once never try an unencrypted connection again.
    if (publicUrl.startsWith("https://")) response.headers.set("strict-transport-security", "max-age=31536000");
    // Keeps the whole site out of search engines for now.
    response.headers.set("x-robots-tag", "noindex");
    response.headers.set("referrer-policy", "same-origin");
    if (!response.headers.has("cache-control")) response.headers.set("cache-control", "no-store");
    return response;
  };

  return { fetch, callDue, askDue, payDue: () => settle(null), onTelegram: telegram ? telegramBot(telegram, store, sarvamFor, (person) => orTell(callFromChat(person.userId, person.familyId)), now) : async () => {} };
}
