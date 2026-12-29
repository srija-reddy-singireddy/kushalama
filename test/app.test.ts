import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { type CallRules, replyFor } from "../src/calling.ts";
import { createApp } from "../src/app.ts";
import { PRICES } from "../src/billing.ts";
import { Twilio, Vobiz } from "../src/phone.ts";
import { Razorpay } from "../src/razorpay.ts";
import { Sarvam } from "../src/sarvam.ts";
import { Store } from "../src/store.ts";
import { Telegram, type TelegramMessage } from "../src/telegram.ts";
import { SupabaseAuth } from "../src/auth.ts";
import { callRules, callServiceName, familyVoices, productionProblem, type Voice } from "../src/settings.ts";
import { LANGUAGES } from "../src/languages.ts";
import { readAssets, readPages, readWords, serve, visitorOf } from "../src/web.ts";
import { Instagram } from "../src/instagram.ts";
import { WhatsApp } from "../src/whatsapp.ts";
import { secondsOf } from "../src/whatsapp-box.ts";
import type { ReelFacts } from "../src/reels.ts";
import { checkKey, sealOldFiles, sealOldRows } from "../src/seal-old.ts";
import { linkOldFollowups } from "../src/followups.ts";
import { SealedFiles, Vault } from "../src/vault.ts";
import { LocalAuth, LocalFiles, localDatabase } from "./local.ts";

const VAULT = new Vault("a made-up key that is only for tests");

const BASE = "https://example.test";

/** The whole app with stand-ins for Sarvam and the phone service. */
async function setup({ charging = true, documentStatus = "completed", news = [{ id: "1", meaning: "Kavya won an award.", importance: 2, hold: false }], limits = { person: 10_000, site: 10_000 }, heard = { transcript: "చాలా సంతోషం", language_code: "te-IN" }, callRules = { perDay: 3, sitePerDay: 100, onlyTo: ["+919876543210", "+919876543211", "+919900000000"] } as CallRules, judgeLogin = true, voiceFor = (() => ({ options: {}, speak: async (_, __, language) => new Uint8Array([1, 2, language === "te-IN" ? 3 : 9]) })) as (familyId: string) => Voice } = {}) {
  // Noon in India, whenever the tests are run.
  const clock = { now: new Date(`${new Date().toISOString().slice(0, 10)}T06:30:00Z`) };
  const { db } = await localDatabase();
  const folder = mkdtempSync(join(tmpdir(), "app-"));
  const codes = new Map<string, string>();
  const translations: string[] = [];
  const dials: Array<{ to: string; answer_url: string; hangup_url: string }> = [];
  const sarvamFetch = (async (url: string, init: RequestInit) => {
    if (url.endsWith("/speech-to-text")) return Response.json(heard);
    if (url.endsWith("/v2/dictate")) return Response.json({ text: "I got a job.", transcript: "um I got a job" });
    if (url.endsWith("/translate")) {
      const { source_language_code: from, target_language_code: to } = JSON.parse(String(init.body));
      translations.push(`${from} ${to}`);
      return Response.json({ translated_text: from === "en-IN" ? { "te-IN": "కావ్యకి అవార్డు వచ్చింది.", "hi-IN": "काव्या को इनाम मिला।" }[to as string] : "Very happy" });
    }
    if (url.endsWith("/job/parse")) return Response.json({ job_id: "j1" });
    if (url.endsWith("/j1/status")) return Response.json({ status: documentStatus });
    if (url.endsWith("/j1/results")) {
      return Response.json({ documents: [{ pages: [{ blocks: [
        { text: "Awarded to Meena", reading_order: 2 }, { text: "First Prize", reading_order: 1 },
      ] }] }] });
    }
    if (url.endsWith("/v2/systemone")) {
      return Response.json({ answers: { kind: { choice: "news", confidence: 0.9 }, sensitive: { noul: 0.02 }, same: { noul: 0.97 }, unsuitable: { noul: reel.suitable ? 0.02 : 0.9 }, supported: { noul: 0.95 } } });
    }
    const body = JSON.parse(String(init.body));
    if (body.model === "gemma4") {
      if (body.messages[0].content[1].image_url.url.endsWith(",CQ==")) return Response.json({}, { status: 400 });
      return Response.json({ choices: [{ finish_reason: "stop", message: { content: "A certificate." } }] });
    }
    const replies: Record<string, unknown> = {
      family_news: { quiet: [], items: news },
      reel: { sure: true, description: "A girl lights a lamp." },
    };
    const reply = replies[body.response_format.json_schema.name];
    return Response.json({ choices: [{ finish_reason: "stop", message: { content: JSON.stringify(reply) } }] });
  }) as typeof fetch;

  /** Everything the bot sent, as [method, what]. */
  const bot: Array<[string, any]> = [];
  const telegram = await new Telegram("bot-token", (async (url: string, init: RequestInit) => {
    assert.ok(url.startsWith("https://api.telegram.org/"));
    if (url.includes("/file/")) return new Response(new Uint8Array([7, 7]));
    const method = url.split("/").at(-1)!;
    if (method === "getMe") return Response.json({ result: { username: "family_bot", can_read_all_group_messages: true } });
    if (method === "getFile") return Response.json({ result: { file_path: "photos/1.jpg" } });
    bot.push([method, init.body instanceof FormData ? Object.fromEntries(init.body) : JSON.parse(String(init.body))]);
    return Response.json({ result: true });
  }) as typeof fetch).connect();
  /** What our Instagram account sent, and what is in the next reel. */
  const sent: any[] = [];
  const reel: ReelFacts & { suitable: boolean } = { caption: "Diya", speech: "", pictures: ["A girl lights a lamp."], suitable: true };
  const instagram = { watch: async () => reel, api: new Instagram({
    accountId: "us", username: "kushalama", accessToken: "t", appSecret: "app-secret", verifyToken: "v",
    fetch: (async (_: string, init: RequestInit) => { sent.push(JSON.parse(String(init.body))); return Response.json({}); }) as typeof fetch,
  }) };
  /** What our WhatsApp number sent, and the files people sent it. */
  const texts: any[] & { refused?: boolean } = [];
  const files = new Map<string, Uint8Array<ArrayBuffer>>();
  const whatsapp = new WhatsApp({
    numberId: "us", number: "15550001111", accessToken: "t", appSecret: "app-secret", verifyToken: "v", questionTemplate: "daily_question",
    fetch: (async (url: string, init: RequestInit) => {
      assert.equal((init.headers as Record<string, string>).authorization, "Bearer t");
      if (url.endsWith("/us/media")) return Response.json({ id: "reply-audio" });
      if (url.endsWith("/us/messages")) {
        texts.push(JSON.parse(String(init.body)));
        return texts.refused && !texts.at(-1).status ? Response.json({ error: { code: 131030 } }, { status: 400 }) : Response.json({});
      }
      const id = url.split("/").at(-1)!;
      return url.startsWith("https://files.example/") ? new Response(files.get(id)) : Response.json({ url: `https://files.example/${id}`, file_size: String(files.get(id)!.length) });
    }) as typeof fetch,
  });
  /** What Razorpay was asked for, by its id, with whether it has been paid. */
  const pages = new Map<string, any>();
  const payments = new Razorpay({ keyId: "rzp_test_1", keySecret: "k", fetch: (async (url: string, init: RequestInit) => {
    assert.ok(url.startsWith("https://api.razorpay.com/v1/payment_links"));
    if (init.method === "GET") return Response.json(pages.get(url.split("/").at(-1)!));
    const id = `plink_${pages.size + 1}`;
    pages.set(id, { ...JSON.parse(String(init.body)), id, short_url: `https://rzp.io/i/${id}`, status: "created", amount_paid: 0 });
    return Response.json(pages.get(id));
  }) as typeof fetch });
  const auth = new LocalAuth(db, (email, code) => codes.set(email, code));
  const app = createApp({
    payments, telegram, instagram, whatsapp, judgeLogin,
    sarvam: new Sarvam({ apiKey: "test", fetch: sarvamFetch }),
    store: new Store(db, new LocalFiles(folder), VAULT, charging),
    auth,
    callRules, now: () => clock.now,
    phone: new Vobiz({
      authId: "id", authToken: "token", from: "+911100000000",
      fetch: (async (url: string, init: RequestInit) => {
        if (url === "https://media.vobiz.ai/r.mp3") {
          assert.equal((init.headers as Record<string, string>)["x-auth-token"], "token");
          return new Response(null, { status: 302, headers: { location: "https://files.example/r.mp3" } });
        }
        if (url === "https://files.example/r.mp3") {
          assert.deepEqual(init.headers, {}, "the login must not leave Vobiz");
          return new Response(new Uint8Array([4, 5]));
        }
        dials.push(JSON.parse(String(init.body)));
        return Response.json({ request_uuid: "call-1" });
      }) as typeof fetch,
    }),
    voiceFor,
    secret: "s", publicUrl: BASE, limits, pages: { site: "<p>site</p>", app: "<p>app</p>", privacy: "<p>privacy</p>", support: "<p>support</p>" }, assets: new Map(),
  });
  const raw = (method: string, path: string, body?: FormData, headers: Record<string, string> = {}, visitor?: string) =>
    app.fetch(new Request(path.startsWith("http") ? path : BASE + path, { method, headers, ...(body ? { body } : {}) }), visitor);

  /** Signs someone in and gives back a way to act as them. */
  async function person(email: string) {
    await raw("POST", "/auth/code", form({ email }), { origin: BASE });
    const res = await raw("POST", "/auth/check", form({ email, code: codes.get(email)! }), { origin: BASE });
    assert.equal(res.status, 200);
    const cookie = res.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
    return (method: string, path: string, body?: FormData) => raw(method, path, body, { origin: BASE, cookie });
  }
  /** Someone with a new family, and the start of that family's address. */
  async function owner(email: string, name = "Kavya", credits = 1_000_000) {
    const send = await person(email);
    const { id } = await json(await send("POST", "/api/families", form({ name, family: "Home" })));
    // Plenty, so that only the tests about paying have to think about it.
    if (credits) await db.system((query) => query("insert into public.credit_entries (family_id, kind, paise, ref) values ($1, 'topup', $2, $3)", [id, credits, `test:${id}`]));
    return { send, id, at: `/api/families/${id}` };
  }
  /** A relative who joined that family. */
  async function relative(email: string, name: string, family: { send: Awaited<ReturnType<typeof person>>; id: string }) {
    const { families } = await json(await family.send("GET", "/api/me"));
    const send = await person(email);
    await send("POST", "/api/families", form({ name, code: families.find((f: any) => f.id === family.id).joinCode }));
    return send;
  }
  return { raw, person, owner, relative, auth, dials, db, codes, folder, translations, clock, bot, sent, reel, texts, files, pages, payDue: app.payDue, askDue: app.askDue, callDue: app.callDue, onTelegram: app.onTelegram };
}

const json = (res: Response) => res.json() as Promise<any>;

function form(fields: Record<string, string>) {
  const data = new FormData();
  for (const [k, v] of Object.entries(fields)) data.set(k, v);
  return data;
}

test("a message becomes one call, only to someone who agreed, and the spoken reply comes back", async () => {
  const { raw, owner, dials, db } = await setup();
  const { send, id, at } = await owner("kavya@example.test");
  assert.equal((await send("POST", `${at}/messages`, form({ text: "I won!" }))).status, 201);
  const bulletin = await json(await send("POST", `${at}/bulletins`));
  assert.match((await json(await send("GET", `${at}/chat`))).bulletins[0].recordings[0].script, /కావ్య/);

  const [listener] = await db.system((query) => query<{ id: string }>(
    "insert into public.listeners (family_id, name, phone) values ($1, 'Ammamma', '+919900000000') returning id", [id]));
  const agree = (agreed: boolean) => db.system((query) => query(
    "insert into public.consents (family_id, listener_id, kind, agreed) values ($1, $2, 'calls', $3)", [id, listener!.id, agreed]));
  const call = () => send("POST", `${at}/bulletins/${bulletin.id}/call`, form({ listener: listener!.id }));
  assert.equal((await call()).status, 409, "nobody has agreed yet");
  await agree(true);
  await agree(false);
  assert.equal((await call()).status, 409, "the newest answer is no");
  await agree(true);
  assert.equal((await call()).status, 200);
  assert.equal((await call()).status, 409, "too soon");
  assert.equal(dials.length, 1);
  assert.equal(dials[0]?.to, "+919900000000");

  const xml = await (await raw("POST", dials[0]!.answer_url)).text();
  const audioUrl = /<Play>(.*)<\/Play>/.exec(xml)![1]!;
  const recordedUrl = /callbackUrl="([^"]+)"/.exec(xml)![1]!;
  assert.deepEqual([...new Uint8Array(await (await raw("GET", audioUrl)).arrayBuffer())], [1, 2, 3]);
  assert.equal((await raw("GET", audioUrl.replace(/[0-9a-f]{64}/, "0".repeat(64)))).status, 404);

  for (let i = 0; i < 2; i++) await raw("POST", recordedUrl, form({ RecordUrl: "https://media.vobiz.ai/r.mp3" }));
  const chat = await json(await send("GET", `${at}/chat`));
  assert.equal(chat.bulletins[0].replies.length, 1);
  assert.equal(chat.bulletins[0].replies[0].text, "చాలా సంతోషం");
  assert.equal(chat.bulletins[0].replies[0].english, "Very happy");
  assert.deepEqual([chat.bulletins[0].replies[0].from, chat.bulletins[0].replies[0].forNames], ["Ammamma", ["Kavya"]]);
  await raw("POST", dials[0]!.hangup_url);
  assert.equal(chat.bulletins[0].calls[0].status, "answered");
  assert.equal(chat.waiting, 0);
  const reply = await send("GET", `${at}/replies/${chat.bulletins[0].replies[0].id}/audio`);
  assert.deepEqual([...new Uint8Array(await reply.arrayBuffer())], [4, 5]);
});

test("a certificate is read in order, a voice note is tidied, and a failed read keeps the description", async () => {
  const media = () => {
    const data = new FormData();
    data.set("photo", new File([new Uint8Array([1])], "p.png", { type: "image/png" }));
    data.set("voice", new File([new Uint8Array([1])], "v.webm", { type: "audio/webm" }));
    return data;
  };
  const { send, at } = await (await setup()).owner("kavya@example.test");
  const good = await json(await send("POST", `${at}/messages`, media()));
  assert.equal(good.shown, "I got a job.");
  assert.equal((await send("GET", `${at}/messages/${good.id}/photo`)).headers.get("content-type"), "image/png");
  assert.equal(good.text, "[Photo: A certificate.\nWords on it:\nFirst Prize\nAwarded to Meena]\nI got a job.");
  const other = await (await setup({ documentStatus: "failed" })).owner("kavya@example.test");
  const failed = await json(await other.send("POST", `${other.at}/messages`, media()));
  assert.equal(failed.text, "[Photo: A certificate.]\nI got a job.");
});

test("another family can't be opened, even with its exact address", async () => {
  const { raw, owner } = await setup();
  const ours = await owner("kavya@example.test");
  const theirs = await owner("ravi@example.test", "Ravi");
  const photo = form({ text: "I won!" });
  photo.set("photo", new File([new Uint8Array([1])], "p.png", { type: "image/png" }));
  const message = await json(await ours.send("POST", `${ours.at}/messages`, photo));
  const bulletin = await json(await ours.send("POST", `${ours.at}/bulletins`));
  const [recording] = (await json(await ours.send("GET", `${ours.at}/chat`))).bulletins[0].recordings;

  for (const [method, path] of [
    ["GET", "/chat"], ["GET", `/messages/${message.id}/photo`], ["GET", `/recordings/${recording.id}/audio`],
    ["POST", "/messages"], ["POST", "/bulletins"], ["POST", `/bulletins/${bulletin.id}/call`],
  ] as const) {
    const body = path === "/messages" ? form({ text: "hello" }) : path.endsWith("/call") ? form({ listener: message.id }) : undefined;
    assert.equal((await theirs.send(method, ours.at + path, body)).status, 404, path);
    assert.equal((await raw(method, ours.at + path, body, { origin: BASE })).status, 401, path);
    // Our own ids asked for through their own family.
    if ([message, bulletin, recording].some(({ id }) => path.includes(id))) {
      assert.equal((await theirs.send(method, theirs.at + path, body)).status, 404, path);
    }
  }
  assert.equal((await ours.send("GET", `${ours.at}/messages/${message.id}/photo`)).status, 200);
  assert.equal((await json(await theirs.send("GET", "/api/me"))).families.length, 1);
});

test("a relative joins with the family code, and a wrong code opens nothing", async () => {
  const { person, owner } = await setup();
  const { send, id } = await owner("kavya@example.test");
  const { joinCode } = (await json(await send("GET", "/api/me"))).families[0];
  const ravi = await person("ravi@example.test");
  assert.equal((await ravi("POST", "/api/families", form({ name: "Ravi", code: "WRONG" }))).status, 404);
  assert.equal((await json(await ravi("POST", "/api/families", form({ name: "Ravi", code: ` ${joinCode.toLowerCase()} ` })))).id, id);
  await ravi("POST", `/api/families/${id}/messages`, form({ text: "I won!" }));
  const { messages } = await json(await send("GET", `/api/families/${id}/chat`));
  assert.deepEqual([messages[0].from, messages[0].mine], ["Ravi", false]);
});

test("sign-in codes work once, guesses run out, and other websites can't post", async () => {
  const { raw, codes } = await setup();
  const check = (code: string) => raw("POST", "/auth/check", form({ email: "a@example.test", code }), { origin: BASE });
  await raw("POST", "/auth/code", form({ email: "a@example.test" }), { origin: BASE });
  const code = codes.get("a@example.test")!;
  assert.equal((await check(code)).status, 200);
  assert.equal((await check(code)).status, 401);
  for (let i = 0; i < 6; i++) await check("000000");
  assert.equal((await check("000000")).status, 429);
  assert.equal((await raw("POST", "/auth/code", form({ email: "b@example.test" }), { origin: "https://evil.test" })).status, 403);

});

test("once Google is on, it is the only way to sign in", async () => {
  const both = async () => Response.json({ external: { google: true, email: true } });
  assert.deepEqual(await new SupabaseAuth("https://x.test", "key", both as typeof fetch).ways(), { google: true, email: false });

  const { raw, codes, auth } = await setup();
  auth.ways = async () => ({ google: true, email: false });
  assert.equal((await raw("POST", "/auth/code", form({ email: "a@example.test" }), { origin: BASE })).status, 403);
  assert.equal((await raw("POST", "/auth/check", form({ email: "a@example.test", code: "123456" }), { origin: BASE })).status, 403);
  assert.equal(codes.size, 0);
});

test("people can see which account they are using, and sign out of it", async () => {
  const { raw, codes } = await setup();
  await raw("POST", "/auth/code", form({ email: "c@example.test" }), { origin: BASE });
  const signedIn = await raw("POST", "/auth/check", form({ email: "c@example.test", code: codes.get("c@example.test")! }), { origin: BASE });
  const cookie = signedIn.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
  const access = cookie.split("; ").find((c) => c.startsWith("access="))!;
  const me = async (cookies: string) => json(await raw("GET", "/api/me", undefined, { cookie: cookies }));
  assert.deepEqual([(await me(cookie)).signedIn, (await me(cookie)).account], [true, "c@example.test"]);
  assert.deepEqual([(await me("")).signedIn, (await me("")).account], [false, ""]);

  const out = await raw("POST", "/auth/out", undefined, { cookie, origin: BASE });
  const cleared = out.headers.getSetCookie();
  for (const name of ["access", "refresh"]) assert.ok(cleared.some((c) => c.startsWith(`${name}=;`) && /Max-Age=0/.test(c)), name);
  assert.equal((await me(access)).signedIn, false, "the old sign-in no longer works");
  assert.match(new SupabaseAuth("https://x.test", "key").googleUrl("https://y.test", "c"), /prompt=select_account/);
});

test("an expired sign-in is renewed once, even when requests arrive together", async () => {
  const { raw, codes } = await setup();
  await raw("POST", "/auth/code", form({ email: "a@example.test" }), { origin: BASE });
  const res = await raw("POST", "/auth/check", form({ email: "a@example.test", code: codes.get("a@example.test")! }), { origin: BASE });
  const cookies = res.headers.getSetCookie();
  assert.ok(cookies.every((c) => /HttpOnly; SameSite=Lax;.*; Secure/.test(c)));
  const refresh = cookies.find((c) => c.startsWith("refresh="))!.split(";")[0]!;
  const answers = await Promise.all([1, 2, 3].map(() => raw("GET", "/api/me", undefined, { cookie: refresh })));
  for (const answer of answers) {
    assert.equal(answer.headers.getSetCookie().length, 2);
    assert.equal((await json(answer)).signedIn, true);
  }
});

test("Sarvam stops at the daily limit, and the messages are kept for later", async () => {
  const { send, at } = await (await setup({ limits: { person: 10, site: 10_000 } })).owner("kavya@example.test");
  await send("POST", `${at}/messages`, form({ text: "I won!" }));
  const res = await send("POST", `${at}/bulletins`);
  assert.equal(res.status, 429);
  assert.match((await json(res)).error, /all for today/);
  assert.equal((await json(await send("GET", `${at}/chat`))).waiting, 1);
  // The lock was let go.
  assert.equal((await send("POST", `${at}/bulletins`)).status, 429);
});

test("empty messages get a clear error", async () => {
  const { send, at } = await (await setup()).owner("kavya@example.test");
  const res = await send("POST", `${at}/messages`, form({ text: " " }));
  assert.equal(res.status, 400);
  assert.match((await json(res)).error, /Write a message/);
});

test("call instructions escape links", () => {
  assert.match(new Vobiz({ authId: "a", authToken: "b", from: "+911100000000" }).answer({ audio: "https://a/?x=1&y=2", recorded: "", empty: "", answer: "", ended: "" }), /x=1&#38;y=2/);
});

test("held news waits for the right person, then goes into the next bulletin once", async () => {
  const held = [{ id: "1", meaning: "Padma has high blood pressure.", importance: 2, hold: true }];
  const { owner, relative } = await setup({ news: held });
  const family = await owner("kavya@example.test");
  const padma = await relative("padma@example.test", "Padma", family);
  const ravi = await relative("ravi@example.test", "Ravi", family);
  await padma("POST", `${family.at}/messages`, form({ text: "Naa BP ekkuva undi" }));
  await family.send("POST", `${family.at}/bulletins`);
  const see = async (send: typeof ravi) => json(await send("GET", `${family.at}/chat`));
  assert.deepEqual((await see(ravi)).bulletins[0].recordings, []);
  const [item] = (await see(ravi)).bulletins[0].news;
  assert.deepEqual([item.status, item.canDecide], ["held", false]);
  assert.equal((await see(padma)).bulletins[0].news[0].canDecide, true);
  assert.equal((await ravi("POST", `${family.at}/news/${item.id}/approve`)).status, 403);

  assert.equal((await padma("POST", `${family.at}/news/${item.id}/approve`)).status, 200);
  assert.equal((await see(ravi)).approved, 1);
  assert.equal((await family.send("POST", `${family.at}/news/${item.id}/private`)).status, 200, "the owner can still say no");
  assert.equal((await ravi("POST", `${family.at}/bulletins`)).status, 400, "so there is nothing to make");
  await padma("POST", `${family.at}/news/${item.id}/approve`);
  await ravi("POST", `${family.at}/bulletins`);
  const after = await see(ravi);
  assert.match(after.bulletins[0].recordings[0].script, /కావ్య/);
  assert.equal(after.approved, 0);
  assert.deepEqual(after.bulletins.map((b: any) => b.news.map((n: any) => n.status)), [["read"], []]);
  assert.equal((await padma("POST", `${family.at}/news/${item.id}/private`)).status, 403, "it has been read out");
});

test("news that doesn't fit is read next time, and what isn't news is marked as skipped", async () => {
  const news = Array.from({ length: 6 }, (_, i) => ({ id: String(i + 1), meaning: `Item ${i + 1}.`, importance: 2, hold: false }));
  const { owner, db } = await setup({ news });
  const { send, at, id } = await owner("kavya@example.test");
  for (let i = 0; i < 6; i++) await send("POST", `${at}/messages`, form({ text: `News ${i}` }));
  await send("POST", `${at}/bulletins`);
  // A message the bulletin covered without finding any news in it.
  await db.system((query) => query(
    "insert into public.messages (family_id, sender, text, shown, bulletin_id) select $1, 'Suresh', 'Good morning', 'Good morning', id from public.bulletins", [id]));
  let chat = await json(await send("GET", `${at}/chat`));
  assert.deepEqual([chat.waiting, chat.approved], [0, 1]);
  const skipped = chat.messages.filter((m: any) => m.status === "skipped");
  assert.deepEqual(chat.messages.filter((m: any) => m.status !== "skipped").map((m: any) => m.status).sort(), ["approved", "read", "read", "read", "read", "read"]);
  assert.deepEqual(skipped.map((m: any) => m.shown), ["Good morning"]);
  assert.equal("skipped" in chat.bulletins[0], false, "a bulletin doesn't carry the whole chat");
  const want = async (from: { send: typeof send; at: string }, message: string) => (await from.send("POST", `${from.at}/messages/${message}/want`)).status;
  assert.equal(await want(await owner("ravi@example.test", "Ravi"), skipped[0].id), 409, "another family can't touch it");
  assert.equal(await want({ send, at }, chat.messages[0].id), 409, "it was read out, not skipped");
  await send("POST", `${at}/bulletins`);
  chat = await json(await send("GET", `${at}/chat`));
  assert.equal(chat.approved, 0);
  assert.deepEqual(chat.bulletins.map((b: any) => b.news.length), [1, 5]);
  assert.equal(await want({ send, at }, skipped[0].id), 200);
  assert.equal((await json(await send("GET", `${at}/chat`))).waiting, 1);
});

test("long lists come a page at a time, with nothing missed or shown twice, and only to the family", async () => {
  const { owner, db } = await setup();
  const { send, at, id } = await owner("kavya@example.test");
  // Many in the same moment, as an uploaded chat has.
  await db.system((query) => query("insert into public.messages (family_id, sender, text, shown, at) select $1, 'Ravi', 'n' || i, 'n' || i, now() - make_interval(mins => i / 10) from generate_series(1, 70) i", [id]));
  await db.system((query) => query("insert into public.bulletins (family_id, at) select $1, now() - make_interval(mins => i) from generate_series(1, 23) i", [id]));
  const first = await json(await send("GET", `${at}/chat`));
  assert.deepEqual([first.messages.length, first.bulletins.length, first.more], [30, 10, { messages: true, bulletins: true, checkIns: false }]);
  for (const [kind, seen, size] of [["messages", first.messages.toReversed(), 70], ["bulletins", first.bulletins, 23]] as const) {
    for (let more = true; more;) {
      const page = await json(await send("GET", `${at}/${kind}?before=${seen.at(-1).id}`));
      seen.push(...page.items);
      more = page.more;
    }
    assert.deepEqual([seen.length, new Set(seen.map((x: any) => x.id)).size], [size, size]);
    assert.deepEqual(seen.map((x: any) => x.at), seen.map((x: any) => x.at).toSorted().reverse());
  }
  assert.equal((await send("GET", `${at}/messages?before=x`)).status, 404);
  const other = await owner("ravi@example.test", "Ravi");
  assert.equal((await other.send("GET", `${at}/messages`)).status, 404);
  assert.deepEqual(await json(await other.send("GET", `${other.at}/messages?before=${first.messages[0].id}`)), { items: [], more: false });
});

test("nothing people write, say or type can be read in the database or the files without the key", async () => {
  const { owner, db, folder, raw } = await setup();
  const { send, at, id } = await owner("kavya@example.test", "Kavya");
  await send("POST", `${at}/messages`, form({ text: "I won an award" }));
  await send("POST", `${at}/listeners`, form({ name: "Ammamma", phone: "9876543210", language: "te-IN", callTime: "18:00", agreed: "yes" }));
  await send("POST", `${at}/bulletins`);
  const before = await json(await send("GET", `${at}/chat`));
  const tables = ["families", "members", "listeners", "messages", "news", "recordings"];
  const dump = async () => JSON.stringify(await Promise.all(tables.map((t) => db.system((query) => query(`select * from public.${t}`)))));
  const readable = /Kavya|Home|award|Ammamma|9876543210|కావ్య/;
  assert.doesNotMatch(await dump(), readable);
  assert.match(JSON.stringify(before), readable, "the family still reads all of it");
  const sealed = readdirSync(folder).map((name) => [name, readFileSync(join(folder, name))] as const);
  assert.ok(sealed.length > 0 && sealed.every(([, bytes]) => VAULT.isSealedFile(bytes)));

  // What was saved before there was a key is locked too, and still reads the same.
  const files = new LocalFiles(folder);
  await db.system(async (query) => {
    await query("update public.families set name = 'Home'"); await query("update public.members set name = 'Kavya'");
    await query("update public.listeners set name = 'Ammamma', phone = '+919876543210'"); await query("update public.messages set sender = 'Kavya', text = 'I won an award', shown = 'I won an award'");
  });
  for (const r of before.bulletins[0].recordings) await files.save(`${id}/bulletin/${r.id}`, new Uint8Array([1, 2, 3]));
  await db.system((query) => query("insert into app.key_check (sealed) values ('x')"));
  assert.match(await dump(), readable);
  assert.equal(await sealOldRows(db, VAULT), 4);
  assert.equal(await sealOldRows(db, VAULT), 0, "a second time has nothing to do");
  assert.equal(await sealOldFiles(db, files, VAULT), 1);
  assert.equal(await sealOldFiles(db, files, VAULT), 0);
  assert.doesNotMatch(await dump(), readable);
  assert.deepEqual(await json(await send("GET", `${at}/chat`)), before);
  const sound = await send("GET", `${at}/recordings/${before.bulletins[0].recordings[0].id}/audio`);
  assert.deepEqual(new Uint8Array(await sound.arrayBuffer()), new Uint8Array([1, 2, 3]));
  assert.match((await raw("GET", "/health")).headers.get("strict-transport-security")!, /max-age=\d+/);
});

test("follow-ups in bulletins from before they were joined are marked as used, once", async () => {
  const { owner, db } = await setup({ news: [{ id: "1", meaning: "Kavya is buying a new car and has given a downpayment of 24 lakhs.", importance: 2, hold: false }] });
  const { send, at, id } = await owner("kavya@example.test");
  await send("POST", `${at}/messages`, form({ text: "I am buying a new car" }));
  await send("POST", `${at}/bulletins`);
  for (const [i, [from, text]] of ([["Kavya", "Infact i even gave downpayment"], ["Kavya", "Of 24 Lakhs"], ["Kavya", "I now rank 120"], ["Ravi", "24 is great"]] as const).entries()) await db.system((query) => query(
    "insert into public.messages (family_id, sender, text, shown, bulletin_id, at) select $1, $2, $3, $3, id, now() + make_interval(secs => $4) from public.bulletins", [id, VAULT.seal(id, from), VAULT.seal(id, text), i]));
  await checkKey(db, VAULT);
  assert.deepEqual([await linkOldFollowups(db, VAULT), await linkOldFollowups(db, VAULT)], [2, 0]);
  const chat = await json(await send("GET", `${at}/chat`));
  assert.deepEqual(chat.messages.map((m: any) => m.status), ["read", "read", "read", "skipped", "skipped"]);
  assert.equal(chat.bulletins[0].news[0].messages, 3);
});

test("the key opens only what it locked, unchanged, and a wrong one stops the site from starting", async () => {
  const family = "0f8fad5b-d9cb-469f-a165-70867728950e";
  const sealed = VAULT.seal(family, "అమ్మమ్మ");
  assert.notEqual(VAULT.seal(family, "అమ్మమ్మ"), sealed, "the same words never look the same twice");
  assert.equal(VAULT.open(`${sealed} and ${VAULT.seal(family, "Thatha")}`), "అమ్మమ్మ and Thatha");
  assert.deepEqual([VAULT.seal(family, ""), VAULT.open("typed before there was a key")], ["", "typed before there was a key"]);
  const wrong = new Vault("another made-up key, also only for tests");
  assert.throws(() => wrong.open(sealed));
  assert.throws(() => VAULT.open(sealed.slice(0, -2) + (sealed.endsWith("AA") ? "BB" : "AA")));
  const files = new SealedFiles(new LocalFiles(mkdtempSync(join(tmpdir(), "key-"))), VAULT);
  await files.save("one/photo/a", new Uint8Array([7]), "image/png");
  assert.deepEqual(await files.read("one/photo/a"), new Uint8Array([7]));
  assert.throws(() => new Vault("short"));
  const { db } = await localDatabase();
  await checkKey(db, VAULT);
  await checkKey(db, VAULT);
  await assert.rejects(checkKey(db, wrong), /isn't the key/);
});

test("only the owner manages listeners, and a listener is checked before saving", async () => {
  const { owner, relative } = await setup();
  const family = await owner("kavya@example.test");
  const ravi = await relative("ravi@example.test", "Ravi", family);
  const details = { name: "Ammamma", phone: "98765 43210", language: "te-IN", callTime: "18:30", agreed: "yes" };
  const save = (send: typeof ravi, changes = {}, id = "") => send("POST", `${family.at}/listeners${id}`, form({ ...details, ...changes }));
  assert.equal((await save(ravi)).status, 403);
  for (const bad of [{ phone: "12345" }, { callTime: "21:00" }, { callTime: "08:59" }, { language: "fr-FR" }, { name: " " }]) {
    assert.equal((await save(family.send, bad)).status, 400, JSON.stringify(bad));
  }
  assert.equal((await save(family.send)).status, 201);
  assert.equal((await save(family.send, { name: "Thatha", phone: "+14155550100", agreed: "" })).status, 201);
  const people = async () => json(await ravi("GET", `${family.at}/people`));
  const [first, second] = (await people()).listeners;
  assert.deepEqual([first.phone, first.callTime, first.agreed, second.agreed], ["+919876543210", "18:30", true, false]);
  assert.equal((await save(family.send, { agreed: "" }, `/${first.id}`)).status, 200);
  assert.equal((await people()).listeners[0].agreed, false);
  assert.equal((await ravi("DELETE", `${family.at}/listeners/${first.id}`)).status, 403);
  assert.equal((await family.send("DELETE", `${family.at}/listeners/${first.id}`)).status, 200);
  assert.equal((await people()).listeners.length, 1);
});

test("a removed relative is shut out, and the old code no longer works", async () => {
  const { owner, relative } = await setup();
  const family = await owner("kavya@example.test");
  const ravi = await relative("ravi@example.test", "Ravi", family);
  const code = (await json(await ravi("GET", "/api/me"))).families[0].joinCode;
  const { members } = await json(await family.send("GET", `${family.at}/people`));
  const id = (name: string) => members.find((m: any) => m.name === name).id;
  assert.equal((await ravi("DELETE", `${family.at}/members/${id("Kavya")}`)).status, 403);
  assert.equal((await ravi("POST", `${family.at}/code`)).status, 403);
  assert.equal((await family.send("DELETE", `${family.at}/members/${id("Kavya")}`)).status, 409);
  assert.equal((await family.send("DELETE", `${family.at}/members/${id("Ravi")}`)).status, 200);
  assert.equal((await ravi("GET", `${family.at}/chat`)).status, 404);
  assert.equal((await ravi("POST", "/api/families", form({ name: "Ravi", code }))).status, 404);
});

test("deleting a family removes its rows and files, and nobody else's", async () => {
  const { owner, relative, db, folder } = await setup();
  const [ours, theirs] = [await owner("kavya@example.test"), await owner("ravi@example.test")];
  for (const { send, at } of [ours, theirs]) {
    const message = form({ text: "I won!" });
    message.set("photo", new File([new Uint8Array([1])], "p.png", { type: "image/png" }));
    await send("POST", `${at}/messages`, message);
    await send("POST", `${at}/bulletins`);
  }
  const padma = await relative("padma@example.test", "Padma", ours);
  assert.equal((await padma("POST", `${ours.at}/delete`, form({ name: "Home" }))).status, 403);
  assert.equal((await ours.send("POST", `${ours.at}/delete`, form({ name: "home" }))).status, 400);
  assert.equal(readdirSync(folder).length, 4);
  assert.equal((await ours.send("POST", `${ours.at}/delete`, form({ name: "Home" }))).status, 200);
  assert.equal((await ours.send("GET", `${ours.at}/chat`)).status, 404);
  assert.deepEqual(readdirSync(folder).map((f) => f.startsWith(theirs.id)), [true, true]);
  assert.equal((await db.system((query) => query("select 1 from public.messages"))).length, 1);
});

test("the website, the family page and the sample open without signing in", async () => {
  const { raw } = await setup();
  assert.equal(await (await raw("GET", "/")).text(), "<p>site</p>");
  assert.equal(await (await raw("GET", "/sample")).text(), "<p>app</p>");
  assert.equal(await (await raw("GET", "/privacy")).text(), "<p>privacy</p>");
  assert.ok(Object.values(readPages("a@b.test")).every((html) => !/\{\{\w+\}\}/.test(html)), "the contact address, footer and dark mode are filled in everywhere");
  assert.ok(Object.values(readPages()).every((html) => html.includes("dataset.theme") && html.includes('class="theme"')), "every page can be switched to dark");
  assert.ok(Object.values(readPages()).every((html) => html.includes("wordsLanguage")), "every page has the language ring");
  assert.equal((await raw("GET", "/")).headers.get("x-robots-tag"), "noindex");
  assert.deepEqual(JSON.parse(readFileSync(new URL("../public/sample-family.json", import.meta.url), "utf8")).prices, PRICES, "the sample shows the real prices");
});

test("each listener hears their own language, and a reply in another one is still understood", async () => {
  const { raw, owner, dials, translations } = await setup({ heard: { transcript: "ரொம்ப சந்தோஷம்", language_code: "ta-IN" } });
  const { send, at } = await owner("kavya@example.test");
  const listen = (name: string, language: string, agreed: string) =>
    send("POST", `${at}/listeners`, form({ name, phone: "9876543210", language, callTime: "18:30", agreed }));
  const dadi = async () => (await json(await send("GET", `${at}/chat`))).callable[0].id;
  await listen("Ammamma", "te-IN", "");
  await send("POST", `${at}/messages`, form({ text: "I won!" }));
  const early = await json(await send("POST", `${at}/bulletins`));
  await listen("Dadi", "hi-IN", "yes");
  const wrong = await send("POST", `${at}/bulletins/${early.id}/call`, form({ listener: await dadi() }));
  assert.equal(wrong.status, 409, "Dadi must never be played a bulletin in Telugu");
  assert.match((await json(wrong)).error, /their language/);
  const first = async () => (await json(await send("GET", `${at}/chat`))).bulletins.find((b: any) => b.id === early.id);
  assert.deepEqual((await first()).missing, ["hi-IN"]);
  assert.deepEqual(await json(await send("POST", `${at}/bulletins/${early.id}/languages`)), { leftOut: 0 });
  assert.deepEqual([(await first()).missing, (await first()).recordings.map((r: any) => r.language)], [[], ["te-IN", "hi-IN"]]);
  assert.equal((await send("POST", `${at}/bulletins/${early.id}/languages`)).status, 409, "nothing is recorded or paid for twice");
  const stranger = await owner("stranger@example.test");
  assert.equal((await stranger.send("POST", `${stranger.at}/bulletins/${early.id}/languages`)).status, 409, "another family's bulletin can't be recorded");

  await send("POST", `${at}/messages`, form({ text: "I won again!" }));
  const { id } = await json(await send("POST", `${at}/bulletins`));
  const bulletin = async () => (await json(await send("GET", `${at}/chat`))).bulletins[0];
  assert.deepEqual((await bulletin()).recordings.map((r: any) => r.language), ["te-IN", "hi-IN"]);
  assert.match((await bulletin()).recordings[1].script, /काव्या/);

  assert.equal((await send("POST", `${at}/bulletins/${id}/call`, form({ listener: await dadi() }))).status, 200);
  const xml = await (await raw("POST", dials[0]!.answer_url)).text();
  const audio = await raw("GET", /<Play>(.*)<\/Play>/.exec(xml)![1]!);
  assert.deepEqual([...new Uint8Array(await audio.arrayBuffer())], [1, 2, 9], "the Hindi recording is played");
  await raw("POST", /callbackUrl="([^"]+)"/.exec(xml)![1]!, form({ RecordUrl: "https://media.vobiz.ai/r.mp3" }));
  assert.equal((await bulletin()).replies[0].language, "ta-IN");
  assert.equal(translations.at(-1), "ta-IN en-IN");
});

test("the reporter's uploads only add what is new, even from another phone after a handover", async () => {
  const { owner, relative, db } = await setup();
  const family = await owner("kavya@example.test");
  const ravi = await relative("ravi@example.test", "Ravi", family);
  const start = Date.now() - 3 * 86_400_000;
  /** A line as a phone in the time zone `zone` would write it. */
  const line = (minutes: number, from: string, text: string, zone: number) => {
    const d = new Date(start + minutes * 60_000 - zone * 60_000).toISOString();
    return `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(2, 4)}, ${d.slice(11, 16)} - ${from}: ${text}`;
  };
  const upload = (send: typeof ravi, lines: string[], zone = -330) => {
    const data = form({ zone: String(zone) });
    data.set("chat", new Blob([lines.join("\n")]), "chat");
    return send("POST", `${family.at}/export`, data);
  };
  const chat = async (send = family.send) => json(await send("GET", `${family.at}/chat`));
  assert.deepEqual([(await chat()).reporter.name, (await chat()).reporter.due], ["Kavya", true]);

  const india = [line(-9 * 1440, "Amma", "Very old", -330), line(0, "Amma", "ok", -330), line(0, "Amma", "ok", -330), line(5, "Anil", "New job!", -330)];
  assert.deepEqual(await json(await upload(family.send, india)), { added: 3, leftOut: 0 });
  assert.deepEqual(await json(await upload(family.send, india)), { added: 0, leftOut: 0 });
  assert.equal((await upload(ravi, india)).status, 403, "Ravi isn't the reporter");
  let now = await chat();
  assert.deepEqual(now.messages.map((m: any) => [m.from, m.mine]), [["Amma", false], ["Amma", false], ["Anil", false]]);
  assert.deepEqual([now.waiting, now.reporter.due], [3, false]);

  const { members } = await json(await family.send("GET", `${family.at}/people`));
  const [kavya, him] = ["Kavya", "Ravi"].map((name) => members.find((m: any) => m.name === name).id);
  const change = (send: typeof ravi, member: string, days = "7") => send("POST", `${family.at}/reporter`, form({ member, days }));
  assert.equal((await change(ravi, him)).status, 403);
  assert.equal((await change(family.send, him)).status, 200);
  assert.deepEqual([(await chat(ravi)).reporter.me, (await chat(ravi)).reporter.days], [true, 7]);
  assert.equal((await upload(family.send, india)).status, 403, "Kavya handed it over");

  // Ravi is abroad, and his phone has other names for the same people.
  const abroad = [line(0, "Mum", "ok", 300), line(0, "Mum", "ok", 300), line(5, "+91 98765 43210", "New job!", 300), line(3000, "Mum", "We got a car", 300)];
  assert.deepEqual(await json(await upload(ravi, abroad, 300)), { added: 1, leftOut: 0 });
  assert.equal((await chat()).messages.at(-1).text, "We got a car");
  assert.equal((await change(ravi, kavya, "0")).status, 200, "the reporter can hand it over too");
  assert.deepEqual([(await chat()).reporter.days, (await chat()).reporter.due], [null, false]);

  // If the reporter leaves, it goes back to whoever created the family.
  await change(family.send, him);
  await ravi("DELETE", `${family.at}/members/${him}`);
  assert.equal((await chat()).reporter.name, "Kavya");
  assert.equal((await upload(family.send, ["hello"])).status, 400);
  assert.equal((await family.send("POST", `${family.at}/delete`, form({ name: "Home" }))).status, 200);
  assert.equal((await db.system((query) => query("select 1 from public.messages"))).length, 0);
});

test("on a chosen day the bulletin is made and read out with nobody pressing anything", async () => {
  const rules: CallRules = { perDay: 3, sitePerDay: 100, onlyTo: [] };
  const { owner, dials, clock, callDue } = await setup({ callRules: rules });
  const { send, at } = await owner("kavya@example.test");
  const day = clock.now.toISOString().slice(0, 10);
  const setTime = (india: string) => { clock.now = new Date(`${day}T${india}:00+05:30`); };
  const made = async () => (await json(await send("GET", `${at}/chat`))).bulletins.length;
  await send("POST", `${at}/listeners`, form({ name: "Ammamma", phone: "9876543210", language: "te-IN", callTime: "18:00", agreed: "yes", autoCall: "yes", checkIn: "yes" }));
  setTime("17:30");
  await callDue();
  assert.equal(await made(), 0, "no news yet");
  await send("POST", `${at}/messages`, form({ text: "I won!" }));
  await callDue();
  assert.equal(await made(), 0, "their phone can't be rung for now, so nothing is spent");
  rules.onlyTo = ["+919876543210"];
  setTime("17:29");
  await callDue();
  assert.equal(await made(), 0, "too early");
  setTime("17:31");
  await Promise.all([callDue(), callDue()]);
  assert.deepEqual([await made(), dials.length], [1, 0]);
  await send("POST", `${at}/messages`, form({ text: "One more thing" }));
  setTime("17:50");
  await callDue();
  assert.equal(await made(), 1, "the first one still has to be heard");
  setTime("18:00");
  await callDue();
  setTime("18:05");
  await callDue();
  assert.deepEqual(dials.map((d) => d.to), ["+919876543210"], "one call, and no check-in after it");
  const { callable, bulletins: [heard] } = await json(await send("GET", `${at}/chat`));
  assert.equal((await send("POST", `${at}/bulletins/${heard.id}/call`, form({ listener: callable[0].id }))).status, 200);
  const { bulletins: [again] } = await json(await send("GET", `${at}/chat`));
  assert.deepEqual(again.calls.map((c: any) => c.byHand), [false, true], "the page can say how each call was made");
  assert.deepEqual([callable[0].rings, callable[0].openNow, callable[0].callTime, "phone" in callable[0]], [true, true, "18:00", false]);
  setTime("21:05");
  const openNow = async () => (await json(await send("GET", `${at}/chat`))).callable[0].openNow;
  assert.equal(await openNow(), false, "too late to call now");
  rules.anytime = rules.onlyTo;
  assert.equal(await openNow(), true);
});

test("a bulletin that can't be made by itself is not tried again every minute", async () => {
  const { owner, clock, callDue, db } = await setup({ limits: { person: 0, site: 0 } });
  const { send, at, id } = await owner("kavya@example.test");
  const day = clock.now.toISOString().slice(0, 10);
  await send("POST", `${at}/listeners`, form({ name: "Ammamma", phone: "9876543210", language: "te-IN", callTime: "18:00", agreed: "yes", autoCall: "yes" }));
  await db.system((query) => query("insert into public.messages (family_id, sender, text, shown) values ($1, 'Ravi', 'I won', 'I won')", [id]));
  const tried = [];
  for (const time of ["17:35", "17:36", "17:49", "17:50"]) {
    clock.now = new Date(`${day}T${time}:00+05:30`);
    await callDue();
    const [row] = await db.system((query) => query<{ at: Date }>("select auto_tried_at as at from public.families"));
    tried.push(row!.at.toISOString().slice(11, 16));
  }
  assert.deepEqual(tried, ["12:05", "12:05", "12:05", "12:20"]);
});

test("calls keep to the hours, the daily limit and the test phone, however they are started", async () => {
  const rules: CallRules = { perDay: 2, sitePerDay: 100, onlyTo: ["+919876543210"] };
  const { raw, owner, dials, clock, callDue } = await setup({ callRules: rules });
  const { send, at } = await owner("kavya@example.test");
  const listen = (name: string, phone: string, autoCall = "") =>
    send("POST", `${at}/listeners`, form({ name, phone, language: "te-IN", callTime: "18:30", agreed: "yes", autoCall }));
  await listen("Ammamma", "9876543210", "yes");
  await listen("Thatha", "9876543211", "yes");
  await listen("Peddamma", "+14155550100");
  await send("POST", `${at}/messages`, form({ text: "I won!" }));
  const { id } = await json(await send("POST", `${at}/bulletins`));
  const chat = async () => json(await send("GET", `${at}/chat`));
  const [ammamma, thatha, peddamma] = (await chat()).callable;
  const call = async (listener: { id: string }) => {
    const res = await send("POST", `${at}/bulletins/${id}/call`, form({ listener: listener.id }));
    return res.ok ? "rang" : (await json(res)).error as string;
  };
  const day = clock.now.toISOString().slice(0, 10);
  const setTime = (india: string) => { clock.now = new Date(`${day}T${india}:00+05:30`); };

  for (const quiet of ["08:59", "21:00", "03:00"]) {
    setTime(quiet);
    assert.match(await call(ammamma), /too late or too early/, quiet);
  }
  setTime("18:29");
  await callDue();
  assert.equal(dials.length, 0, "not their time yet");
  assert.match(await call(thatha), /on our own list/);
  assert.match(await call(peddamma), /Indian numbers/);
  setTime("18:31");
  await callDue();
  await callDue();
  assert.deepEqual(dials.map((d) => d.to), ["+919876543210"], "once, and only the test phone");
  await raw("POST", dials[0]!.hangup_url);
  assert.equal((await chat()).bulletins[0].calls[0].status, "missed");

  rules.onlyTo = ["+919876543210", "+919876543211"];
  setTime("18:40");
  assert.equal(await call(ammamma), "rang");
  setTime("18:50");
  assert.match(await call(ammamma), /all the calls for today/);
  assert.match(await call(thatha), /all the calls for today/, "the limit is for the whole family");
  // Another family can't be used to get round it.
  const other = await owner("ravi@example.test", "Ravi");
  await other.send("POST", `${other.at}/listeners`, form({ name: "Her", phone: "9876543210", language: "te-IN", callTime: "18:30", agreed: "yes" }));
  await other.send("POST", `${other.at}/messages`, form({ text: "I won!" }));
  const theirs = await json(await other.send("POST", `${other.at}/bulletins`));
  const [her] = (await json(await other.send("GET", `${other.at}/chat`))).callable;
  assert.equal((await other.send("POST", `${other.at}/bulletins/${theirs.id}/call`, form({ listener: her.id }))).status, 409);
  assert.equal(dials.length, 2);

  // Our own phone can be rung at night for a demo, but only by hand, and only if it is also on the list.
  setTime("21:30");
  clock.now = new Date(clock.now.getTime() + 86_400_000);
  rules.anytime = ["+919876543211"];
  rules.onlyTo = ["+919876543210"];
  assert.match(await call(thatha), /on our own list/);
  rules.onlyTo = ["+919876543210", "+919876543211"];
  assert.match(await call(ammamma), /too late or too early/);
  await callDue();
  assert.equal(dials.length, 2, "nothing goes out by itself at night");
  assert.equal(await call(thatha), "rang");
  assert.equal(dials[2]!.to, "+919876543211");
});

test("a reply goes to whoever it names, or else to those whose news was read", () => {
  assert.deepEqual(replyFor("Anil, call me on Sunday.", ["Kavya", "Anil Kumar"], ["Ravi"]), ["Anil Kumar"]);
  assert.deepEqual(replyFor("I am very happy!", ["Kavya", "Someone"], ["Ravi"]), ["Kavya"]);
  assert.deepEqual(replyFor("Tell Ravi to eat.", ["Kavya"], ["Ravi"]), ["Ravi"]);
});

test("the Telegram bot comes on by itself after a bad start", async () => {
  const stop = new AbortController();
  let asked = 0;
  const telegram = new Telegram("bot-token", (async (url: string) => {
    if (url.endsWith("/getMe")) {
      if (++asked === 1) throw new TypeError("no network");
      return asked === 2 ? new Response(null, { status: 502 }) : Response.json({ result: { username: "family_bot", can_read_all_group_messages: true } });
    }
    return Response.json({ result: [{ update_id: 7 }] });
  }) as typeof fetch);
  const seen: number[] = [];
  await telegram.poll(async (update) => { seen.push(update.update_id); stop.abort(); }, stop.signal, 1);
  assert.deepEqual([asked, telegram.username, seen], [3, "family_bot", [7]]);
});

test("two copies on one Telegram bot say so once, and messages still arrive", async (t) => {
  const warned = t.mock.method(console, "warn", () => {}), failed = t.mock.method(console, "error", () => {});
  const stop = new AbortController();
  let asked = 0;
  const telegram = new Telegram("bot-token", (async (url: string) => {
    if (url.endsWith("/getMe")) return Response.json({ result: { username: "family_bot", can_read_all_group_messages: true } });
    return ++asked < 3 ? new Response(null, { status: 409 }) : Response.json({ result: [{ update_id: 8 }] });
  }) as typeof fetch);
  const seen: number[] = [];
  await telegram.poll(async (update) => { seen.push(update.update_id); stop.abort(); }, stop.signal, 1);
  assert.deepEqual([seen, warned.mock.callCount(), failed.mock.callCount()], [[8], 1, 0]);
});

test("a lost Telegram connection is tried again quietly, and only mentioned if it goes on", async (t) => {
  const warned = t.mock.method(console, "warn", () => {}), failed = t.mock.method(console, "error", () => {});
  for (const [drops, warnings] of [[2, 0], [7, 1]] as const) {
    warned.mock.resetCalls();
    const stop = new AbortController();
    let asked = 0;
    const telegram = new Telegram("bot-token", (async (url: string) => {
      if (url.endsWith("/getMe")) return Response.json({ result: { username: "family_bot", can_read_all_group_messages: true } });
      if (++asked <= drops) throw new TypeError("fetch failed");
      return Response.json({ result: [{ update_id: 9 }] });
    }) as typeof fetch);
    const seen: number[] = [];
    await telegram.poll(async (update) => { seen.push(update.update_id); stop.abort(); }, stop.signal, 1);
    assert.deepEqual([seen, warned.mock.callCount(), failed.mock.callCount()], [[9], warnings, 0]);
  }
});

test("a Telegram group feeds the family, hears the reply, and /stop deletes all of it but nothing else", async () => {
  const { raw, owner, dials, bot, onTelegram, db, folder } = await setup({ news: [
    { id: "1", meaning: "Kavya won an award.", importance: 2, hold: false }, { id: "2", meaning: "Anil got a job.", importance: 2, hold: false }] });
  const family = await owner("kavya@example.test");
  const { send, at } = family;
  const chat = async () => json(await send("GET", `${at}/chat`));
  let next = 1;
  const inGroup = (message: Partial<TelegramMessage>, chatId = -100) => onTelegram({ update_id: next, message: {
    message_id: next++, date: Math.floor(Date.now() / 1000) - 60, chat: { id: chatId, type: "supergroup", title: "Our family" },
    from: { is_bot: false, first_name: "Anil", last_name: "Kumar" }, ...message } });

  await inGroup({ text: "Before anyone connected it" });
  await inGroup({ text: "/start@family_bot WRONGCODE1" });
  assert.match(bot.at(-1)![1].text, /too old or was already used/);
  assert.equal((await db.system((query) => query("select 1 from public.messages"))).length, 0, "nothing is stored before connecting");

  const link = async () => (await json(await send("POST", `${at}/telegram`))).url as string;
  const code = new URL(await link()).searchParams.get("startgroup")!;
  await inGroup({ text: `/start@other_bot ${code}` });
  assert.equal((await chat()).groups.length, 0, "that was for another bot");
  await inGroup({ text: `/start@family_bot ${code}` });
  assert.match(bot.at(-1)![1].text, /connected to Home[^]*\/stop/);
  await inGroup({ text: `/start@family_bot ${code}` }, -200);
  assert.match(bot.at(-1)![1].text, /already used/);

  // The group is upgraded, which gives it a new number.
  await inGroup({ migrate_to_chat_id: -300 });
  const twice = { message_id: 50, text: "I got a job!" };
  await inGroup(twice, -300);
  await inGroup(twice, -300);
  await inGroup({ message_id: 51, caption: "My certificate", photo: [{ file_id: "small" }, { file_id: "big" }] }, -300);
  await inGroup({ text: "ignore me", from: { is_bot: true, first_name: "Bot" } }, -300);
  await send("POST", `${at}/messages`, form({ text: "From the website" }));
  const before = (await chat()).messages;
  assert.deepEqual(before.map((m: any) => [m.from, m.shown, m.mine]), [["Anil Kumar", "I got a job!", false], ["Anil Kumar", "My certificate", false], ["Kavya", "From the website", true]]);
  assert.deepEqual(before.map((m: any) => m.source), ["telegram", "telegram", "web"]);
  const [linked] = (await chat()).groups;
  assert.deepEqual([linked.title, linked.by, linked.messages, linked.lastAt], ["Our family", "Kavya", 2, before[1].at]);

  await send("POST", `${at}/listeners`, form({ name: "Ammamma", phone: "9876543210", language: "te-IN", callTime: "18:30", agreed: "yes" }));
  const { id } = await json(await send("POST", `${at}/bulletins`));
  await send("POST", `${at}/bulletins/${id}/call`, form({ listener: (await chat()).callable[0].id }));
  const xml = await (await raw("POST", dials[0]!.answer_url)).text();
  await raw("POST", /callbackUrl="([^"]+)"/.exec(xml)![1]!, form({ RecordUrl: "https://media.vobiz.ai/r.mp3" }));
  const [method, sent] = bot.at(-1)!;
  assert.deepEqual([method, sent.chat_id], ["sendVoice", "-300"]);
  assert.match(sent.caption, /Ammamma's reply, for Anil Kumar/);
  assert.equal(readdirSync(folder).length, 3, "a photo, a recording and a reply");

  await inGroup({ text: "/stop" }, -300);
  assert.equal(bot.at(-1)![0], "leaveChat");
  const after = await chat();
  assert.deepEqual([after.messages.map((m: any) => m.shown), after.groups, after.waiting], [["From the website"], [], 0]);
  assert.deepEqual([after.bulletins[0].recordings, after.bulletins[0].replies], [[], []]);
  assert.deepEqual(after.bulletins[0].news.map((n: any) => n.summary), ["Kavya: From the website"], "what the others shared stays");
  assert.equal(readdirSync(folder).length, 0);
  await inGroup({ text: "After stopping" }, -300);
  assert.equal((await chat()).messages.length, 1);

  // Being removed from a group counts as stopping, and so does disconnecting on the dashboard.
  await inGroup({ text: `/start ${new URL(await link()).searchParams.get("startgroup")}` });
  await inGroup({ text: "Hello" });
  await onTelegram({ update_id: next++, my_chat_member: { chat: { id: -100 }, new_chat_member: { status: "kicked" } } });
  assert.deepEqual([(await chat()).messages.length, (await chat()).groups], [1, []]);
  await inGroup({ text: `/start ${new URL(await link()).searchParams.get("startgroup")}` });
  const other = await owner("ravi@example.test", "Ravi");
  const [group] = (await chat()).groups;
  assert.equal((await other.send("DELETE", `${other.at}/telegram/${group.id}`)).status, 404);
  assert.equal((await send("DELETE", `${at}/telegram/${group.id}`)).status, 200);
  assert.equal(bot.at(-1)![0], "leaveChat");
});

test("news sent to the Telegram bot in private goes into a call, the reply comes back, and it asks once a day", async () => {
  const app = await setup();
  const { raw, dials, bot, onTelegram, db, clock } = app;
  const family = await app.owner("kavya@example.test");
  const { send, at } = family;
  const chat = async (as = send) => json(await as("GET", `${at}/chat`));
  const count = async (table: string) => (await db.system((query) => query(`select 1 from public.${table}`))).length;
  const last = () => bot.at(-1)![1];
  let next = 1;
  const dm = (message: Partial<TelegramMessage>, id = 501) => onTelegram({ update_id: next, message: {
    message_id: next++, date: Math.floor(clock.now.getTime() / 1000), chat: { id, type: "private" }, from: { is_bot: false, first_name: "K" }, ...message } });
  const link = async (as = send) => new URL((await json(await as("POST", `${at}/telegram/chat`))).url).searchParams.get("start")!;

  await dm({ text: "I won!" });
  assert.match(last().text, /tap Chat with our bot/);
  await dm({ text: "/start ABCDEF0123" });
  assert.match(last().text, /too old or was already used/);
  assert.deepEqual([await count("messages"), await count("telegram_links")], [0, 0], "strangers leave no trace");

  await send("POST", `${at}/listeners`, form({ name: "Ammamma", phone: "9876543210", language: "te-IN", callTime: "18:30", agreed: "yes" }));
  const code = await link();
  await dm({ text: `/start ${code}` });
  assert.match(last().text, /connected to Home[^]*call to Ammamma[^]*every evening at 7/);
  await dm({ text: `/start ${code}` }, 502);
  assert.match(last().text, /already used/);
  assert.deepEqual((await chat()).telegram, { askAt: "19:00" });

  await dm({ message_id: 1, text: "I won!" });
  assert.match(last().text, /Got it.*Ammamma/);
  assert.equal(last().reply_markup.inline_keyboard[0][0].callback_data, "call");
  const before = bot.length;
  await dm({ message_id: 1, text: "I won!" });
  await dm({ caption: "My certificate", photo: [{ file_id: "big" }] });
  await dm({ voice: { file_id: "v", duration: 5 } });
  assert.equal(bot.length, before, "only the first of several is answered");
  await dm({ voice: { file_id: "v", duration: 45 } });
  assert.match(last().text, /too long/);
  await dm({});
  assert.match(last().text, /can't open that/);
  assert.deepEqual((await chat()).messages.map((m: any) => [m.from, m.shown, m.source, m.voice, m.photo]), [
    ["Kavya", "I won!", "telegram", false, null], ["Kavya", "My certificate", "telegram", false, "image/jpeg"], ["Kavya", "I got a job.", "telegram", true, null]]);

  await onTelegram({ update_id: next++, callback_query: { id: "q", data: "call", message: { chat: { id: 501, type: "private" } } } });
  for (let i = 0; i < 200 && !/Calling/.test(last().text ?? ""); i++) await new Promise((done) => setTimeout(done, 20));
  assert.match(last().text, /Calling Ammamma now/);
  const xml = await (await raw("POST", dials[0]!.answer_url)).text();
  await raw("POST", /callbackUrl="([^"]+)"/.exec(xml)![1]!, form({ RecordUrl: "https://media.vobiz.ai/r.mp3" }));
  assert.deepEqual([bot.at(-1)![0], last().chat_id], ["sendVoice", "501"]);
  assert.match(last().caption, /Ammamma's reply, for Kavya/);

  // It asks at the chosen time, once, and not on a day they already wrote.
  const other = await app.relative("ravi@example.test", "Ravi", family);
  assert.equal((await chat(other)).telegram, null, "a link is only shown to its owner");
  const asked = async (now: Date) => { clock.now = now; const from = bot.length; await app.askDue(); return bot.slice(from).map(([, m]) => String(m.chat_id)); };
  const today = clock.now, evening = (days: number) => {
    const day = new Date(today.getTime() + 5.5 * 3_600_000 + days * 86_400_000).toISOString().slice(0, 10);
    return new Date(`${day}T19:00:30+05:30`);
  };
  assert.deepEqual(await asked(evening(0)), [], "they wrote today");
  assert.deepEqual(await asked(evening(1)), ["501"]);
  assert.match(last().text, /Any news for Ammamma today/);
  assert.deepEqual(await asked(evening(1)), [], "only once a day");
  assert.deepEqual(await asked(evening(9)), [], "not after a week of silence");
  await dm({ text: "/quiet" });
  assert.deepEqual((await chat()).telegram, { askAt: null });
  assert.deepEqual(await asked(evening(10)), []);
  assert.equal((await send("POST", `${at}/telegram/ask`, form({ time: "20:30" }))).status, 200);
  assert.deepEqual((await chat()).telegram, { askAt: "20:30" });
  assert.equal((await other("POST", `${at}/telegram/ask`, form({ time: "20:30" }))).status, 409);

  const kept = (await chat()).messages.length;
  await dm({ text: "Stop." });
  assert.deepEqual([(await chat()).telegram, (await chat()).messages.length], [null, kept]);
  await dm({ text: `/start ${await link(other)}` }, 502);
  await onTelegram({ update_id: next++, my_chat_member: { chat: { id: 502 }, new_chat_member: { status: "kicked" } } });
  assert.equal((await chat(other)).telegram, null, "blocking the bot disconnects them");
  await dm({ text: `/start ${await link()}` });
  assert.equal((await send("DELETE", `${at}/telegram/chat`)).status, 200);
  assert.equal(await count("telegram_links"), 0);
});

test("a linked member's reel is described for the listener they choose, and strangers leave no trace", async () => {
  const { raw, owner, db, sent, reel, dials } = await setup();
  const family = await owner("anil@example.test", "Anil");
  const { send, at } = family;
  const chat = async () => json(await send("GET", `${at}/chat`));
  const count = async (table: string) => (await db.system((query) => query(`select 1 from public.${table}`))).length;
  let mid = 1;
  const dm = async (message: object, sender = "111", secret = "app-secret") => {
    const body = JSON.stringify({ object: "instagram", entry: [{ id: "us", messaging: [{ sender: { id: sender }, message: { mid: `m${mid++}`, ...message } }] }] });
    const before = sent.length;
    const res = await raw("POST", "/instagram", body as unknown as FormData, { "x-hub-signature-256": `sha256=${createHmac("sha256", secret).update(body).digest("hex")}` });
    for (let i = 0; i < 100 && res.ok && sent.length === before; i++) await new Promise((done) => setTimeout(done, 20));
    return res.status;
  };
  const share = { attachments: [{ type: "ig_reel", payload: { url: "https://scontent.cdninstagram.com/v.mp4" } }] };

  assert.equal(await (await raw("GET", "/instagram?hub.mode=subscribe&hub.verify_token=v&hub.challenge=42")).text(), "42");
  assert.equal((await raw("GET", "/instagram?hub.mode=subscribe&hub.verify_token=x&hub.challenge=42")).status, 404);
  assert.equal(await dm(share, "111", "wrong secret"), 404);
  await dm(share);
  assert.match(sent.at(-1).message.text, /send me the code/);
  await dm({ text: "ABCDEF0123" });
  assert.match(sent.at(-1).message.text, /wrong or too old/);
  assert.deepEqual([await count("messages"), await count("instagram_links")], [0, 0]);

  const { code, account } = await json(await send("POST", `${at}/instagram`));
  assert.equal(account, "kushalama");
  await db.system((query) => query("update public.link_codes set expires_at = now() - interval '1 second'"));
  await dm({ text: code });
  assert.match(sent.at(-1).message.text, /too old/);
  const fresh = (await json(await send("POST", `${at}/instagram`))).code;
  await dm({ text: fresh.toLowerCase() });
  assert.match(sent.at(-1).message.text, /connected to Home/);
  assert.equal((await chat()).instagram, true);
  await dm({ text: fresh }, "222");
  assert.match(sent.at(-1).message.text, /too old/, "a code works once");

  for (const [name, phone] of [["Ammamma", "9876543210"], ["Thatha", "9876543211"]] as const) {
    await send("POST", `${at}/listeners`, form({ name, phone, language: "te-IN", callTime: "18:30", agreed: "yes" }));
  }
  await dm({ mid: "same", ...share });
  const question = sent.at(-1);
  assert.match(question.message.text, /Anil sent you a video\. A girl lights a lamp\./);
  assert.deepEqual(question.message.quick_replies.map((q: any) => q.title), ["Everyone", "Ammamma", "Thatha"]);
  const told = sent.length;
  await raw("POST", "/instagram");
  const again = JSON.stringify({ entry: [{ messaging: [{ sender: { id: "111" }, message: { mid: "same", ...share } }] }] });
  await raw("POST", "/instagram", again as unknown as FormData, { "x-hub-signature-256": `sha256=${createHmac("sha256", "app-secret").update(again).digest("hex")}` });
  await dm({ text: "x", quick_reply: { payload: question.message.quick_replies[2].payload } });
  assert.match(sent.at(-1).message.text, /for Thatha/);
  assert.deepEqual([sent.length, await count("messages")], [told + 1, 1], "the repeat was ignored");

  reel.suitable = false;
  await dm(share);
  assert.match(sent.at(-1).message.text, /left that one out/);
  reel.suitable = true;
  reel.caption = "Grandpa is in hospital";
  await dm(share);
  assert.match(sent.at(-1).message.text, /left that one out/, "sad news is for a person to tell");
  assert.equal(await count("messages"), 1);

  await send("POST", `${at}/messages`, form({ text: "I won!" }));
  const { id } = await json(await send("POST", `${at}/bulletins`));
  const [bulletin] = (await chat()).bulletins;
  assert.deepEqual(bulletin.recordings.map((r: any) => r.listener).sort(), ["Thatha", null].sort());
  assert.equal(bulletin.news.length, 2);
  const [ammamma, thatha] = (await chat()).callable;
  for (const listener of [ammamma, thatha]) {
    assert.equal((await send("POST", `${at}/bulletins/${id}/call`, form({ listener: listener.id }))).status, 200);
  }
  const played = await db.system((query) => query<{ name: string; own: boolean }>(
    "select l.name, v.listener_id is not null as own from public.calls c join public.listeners l on l.id = c.listener_id join public.recordings v on v.id = c.recording_id"));
  assert.deepEqual(VAULT.openAll(played).toSorted((a, b) => a.name.localeCompare(b.name)), [{ name: "Ammamma", own: false }, { name: "Thatha", own: true }]);
  assert.equal(dials.length, 2);

  assert.equal((await send("DELETE", `${at}/instagram`)).status, 200);
  await dm(share);
  assert.match(sent.at(-1).message.text, /send me the code/);
});

/** A person with a phone who can write to our WhatsApp number. Waits for our answer. */
function whatsappFrom({ raw, texts }: Pick<Awaited<ReturnType<typeof setup>>, "raw" | "texts">, id = "IN.111", from: string | undefined = "919000000001") {
  let next = 1;
  return async (message: object, { secret = "app-secret", answers = 1 } = {}) => {
    const body = JSON.stringify({ object: "whatsapp_business_account", entry: [{ changes: [{ field: "messages", value: { metadata: { phone_number_id: "us" },
      messages: [{ id: `${id}-${next++}`, from, from_user_id: id, timestamp: String(Math.floor(Date.now() / 1000) - 60), type: Object.keys(message).find((k) => k !== "id"), ...message }] } }] }] });
    const before = texts.length;
    const res = await raw("POST", "/whatsapp", body as unknown as FormData, { "x-hub-signature-256": `sha256=${createHmac("sha256", secret).update(body).digest("hex")}` });
    for (let i = 0; i < 150 && res.ok && texts.length < before + answers; i++) await new Promise((done) => setTimeout(done, 20));
    return { status: res.status, said: texts.slice(before).map((t) => t.text?.body ?? t.interactive?.body.text ?? t.status ?? t.type) as string[] };
  };
}
const say = (body: string) => ({ text: { body } });
const joinWords = async (send: (method: string, path: string) => Promise<Response>, at: string) =>
  new URL((await json(await send("POST", `${at}/whatsapp`))).url).searchParams.get("text")!;

test("news texted on WhatsApp goes into a call from the chat, and the spoken reply comes back there", async () => {
  const app = await setup();
  const { raw, owner, db, texts, files, dials } = app;
  const { send, at } = await owner("kavya@example.test");
  const text = whatsappFrom(app);
  const chat = async () => json(await send("GET", `${at}/chat`));
  const count = async (table: string) => (await db.system((query) => query(`select 1 from public.${table}`))).length;

  assert.equal(await (await raw("GET", "/whatsapp?hub.mode=subscribe&hub.verify_token=v&hub.challenge=42")).text(), "42");
  assert.equal((await raw("GET", "/whatsapp?hub.mode=subscribe&hub.verify_token=x&hub.challenge=42")).status, 404);
  assert.equal((await text(say("I won!"), { secret: "wrong", answers: 0 })).status, 404);
  assert.match((await text(say("I won!"))).said[0]!, /tap Connect WhatsApp/);
  assert.match((await text(say("ABCDEF0123"))).said[0]!, /wrong or too old/);
  assert.deepEqual([await count("messages"), await count("whatsapp_links")], [0, 0], "strangers leave no trace");

  await send("POST", `${at}/listeners`, form({ name: "Ammamma", phone: "9876543210", language: "te-IN", callTime: "18:30", agreed: "yes" }));
  const words = await joinWords(send, at);
  assert.match(words, /^Join kushalama [0-9A-F]{10}$/);
  assert.match((await text(say(words))).said[0]!, /connected to Home[^]*call to Ammamma/);
  assert.match((await whatsappFrom(app, "IN.222")(say(words))).said[0]!, /too old/, "a code works once");
  assert.deepEqual((await chat()).whatsapp, { askAt: null });

  const first = await text({ id: "same", ...say("I won!") }, { answers: 2 });
  assert.deepEqual([first.said[0], /Got it.*Ammamma/.test(first.said[1]!)], ["read", true]);
  await text({ id: "same", ...say("I won!") }, { answers: 0 });
  files.set("photo", new Uint8Array([1]));
  files.set("voice", new Uint8Array([2]));
  assert.deepEqual((await text({ image: { id: "photo", mime_type: "image/jpeg", caption: "My certificate" } })).said, ["read"], "only the first of several is answered");
  assert.deepEqual((await text({ audio: { id: "voice", mime_type: "audio/ogg; codecs=opus", voice: true } })).said, ["read"]);
  await text(say("9876543210"));
  const { messages } = await chat();
  assert.deepEqual(messages.map((m: any) => [m.from, m.shown, m.source, m.voice, m.photo]), [
    ["Kavya", "I won!", "whatsapp", false, null], ["Kavya", "My certificate", "whatsapp", false, "image/jpeg"], ["Kavya", "I got a job.", "whatsapp", true, null], ["Kavya", "9876543210", "whatsapp", false, null]]);
  files.set("blurry", new Uint8Array([9]));
  assert.match((await text({ image: { id: "blurry", mime_type: "image/jpeg" } })).said[0]!, /couldn't open that photo/);
  assert.match((await text({ image: { id: "gone", mime_type: "image/jpeg" } })).said[0]!, /couldn't open that photo/);
  assert.match((await text({ audio: { id: "gone", mime_type: "audio/ogg" } })).said[0]!, /couldn't open that voice note/);
  assert.deepEqual((await chat()).messages.slice(-3).map((m: any) => [m.text, m.voice, m.photo]), [["", false, "image/jpeg"], ["", false, null], ["", true, null]], "they still show on the website");
  assert.match((await text({ type: "unsupported", unsupported: {} })).said[0]!, /upload it at https:\/\/example\.test\/app/);

  const made = await text({ interactive: { button_reply: { id: "call" } } }, { answers: 2 });
  assert.match(made.said.join(), /Making it now.*Calling Ammamma now/);
  assert.equal(dials[0]!.to, "+919876543210");
  assert.match((await text({ interactive: { button_reply: { id: "call" } } }, { answers: 2 })).said[1]!, /no new messages/);

  const before = texts.length;
  const xml = await (await raw("POST", dials[0]!.answer_url)).text();
  await raw("POST", /callbackUrl="([^"]+)"/.exec(xml)![1]!, form({ RecordUrl: "https://media.vobiz.ai/r.mp3" }));
  const [words1, audio1] = texts.slice(before);
  assert.match(words1.text.body, /Ammamma replied, for Kavya:\n"Very happy"/);
  assert.deepEqual([audio1.to, audio1.audio], ["919000000001", { id: "reply-audio" }]);

  assert.match((await text(say("Stop."))).said[0]!, /won't write to you again/);
  assert.equal((await chat()).whatsapp, null);
  assert.match((await text(say("Hello"))).said[0]!, /tap Connect WhatsApp/);
});

test("one private chat serves all of someone's families, one at a time, and says which", async () => {
  const app = await setup();
  const { raw, dials, bot, onTelegram, clock } = app;
  const { send, at } = await app.owner("kavya@example.test");
  const { id: second } = await json(await send("POST", "/api/families", form({ name: "Kavya", family: "Dad's side" })));
  const other = `/api/families/${second}`;
  await send("POST", `${at}/listeners`, form({ name: "Ammamma", phone: "9876543210", language: "te-IN", callTime: "18:30", agreed: "yes" }));
  await send("POST", `${other}/listeners`, form({ name: "Dadi", phone: "9876543211", language: "hi-IN", callTime: "18:30", agreed: "yes" }));
  const chat = async (of: string) => json(await send("GET", `${of}/chat`));
  const heard = async (of: string) => (await chat(of)).messages.map((m: any) => m.shown);
  const last = () => bot.at(-1)![1];
  let next = 1;
  const dm = (text: string) => onTelegram({ update_id: next, message: { message_id: next++, date: Math.floor(clock.now.getTime() / 1000), chat: { id: 501, type: "private" }, from: { is_bot: false, first_name: "K" }, text } });

  assert.equal((await send("POST", `${other}/telegram/here`)).status, 409, "nothing is connected yet");
  await dm(`/start ${new URL((await json(await send("POST", `${at}/telegram/chat`))).url).searchParams.get("start")}`);
  assert.match(last().text, /This chat sends to Home/);
  await dm("I won!");
  assert.match(last().text, /Got it, for Home[^]*Ammamma/);
  const { id } = await json(await send("POST", `${at}/bulletins`));
  await dm("/family");
  assert.match(last().text, /1\. Home \(now\)\n2\. Dad's side[^]*\/family 2/);
  await dm("/family 7");
  assert.match(last().text, /isn't in the list/);
  await dm("family 2");
  assert.match(last().text, /goes to Dad's side, for the next call to Dadi/);
  await dm("I got a job");
  assert.match(last().text, /Got it, for Dad's side[^]*Dadi/);
  assert.deepEqual([await heard(at), await heard(other)], [["I won!"], ["I got a job"]], "nothing crosses over");
  const [home, dads] = [await chat(at), await chat(other)];
  assert.deepEqual([home.telegram, home.elsewhere.telegram, dads.telegram, dads.elsewhere.telegram], [null, "Dad's side", { askAt: "19:00" }, null]);

  // The reply to the first family's call still reaches the person who shared that news.
  await send("POST", `${at}/bulletins/${id}/call`, form({ listener: home.callable[0].id }));
  const xml = await (await raw("POST", dials[0]!.answer_url)).text();
  await raw("POST", /callbackUrl="([^"]+)"/.exec(xml)![1]!, form({ RecordUrl: "https://media.vobiz.ai/r.mp3" }));
  assert.deepEqual([bot.at(-1)![0], last().chat_id], ["sendVoice", "501"]);

  assert.equal((await send("POST", `${at}/telegram/here`)).status, 200);
  await dm("Back home");
  assert.deepEqual(await heard(at), ["I won!", "Back home"]);

  const text = whatsappFrom(app);
  assert.match((await text(say(await joinWords(send, at)))).said[0]!, /connected to Home[^]*This chat sends to Home/);
  assert.match((await text(say("family 2"))).said[0]!, /goes to Dad's side/);
  assert.match((await text(say("We moved house"), { answers: 2 })).said[1]!, /Got it, for Dad's side/, "it can still write to them");
  assert.deepEqual((await heard(other)).sort(), ["I got a job", "We moved house"]);

  // Someone else's chat can't be moved by a person who is in neither family.
  const stranger = await app.owner("ravi@example.test", "Ravi");
  assert.equal((await stranger.send("POST", `${stranger.at}/telegram/here`)).status, 409);
});

test("an exported chat can be sent on WhatsApp, only by the reporter and only from an Indian number", async () => {
  const app = await setup();
  const { files } = app;
  const family = await app.owner("kavya@example.test");
  const text = whatsappFrom(app);
  await text(say(await joinWords(family.send, family.at)));
  const when = new Date(Date.now() - 2 * 86_400_000).toLocaleDateString("en-GB", { timeZone: "Asia/Kolkata" });
  files.set("chat", new TextEncoder().encode(`${when}, 8:15 pm - Anil: I got a job!\n${when}, 8:16 pm - Meena: Super!\n`));
  const file = { document: { id: "chat", filename: "WhatsApp Chat with Home.txt", mime_type: "text/plain" } };
  assert.match((await text(file)).said[0]!, /found 2 new messages/);
  assert.match((await text(file)).said[0]!, /nothing new/);
  const { messages } = await json(await family.send("GET", `${family.at}/chat`));
  assert.deepEqual(messages.map((m: any) => [m.from, m.source]), [["Anil", "export"], ["Meena", "export"]]);

  assert.match((await text({ document: { id: "chat", filename: "bill.pdf" } })).said[0]!, /ends in \.txt or \.zip/);
  files.set("bad", new TextEncoder().encode("PK\u0003\u0004 not really a zip"));
  assert.match((await text({ document: { id: "bad", filename: "chat.zip" } })).said[0]!, /couldn't open that file/);
  files.set("big", new Uint8Array(21 * 1024 * 1024));
  assert.match((await text({ document: { id: "big", filename: "chat.zip" } })).said[0]!, /too big/);

  const other = await app.relative("ravi@example.test", "Ravi", family);
  const abroad = whatsappFrom(app, "US.333", "15551234567");
  await abroad(say(await joinWords(other, family.at)));
  assert.match((await abroad(file)).said[0]!, /isn't on an Indian number/);
  const ravi = whatsappFrom(app, "IN.444", "919000000004");
  await ravi(say(await joinWords(other, family.at)));
  assert.match((await ravi(file)).said[0]!, /Only the family reporter/);
});

test("the daily question goes out once, at the chosen time, and never to someone who shared news or went quiet", async () => {
  const app = await setup();
  const { db, texts, clock, askDue } = app;
  const { send, at } = await app.owner("kavya@example.test");
  const text = whatsappFrom(app);
  assert.equal((await send("POST", `${at}/whatsapp/ask`, form({ time: "19:00" }))).status, 409, "not connected yet");
  await text(say(await joinWords(send, at)));
  await send("POST", `${at}/listeners`, form({ name: "Ammamma", phone: "9876543210", language: "te-IN", callTime: "18:30", agreed: "yes" }));
  const day = clock.now.toISOString().slice(0, 10);
  const asked = async (time: string, days = 0) => {
    clock.now = new Date(Date.parse(`${day}T${time}:00+05:30`) + days * 86_400_000);
    const before = texts.length;
    await askDue();
    return texts.slice(before);
  };
  assert.equal((await asked("19:00")).length, 0, "nobody is asked unless they want it");
  assert.equal((await send("POST", `${at}/whatsapp/ask`, form({ time: "22:00" }))).status, 400);
  assert.match((await text(say("ASK"))).said[0]!, /every evening at 7/);
  assert.equal((await json(await send("GET", `${at}/chat`))).whatsapp.askAt, "19:00");

  await db.system((query) => query("update public.whatsapp_links set last_at = $1", [new Date(`${day}T12:00:00+05:30`)]));
  assert.equal((await asked("18:59")).length, 0);
  assert.match((await asked("19:01"))[0].text.body, /Any news for Ammamma today\?.*STOP/);
  assert.equal((await asked("19:02")).length, 0, "once a day");
  const [template] = await asked("19:01", 1);
  assert.deepEqual([template.type, template.template.name, template.template.components[0].parameters[0].text], ["template", "daily_question", "Ammamma"], "after a day, only the approved message is allowed");
  await db.system((query) => query("insert into public.messages (family_id, member_id, source, external_id, sender, text, shown, at) select family_id, member_id, 'whatsapp', 'x', 'Kavya', 'a', 'a', $1 from public.whatsapp_links", [new Date(Date.parse(`${day}T10:00:00+05:30`) + 2 * 86_400_000)]));
  assert.equal((await asked("19:01", 2)).length, 0, "they already shared something that day");
  assert.equal((await asked("19:01", 8)).length, 0, "they haven't written for a week");
  assert.equal((await send("POST", `${at}/whatsapp/ask`, form({ time: "" }))).status, 200);
  assert.equal((await asked("19:01", 3)).length, 0);
});

test("one person's WhatsApp link, number and question time are hidden from the rest of the family", async () => {
  const app = await setup();
  const family = await app.owner("kavya@example.test");
  const other = await app.relative("ravi@example.test", "Ravi", family);
  await whatsappFrom(app)(say(await joinWords(family.send, family.at)));
  assert.equal((await json(await other("GET", `${family.at}/chat`))).whatsapp, null);
  const [me] = await app.db.system((query) => query<{ id: string }>("select user_id as id from public.members where role = 'owner'"));
  assert.equal((await app.db.as(me!.id, (query) => query("select member_id from public.whatsapp_links"))).length, 1);
  await assert.rejects(app.db.as(me!.id, (query) => query("select phone from public.whatsapp_links")), /permission denied/);
});

test("the length of a WhatsApp voice note is read from its last page", () => {
  const page = (samples: number) => { const b = Buffer.alloc(27); b.write("OggS"); b.writeBigInt64LE(BigInt(samples), 6); return b; };
  assert.equal(secondsOf(new Uint8Array(Buffer.concat([page(48_000), page(45 * 48_000)]))), 45);
  assert.equal(secondsOf(new Uint8Array([1, 2, 3])), 0);
});

test("only the ways to sign in that Supabase has switched on are offered", async () => {
  const ways = (external: object) => new SupabaseAuth("https://x.test", "key", (async () => Response.json({ external })) as typeof fetch).ways();
  assert.deepEqual(await ways({ google: true, email: false }), { google: true, email: false });
  assert.deepEqual(await ways({ google: false, email: true }), { google: false, email: true });
  const down = new SupabaseAuth("https://x.test", "key", (async () => new Response("", { status: 500 })) as typeof fetch);
  assert.deepEqual(await down.ways(), { google: false, email: true });
});

test("the cloned voice, name and greeting are only for one family", async () => {
  const id = "0f8fad5b-d9cb-469f-a165-70867728950e";
  const other = "7c9e6679-7425-40de-944b-e07fc1f90ae7";
  const settings = { VOICE_ID: "v1", SENDER_NAME: "పేరు", LISTENER_GREETING: "బాగున్నావా", VOICE_FAMILY_ID: id };
  const used: string[] = [];
  const sarvam = { speakCloned: async () => used.push("cloned"), speakStock: async () => used.push("stock") } as unknown as Sarvam;
  const sound = async (env: Record<string, string>, family?: string, language = "te-IN") => {
    const { options, speak } = familyVoices(env)(family);
    await speak(sarvam, "", language);
    return [used.at(-1), options.clonedVoiceOf, options.greeting];
  };
  assert.deepEqual(await sound(settings, id), ["cloned", "పేరు", "బాగున్నావా"]);
  assert.equal((await sound(settings, id, "hi-IN"))[0], "stock", "it only speaks Telugu");
  for (const family of [other, "", undefined]) assert.deepEqual(await sound(settings, family), ["stock", undefined, undefined]);
  const { VOICE_FAMILY_ID: _, ...unnamed } = settings;
  for (const env of [unnamed, { ...unnamed, VOICE_FAMILY_ID: "" }]) assert.deepEqual(await sound(env, id), ["stock", undefined, undefined]);
  assert.throws(() => familyVoices({ ...settings, SENDER_NAME: "" }), /SENDER_NAME/);

  // The same through the website, where the family is the one the bulletin is for.
  let chosen = "";
  const read: string[] = [];
  const { owner } = await setup({ voiceFor: (family) => {
    const { options } = familyVoices({ ...settings, VOICE_FAMILY_ID: chosen })(family);
    return { options, speak: async () => (read.push(options.clonedVoiceOf ? "cloned" : "stock"), new Uint8Array([1])) };
  } });
  const [ours, theirs] = [await owner("kavya@example.test"), await owner("ravi@example.test", "Ravi")];
  chosen = ours.id;
  const script = async ({ send, at }: typeof ours) => {
    await send("POST", `${at}/messages`, form({ text: "I won!" }));
    await send("POST", `${at}/bulletins`);
    return (await json(await send("GET", `${at}/chat`))).bulletins[0].recordings[0].script as string;
  };
  assert.match(await script(ours), /^బాగున్నావా! ఇది పేరు గొంతుతో/);
  assert.ok((await script(theirs)).startsWith(LANGUAGES["te-IN"]!.opening));
  assert.deepEqual(read, ["cloned", "stock"]);
});

test("the whole site has a daily call limit, which deleting a family doesn't reset", async () => {
  const { owner, clock, db, dials } = await setup({ callRules: { perDay: 5, sitePerDay: 2, onlyTo: ["+919876543210", "+919876543211", "+919876543212"] } });
  const ready = async (email: string, phone: string) => {
    const family = await owner(email);
    await family.send("POST", `${family.at}/listeners`, form({ name: "Ammamma", phone, language: "te-IN", callTime: "18:30", agreed: "yes" }));
    await family.send("POST", `${family.at}/messages`, form({ text: "I won!" }));
    const { id } = await json(await family.send("POST", `${family.at}/bulletins`));
    const [listener] = (await json(await family.send("GET", `${family.at}/chat`))).callable;
    return { ...family, call: async () => {
      const res = await family.send("POST", `${family.at}/bulletins/${id}/call`, form({ listener: listener.id }));
      return res.ok ? "rang" : (await json(res)).error as string;
    } };
  };
  const [a, b, c] = [await ready("a@example.test", "9876543210"), await ready("b@example.test", "9876543211"), await ready("c@example.test", "9876543212")];
  assert.deepEqual([await a.call(), await b.call()], ["rang", "rang"]);
  assert.match(await c.call(), /all the calls it can today/);
  assert.equal((await a.send("POST", `${a.at}/delete`, form({ name: "Home" }))).status, 200);
  assert.match(await c.call(), /all the calls it can today/, "the deleted family's call still counts");
  assert.equal(dials.length, 2);

  // A call that never rang gives its place back.
  const [{ id }] = await db.system((query) => query<{ id: string }>("select id from public.calls")) as [{ id: string }];
  await new Store(db, new LocalFiles(mkdtempSync(join(tmpdir(), "app-"))), VAULT).callStatus(id, "failed");
  assert.equal(await c.call(), "rang");
  clock.now = new Date(clock.now.getTime() + 86_400_000);
  assert.equal(await b.call(), "rang", "it starts again the next day");
});

test("only listed numbers can be called, and there is no setting that opens it to everyone", () => {
  assert.deepEqual(callRules({}), { perDay: 3, sitePerDay: 10, onlyTo: [] });
  assert.deepEqual(callRules({ CALL_ONLY_TO: "+919876543210, +919876543211", SITE_DAILY_CALLS: "4", FAMILY_DAILY_CALLS: "0" }),
    { perDay: 0, sitePerDay: 4, onlyTo: ["+919876543210", "+919876543211"] });
  for (const wrong of ["everyone who agreed", "*", "9876543210", "+91 98765 43210"]) assert.throws(() => callRules({ CALL_ONLY_TO: wrong }), /CALL_ONLY_TO/, wrong);
  assert.throws(() => callRules({ SITE_DAILY_CALLS: "lots" }), /SITE_DAILY_CALLS/);
  assert.deepEqual(callRules({ CALL_ANYTIME_TO: "+919876543210" }).anytime, ["+919876543210"]);
  assert.throws(() => callRules({ CALL_ANYTIME_TO: "yes" }), /CALL_ANYTIME_TO/);
});

test("sign-in codes are limited for each address, and for the whole site", async () => {
  const ask = async (raw: Awaited<ReturnType<typeof setup>>["raw"], email: string, visitor: string) =>
    (await raw("POST", "/auth/code", form({ email }), { origin: BASE }, visitor)).status;
  const { raw, codes } = await setup();
  for (let i = 0; i < 10; i++) assert.equal(await ask(raw, `a${i}@example.test`, "1.1.1.1"), 200);
  assert.equal(await ask(raw, "new@example.test", "1.1.1.1"), 429, "a new email doesn't help");
  assert.equal(codes.has("new@example.test"), false);
  assert.equal(await ask(raw, "new@example.test", "2.2.2.2"), 200, "someone else isn't slowed down");

  const check = async (email: string, visitor: string, code = "000000") =>
    (await raw("POST", "/auth/check", form({ email, code }), { origin: BASE }, visitor)).status;
  for (let i = 0; i < 30; i++) assert.equal(await check(`b${i}@example.test`, "3.3.3.3"), 401);
  assert.equal(await check("new@example.test", "3.3.3.3", codes.get("new@example.test")), 429, "even with the right code");
  assert.equal(await check("new@example.test", "4.4.4.4", codes.get("new@example.test")), 200);

  const site = (await setup()).raw;
  for (let i = 0; i < 60; i++) assert.equal(await ask(site, `c${i}@example.test`, `5.5.5.${i}`), 200);
  assert.equal(await ask(site, "late@example.test", "6.6.6.6"), 429);
});

test("a visitor's address can't be faked with a header", async () => {
  const fake = { "x-forwarded-for": "9.9.9.9", "x-real-ip": "9.9.9.9", "true-client-ip": "9.9.9.9", "cf-connecting-ip": "8.8.8.8" };
  assert.equal(visitorOf(fake, "::ffff:1.2.3.4"), "1.2.3.4", "with nothing in the settings, headers are ignored");
  assert.equal(visitorOf(fake, "10.0.0.1", "CF-Connecting-IP"), "8.8.8.8", "only the named one counts");
  assert.equal(visitorOf({ "x-forwarded-for": "9.9.9.9" }, "10.0.0.1", "cf-connecting-ip"), "10.0.0.1");
  for (const odd of ["nonsense", "8.8.8.8, 9.9.9.9", ""]) assert.equal(visitorOf({ "cf-connecting-ip": odd }, "10.0.0.1", "cf-connecting-ip"), "10.0.0.1");
  // One phone can use any address in its block, so the whole block is one visitor.
  assert.equal(visitorOf({}, "2001:db8:1:2::5"), "2001:db8:1:2::/64");
  assert.equal(visitorOf({}, "2001:0DB8:1:2:ffff:1:2:3"), "2001:db8:1:2::/64");
  assert.notEqual(visitorOf({}, "2001:db8:1:3::5"), visitorOf({}, "2001:db8:1:2::5"));
  assert.equal(visitorOf({}, "::1"), "0:0:0:0::/64");

  // Through the real web server.
  const seen: string[] = [];
  const server = await serve(async (_, visitor) => (seen.push(visitor), new Response("ok")), 0, "http://localhost", { host: "127.0.0.1" });
  const { port } = server.address() as { port: number };
  await fetch(`http://127.0.0.1:${port}/`, { headers: fake });
  server.close();
  assert.deepEqual(seen, ["127.0.0.1"]);
});

test("a reply to someone who has left counts towards the site's limit", async () => {
  for (const [room, text] of [[1_000, "చాలా సంతోషం"], [0, ""]] as const) {
    const limits = { person: 10_000, site: 10_000 };
    const { raw, owner, dials, db } = await setup({ limits });
    const { send, at } = await owner("kavya@example.test");
    await send("POST", `${at}/listeners`, form({ name: "Ammamma", phone: "9876543210", language: "te-IN", callTime: "18:30", agreed: "yes" }));
    await send("POST", `${at}/messages`, form({ text: "I won!" }));
    const { id } = await json(await send("POST", `${at}/bulletins`));
    const [listener] = (await json(await send("GET", `${at}/chat`))).callable;
    await send("POST", `${at}/bulletins/${id}/call`, form({ listener: listener.id }));
    await db.system((query) => query("update public.calls set placed_by = null"));
    const spent = async () => (await db.system((query) => query<{ all: number; nobody: number }>(
      `select coalesce(sum(paise), 0)::int as "all", coalesce(sum(paise) filter (where user_id is null), 0)::int as nobody from public.spending`)))[0]!;
    const before = await spent();
    limits.site = before.all + room;
    limits.person = 0;
    const xml = await (await raw("POST", dials[0]!.answer_url)).text();
    await raw("POST", /callbackUrl="([^"]+)"/.exec(xml)![1]!, form({ RecordUrl: "https://media.vobiz.ai/r.mp3" }));
    const [reply] = (await json(await send("GET", `${at}/chat`))).bulletins[0].replies;
    assert.equal(reply.text, text, "over the limit, the voice is kept without the words");
    assert.equal((await spent()).nobody > 0, room > 0);
    assert.equal(before.nobody, 0);
  }
});

test("the live site won't start with an unsafe address or secret", () => {
  const good = { NODE_ENV: "production", PUBLIC_URL: "https://x.test", APP_SECRET: "s".repeat(32), DATA_KEY: "d".repeat(32), CONTACT_EMAIL: "a@b.test" };
  assert.equal(productionProblem(good), null);
  assert.equal(productionProblem({ PUBLIC_URL: "http://localhost:3000" }), null, "only the live site is this strict");
  for (const PUBLIC_URL of [undefined, "http://x.test", "x.test"]) assert.match(productionProblem({ ...good, PUBLIC_URL })!, /PUBLIC_URL/);
  for (const APP_SECRET of [undefined, "short", `${"s".repeat(31)} `]) assert.match(productionProblem({ ...good, APP_SECRET })!, /APP_SECRET/);
  for (const DATA_KEY of [undefined, "short", good.APP_SECRET]) assert.match(productionProblem({ ...good, DATA_KEY })!, /DATA_KEY/);

  for (const CONTACT_EMAIL of [undefined, "me", "a@b.test\"><b>"]) assert.match(productionProblem({ ...good, CONTACT_EMAIL })!, /CONTACT_EMAIL/);

  // The real start, in an empty folder so no .env is read.
  const start = (settings: Record<string, string>) => spawnSync(process.execPath, [fileURLToPath(new URL("../src/server.ts", import.meta.url))], {
    cwd: mkdtempSync(join(tmpdir(), "start-")), env: { SystemRoot: process.env.SystemRoot, ...good, ...settings }, encoding: "utf8", timeout: 20_000 });
  const http = start({ PUBLIC_URL: "http://x.test" });
  assert.deepEqual([http.status, http.stderr.trim().split("\n").length], [1, 1], http.stderr);
  assert.match(http.stderr, /Not starting\. PUBLIC_URL must/);
  const weak = start({ APP_SECRET: "too short" });
  assert.equal(weak.status, 1);
  assert.match(weak.stderr, /Not starting\. APP_SECRET must/);
  assert.ok(!weak.stderr.includes("too short"), "the secret itself is never shown");
});

test("the connection check finds wrong details, and turns on Instagram's messages only when they are right", async () => {
  const asked: string[] = [];
  const account = (options: object, ok = true) => new Instagram({
    accountId: "17", username: "kushalama", accessToken: "t", appSecret: "s", verifyToken: "v", ...options,
    fetch: (async (url: string, init: RequestInit) => {
      asked.push(`${init.method} ${new URL(url).pathname}`);
      return ok ? Response.json({ id: "9", user_id: "17", username: "kushalama" }) : new Response("{}", { status: 400 });
    }) as typeof fetch,
  }).setUp();
  assert.match((await account({}, false))!, /ACCESS_TOKEN/);
  assert.match((await account({ accountId: "9" }))!, /ACCOUNT_ID should be 17/);
  assert.match((await account({ username: "@kushalama" }))!, /USERNAME should be kushalama/);
  assert.ok(asked.every((a) => a === "GET /v27.0/me"));
  assert.equal(await account({}), null);
  assert.equal(asked.at(-1), "POST /v27.0/17/subscribed_apps");

  const number = (digits: string, ok = true) => new WhatsApp({
    numberId: "5", number: digits, accessToken: "t", appSecret: "s", verifyToken: "v",
    fetch: (async () => (ok ? Response.json({ display_phone_number: "+1 555-000-1111" }) : Response.json({ error: { code: 190 } }, { status: 401 }))) as typeof fetch,
  }).check();
  assert.equal(await number("15550001111"), null);
  assert.match((await number("919000000001"))!, /isn't the number/);
  assert.match((await number("15550001111", false))!, /code 190/);
});

test("Twilio rings, plays, records and downloads a reply without its login leaking", async () => {
  const accountSid = `AC${"0".repeat(32)}`;
  const at = `https://api.twilio.com/2010-04-01/Accounts/${accountSid}`;
  const asked: Array<[string, RequestInit]> = [];
  const answers: Record<string, () => Response> = {
    [`${at}/Calls.json`]: () => Response.json({ sid: "CA1" }, { status: 201 }),
    [`${at}/Recordings/RE1.mp3`]: () => new Response(null, { status: 307, headers: { location: "https://files.example/r.mp3" } }),
    "https://files.example/r.mp3": () => new Response(new Uint8Array([4, 5])),
    [`${at}.json`]: () => Response.json({ type: "Trial" }),
  };
  const phone = new Twilio({ accountSid, authToken: "token", from: "+15550001111",
    fetch: (async (url: string, init: RequestInit) => { asked.push([url, init]); return answers[url]!(); }) as typeof fetch });
  const links = { answer: "https://x.test/answer", audio: "https://x.test/a?x=1&y=2", recorded: "https://x.test/recorded", empty: "https://x.test/empty", ended: "https://x.test/ended" };
  const login = `Basic ${Buffer.from(`${accountSid}:token`).toString("base64")}`;

  await phone.call("+919876543210", links);
  const [, sent] = asked[0]!;
  assert.deepEqual(Object.fromEntries(sent.body as URLSearchParams), { To: "+919876543210", From: "+15550001111", Url: links.answer, StatusCallback: links.ended });
  assert.equal((sent.headers as Record<string, string>).authorization, login);
  await assert.rejects(phone.call("98765", links), /Phone numbers/);

  const xml = phone.answer(links);
  assert.match(xml, /<Play>https:\/\/x\.test\/a\?x=1&#38;y=2<\/Play>/);
  assert.match(xml, /<Record action="https:\/\/x\.test\/empty"[^>]* recordingStatusCallback="https:\/\/x\.test\/recorded"[^>]* maxLength="29"/);

  assert.equal(phone.recordingUrl(form({})), "");
  const url = phone.recordingUrl(form({ RecordingUrl: `${at}/Recordings/RE1` }));
  assert.deepEqual([...await phone.downloadRecording(url)], [4, 5]);
  assert.deepEqual(asked.slice(-2).map(([, init]) => init.headers), [{ authorization: login }, {}], "the login must not leave Twilio");
  for (const bad of ["https://evil.example/r.mp3", "https://eviltwilio.com/r.mp3", "http://api.twilio.com/r.mp3"]) await assert.rejects(phone.downloadRecording(bad), /not from the phone service/);

  assert.deepEqual(await phone.check(), { trial: true });
  answers[`${at}/Calls.json`] = () => Response.json({ code: 21219, message: "+919876543210 is not verified" }, { status: 400 });
  await assert.rejects(phone.call("+919876543210", links), (error: any) => error.code === 21219 && !error.message.includes("9876543210"));

  assert.deepEqual([callServiceName({}), callServiceName({ CALL_SERVICE: " Twilio " })], ["vobiz", "twilio"]);
  assert.throws(() => callServiceName({ CALL_SERVICE: "twillio" }), /vobiz or twilio/);
});

test("with our own Google client, people come straight back here and keep their account", async () => {
  const asked: Array<[string, any]> = [];
  let status = 200;
  const auth = new SupabaseAuth("https://x.test", "key", (async (url: string, init: RequestInit) => {
    asked.push([url, init.body instanceof URLSearchParams ? Object.fromEntries(init.body) : JSON.parse(String(init.body))]);
    return url.startsWith("https://oauth2.googleapis.com/") ? Response.json({ id_token: "signed" }, { status }) : Response.json({ access_token: "a", refresh_token: "r", expires_in: 60 });
  }) as typeof fetch, { id: "client", secret: "hidden" });
  const back = "https://y.test/auth/callback";
  const url = new URL(auth.googleUrl(back, "c"));
  assert.equal(url.host, "accounts.google.com");
  assert.deepEqual(["redirect_uri", "code_challenge", "code_challenge_method", "prompt"].map((k) => url.searchParams.get(k)), [back, "c", "S256", "select_account"]);
  assert.ok(!url.href.includes("hidden"));

  assert.deepEqual(await auth.finishGoogle("code", "v", back), { access: "a", refresh: "r", lasts: 60 });
  assert.deepEqual([asked[0]![1].client_secret, asked[0]![1].code_verifier, asked[0]![1].redirect_uri], ["hidden", "v", back]);
  assert.deepEqual(asked[1], ["https://x.test/auth/v1/token?grant_type=id_token", { provider: "google", id_token: "signed" }]);
  status = 400;
  assert.equal(await auth.finishGoogle("old", "v", back), null);
  assert.equal(asked.length, 3, "Supabase isn't asked about a refused code");
});

test("anyone can raise a support ticket, but not from another site, and not endlessly", async () => {
  const { raw, db } = await setup();
  const ticket = { kind: "idea", email: "a@example.test", message: "Call on birthdays" };
  const send = (changes = {}, origin = BASE) => raw("POST", "/support", form({ ...ticket, ...changes }), { origin });
  for (const bad of [{ kind: "other" }, { email: "me" }, { message: " " }, { message: "x".repeat(4001) }, { website: "spam" }]) assert.equal((await send(bad)).status, 400, JSON.stringify(bad).slice(0, 60));
  assert.equal((await send({}, "https://evil.test")).status, 403);
  assert.deepEqual(await json(await send()), { number: "KU-1001" });
  assert.equal((await json(await send())).number, "KU-1002");
  for (let i = 0; i < 3; i++) await send();
  assert.equal((await send()).status, 429);
  const saved = await db.system((query) => query("select kind, email, message, status from public.support_tickets"));
  assert.equal(saved.length, 5);
  assert.deepEqual(saved[0], { ...ticket, status: "open" });
  await assert.rejects(db.as("0f8fad5b-d9cb-469f-a165-70867728950e", (query) => query("select 1 from public.support_tickets")), /permission denied/);
});

/** Calls that are still going on are told by the database's own clock, so these tests use the real time, whatever the hour. */
const anyHour: CallRules = { perDay: 9, sitePerDay: 100, onlyTo: ["+919876543210", "+919876543211"], anytime: ["+919876543210", "+919876543211"] };

test("a new family gets free credits once, and each thing they use is charged at its price", async () => {
  const { raw, owner, person, dials, db, clock } = await setup({ callRules: anyHour });
  clock.now = new Date();
  const { send, id, at } = await owner("kavya@example.test", "Kavya", 0);
  const billing = async () => json(await send("GET", `${at}/billing`));
  const listen = (name: string, phone: string, language: string) => send("POST", `${at}/listeners`, form({ name, phone, language, callTime: "18:30", agreed: "yes" }));
  assert.equal((await billing()).wallet.credits, 3500);
  await listen("Ammamma", "9876543210", "te-IN");
  await send("POST", `${at}/messages`, form({ text: "I won!" }));
  const bulletin = await json(await send("POST", `${at}/bulletins`));
  assert.equal((await billing()).wallet.credits, 3500 - 400, "one language");
  const { listeners: [ammamma] } = await json(await send("GET", `${at}/people`));
  assert.equal((await send("POST", `${at}/bulletins/${bulletin.id}/call`, form({ listener: ammamma.id }))).status, 200);
  assert.deepEqual([(await billing()).wallet.credits, (await billing()).wallet.held], [3100, 600], "one minute is set aside");
  const xml = await (await raw("POST", dials[0]!.answer_url)).text();
  // The phone service can say it more than once.
  for (let i = 0; i < 2; i++) await raw("POST", dials[0]!.hangup_url, form({ Duration: "61" }));
  await raw("POST", /callbackUrl="([^"]+)"/.exec(xml)![1]!, form({ RecordUrl: "https://media.vobiz.ai/r.mp3" }));
  const { wallet, history } = await billing();
  assert.deepEqual([wallet.credits, wallet.held, wallet.used], [3500 - 400 - 1200 - 100, 0, 1700]);
  assert.deepEqual(history.map((h: any) => [h.kind, h.paise, h.amount, h.name]), [
    ["reply", -100, null, "Ammamma"], ["call", -1200, 2, "Ammamma"], ["bulletin", -400, 1, null], ["free", 3500, null, null]]);

  // Deleting the family and starting again isn't a way to more.
  await send("POST", `${at}/delete`, form({ name: "Home" }));
  const again = await json(await send("POST", "/api/families", form({ name: "Kavya", family: "Home" })));
  const second = (await json(await send("GET", `/api/families/${again.id}/billing`))).wallet;
  assert.deepEqual([second.credits, second.open], [0, false]);
  assert.notEqual(again.id, id);
  assert.equal((await (await person("ravi@example.test"))("GET", `/api/families/${again.id}/billing`)).status, 404);
  assert.equal((await db.system((query) => query("select 1 from public.credit_entries"))).length, 0);
});

test("a call that nobody picks up is free, and nobody ever owes money", async () => {
  const { raw, owner, dials, db, clock } = await setup({ callRules: anyHour });
  clock.now = new Date();
  const { send, id, at } = await owner("kavya@example.test", "Kavya", 0);
  const leave = (paise: number) => db.system(async (query) => {
    await query("delete from public.credit_entries where family_id = $1", [id]);
    if (paise) await query("insert into public.credit_entries (family_id, kind, paise, ref) values ($1, 'topup', $2, gen_random_uuid()::text)", [id, paise]);
  });
  const wallet = async () => (await json(await send("GET", `${at}/billing`))).wallet;
  await send("POST", `${at}/listeners`, form({ name: "Ammamma", phone: "9876543210", language: "te-IN", callTime: "18:30", agreed: "yes" }));
  await send("POST", `${at}/listeners`, form({ name: "Thatha", phone: "9876543211", language: "te-IN", callTime: "18:30", agreed: "yes" }));
  const { listeners: [ammamma, thatha] } = await json(await send("GET", `${at}/people`));
  await send("POST", `${at}/messages`, form({ text: "I won!" }));
  await leave(399);
  assert.equal((await send("POST", `${at}/bulletins`)).status, 402, "not enough for a bulletin");
  await leave(400);
  const bulletin = await json(await send("POST", `${at}/bulletins`));
  const call = (listener: any) => send("POST", `${at}/bulletins/${bulletin.id}/call`, form({ listener: listener.id }));
  assert.equal((await call(ammamma)).status, 409, "nothing left for a call");
  await leave(1000);
  assert.equal((await call(ammamma)).status, 200);
  assert.equal((await call(thatha)).status, 409, "the rest is less than a minute");
  await raw("POST", dials[0]!.hangup_url, form({ Duration: "0" }));
  assert.equal((await wallet()).credits, 1000, "nobody picked up");
  assert.equal((await call(thatha)).status, 200);
  await raw("POST", dials[1]!.answer_url);
  await raw("POST", dials[1]!.hangup_url, form({ Duration: "290" }));
  assert.equal((await wallet()).credits, 0, "a long call uses up what is left and no more");

  // The family's own limit works the same way, and so does the end of the 30 days.
  await leave(100_000);
  const limit = (rupees: string) => send("POST", `${at}/billing/limit`, form({ rupees }));
  for (const bad of ["0", "-5", "1.5", "lots"]) assert.equal((await limit(bad)).status, 400, bad);
  assert.equal((await limit("3")).status, 200);
  await send("POST", `${at}/messages`, form({ text: "I won again!" }));
  const making = await send("POST", `${at}/bulletins`);
  assert.equal(making.status, 402);
  assert.match((await json(making)).error, /monthly limit/);
  await limit("");
  await db.system((query) => query("update public.families set paid_until = now() where id = $1", [id]));
  assert.match((await json(await send("POST", `${at}/bulletins`))).error, /30 days are over/);
  assert.equal((await send("GET", `${at}/chat`)).status, 200, "everything can still be seen");
});

test("while it is free, nothing is charged or refused, whatever the family has left", async () => {
  const { raw, owner, dials, db } = await setup({ charging: false });
  const { send, id, at } = await owner("kavya@example.test", "Kavya", 0);
  await db.system(async (query) => {
    await query("delete from public.credit_entries");
    await query("update public.families set paid_until = now() - interval '1 year', month_limit = 1");
  });
  await send("POST", `${at}/listeners`, form({ name: "Ammamma", phone: "9876543210", language: "te-IN", callTime: "18:30", agreed: "yes" }));
  await send("POST", `${at}/messages`, form({ text: "I won!" }));
  const bulletin = await json(await send("POST", `${at}/bulletins`));
  const { listeners: [l] } = await json(await send("GET", `${at}/people`));
  assert.equal((await send("POST", `${at}/bulletins/${bulletin.id}/call`, form({ listener: l.id }))).status, 200);
  const xml = await (await raw("POST", dials[0]!.answer_url)).text();
  await raw("POST", dials[0]!.hangup_url, form({ Duration: "90" }));
  await raw("POST", /callbackUrl="([^"]+)"/.exec(xml)![1]!, form({ RecordUrl: "https://media.vobiz.ai/r.mp3" }));
  assert.equal((await json(await send("GET", `${at}/chat`))).bulletins[0].replies.length, 1);
  assert.deepEqual((await json(await send("GET", `${at}/billing`))).history, []);
  assert.equal((await db.system((query) => query("select 1 from public.credit_entries where family_id = $1", [id]))).length, 0);
  const pay = await send("POST", `${at}/billing/pay`, form({ what: "account" }));
  assert.deepEqual([pay.status, (await json(pay)).error], [409, "Free during the hackathon. Plans coming soon."]);
  const { charging, canPay } = await json(await send("GET", "/api/me"));
  assert.deepEqual([charging, canPay], [false, false]);
});

test("a payment counts once, only when Razorpay says so, and only a test key is accepted", async () => {
  const { raw, owner, relative, pages, payDue, db } = await setup();
  const family = await owner("kavya@example.test", "Kavya", 0);
  const { send, at } = family;
  const ravi = await relative("ravi@example.test", "Ravi", family);
  const wallet = async () => (await json(await send("GET", `${at}/billing`))).wallet;
  const pay = (what: string, who = send) => who("POST", `${at}/billing/pay`, form({ what }));
  const back = async (id: string) => (await raw("GET", `/billing/paid?razorpay_payment_link_id=${id}&razorpay_payment_link_status=paid`)).headers.get("location");
  const paid = (id: string) => Object.assign(pages.get(id), { status: "paid", amount_paid: pages.get(id).amount });

  for (const bad of ["", "1", "9900", "free"]) assert.equal((await pay(bad)).status, 400, bad);
  assert.equal((await json(await pay("10000", ravi))).url, "https://rzp.io/i/plink_1", "a relative can add credits too");
  assert.equal((await json(await pay("10000"))).url, "https://rzp.io/i/plink_1", "the same page is used again until it's paid");
  assert.deepEqual([pages.size, pages.get("plink_1").amount, pages.get("plink_1").currency], [1, 10_000, "INR"]);
  assert.equal(await back("plink_1"), "/app?paid=waiting", "the address alone proves nothing");
  assert.equal(await back("made-up"), "/app?paid=waiting");
  assert.equal((await wallet()).credits, 3500);
  paid("plink_1");
  for (let i = 0; i < 3; i++) assert.equal(await back("plink_1"), "/app?paid=done");
  assert.equal((await wallet()).credits, 13_500);
  assert.equal((await ravi("POST", `${at}/billing/limit`, form({ rupees: "100" }))).status, 403);

  // They closed the page before coming back.
  const until = new Date((await wallet()).paidUntil).getTime();
  await pay("account");
  paid("plink_2");
  await payDue();
  const after = await json(await send("GET", `${at}/billing`));
  assert.equal(new Date(after.wallet.paidUntil).getTime() - until, 30 * 86_400_000);
  assert.deepEqual([after.history[0].kind, after.history[0].paise, after.wallet.credits], ["account", 9900, 13_500], "the fee doesn't touch the credits");
  await pay("20000");
  pages.get("plink_3").status = "expired";
  await payDue();
  assert.equal((await db.system((query) => query("select 1 from public.payments where status = 'closed'"))).length, 1);
  assert.throws(() => new Razorpay({ keyId: "rzp_live_1", keySecret: "k" }), /test key/);
});

test("calls keep to the chosen days, and a check-in only goes out when there is no news", async () => {
  const { raw, owner, dials, clock, callDue } = await setup();
  const { send, at } = await owner("kavya@example.test");
  const today = clock.now.getUTCDay() || 7, tomorrow = (today % 7) + 1;
  clock.now = new Date(clock.now.getTime() + 6.5 * 3_600_000); // 18:30 in India.
  const save = async (day: number, checkIn: string, id = "") => send("POST", `${at}/listeners${id}`,
    form({ name: "Ammamma", phone: "9876543210", language: "te-IN", callTime: "18:30", agreed: "yes", day: String(day), checkIn }));
  await save(tomorrow, "yes");
  const { listeners: [l] } = await json(await send("GET", `${at}/people`));
  assert.deepEqual([l.autoCall, l.callDays, l.checkIn], [true, [tomorrow], true]);
  assert.equal((await save(8, "yes")).status, 400);
  await callDue();
  assert.equal(dials.length, 0, "not today");
  await save(today, "", `/${l.id}`);
  await callDue();
  assert.equal(dials.length, 0, "no news, and nobody asked for a check-in");
  await save(today, "yes", `/${l.id}`);
  await callDue();
  await callDue();
  assert.equal(dials.length, 1, "once a day");

  const xml = await (await raw("POST", dials[0]!.answer_url)).text();
  assert.deepEqual([...new Uint8Array(await (await raw("GET", /<Play>(.*)<\/Play>/.exec(xml)![1]!)).arrayBuffer())], [1, 2, 3]);
  await raw("POST", dials[0]!.hangup_url, form({ Duration: "20" }));
  await raw("POST", /callbackUrl="([^"]+)"/.exec(xml)![1]!, form({ RecordUrl: "https://media.vobiz.ai/r.mp3" }));
  const { checkIns, bulletins } = await json(await send("GET", `${at}/chat`));
  assert.deepEqual([checkIns.length, checkIns[0].name, checkIns[0].status, checkIns[0].replies[0].english, bulletins.length], [1, "Ammamma", "answered", "Very happy", 0]);
  assert.equal((await send("GET", `${at}/replies/${checkIns[0].replies[0].id}/audio`)).status, 200);
  const { history } = await json(await send("GET", `${at}/billing`));
  assert.deepEqual(history.slice(0, 2).map((h: any) => [h.kind, h.paise]), [["reply", -100], ["checkin", -600]]);
});

test("when there is news on a chosen day, it is read out and no check-in follows", async () => {
  const { owner, dials, clock, callDue } = await setup();
  const { send, at } = await owner("kavya@example.test");
  clock.now = new Date(clock.now.getTime() + 6.5 * 3_600_000);
  await send("POST", `${at}/listeners`, form({ name: "Ammamma", phone: "9876543210", language: "te-IN", callTime: "18:30", agreed: "yes", day: String(clock.now.getUTCDay() || 7), checkIn: "yes" }));
  await send("POST", `${at}/messages`, form({ text: "I won!" }));
  await send("POST", `${at}/bulletins`);
  await callDue();
  clock.now = new Date(clock.now.getTime() + 5 * 60_000);
  await callDue();
  assert.equal(dials.length, 1);
  const chat = await json(await send("GET", `${at}/chat`));
  assert.deepEqual([chat.checkIns.length, chat.bulletins[0].calls.length], [0, 1]);
});

test("the pages have every phrase in all ten languages, with the same gaps to fill", () => {
  const all = readWords(), gaps = (text: string) => (text.match(/\{[#\d]?\}/g) ?? []).length;
  assert.equal(all.length, 10);
  for (const { code, pairs } of all) {
    assert.equal(pairs.length, all[0]!.pairs.length, `${code} has as many lines as the others`);
    assert.equal(new Set(pairs.map(([english]) => english)).size, pairs.length, "no phrase is there twice");
    for (const [english, words] of pairs) {
      assert.ok(english && words, `${code}: "${english || words}" has both sides`);
      assert.equal(gaps(words), gaps(english), `${code}: "${english}" keeps its gaps`);
      assert.doesNotMatch(words, /[[\]#]/, `${code}: "${english}" is ready to show`);
    }
    assert.ok(readAssets().has(`/words-${code}.json`), `${code} can be fetched by the page`);
  }
});

test("a WhatsApp message to a number that isn't ours is noticed, not just dropped", () => {
  const box = new WhatsApp({ numberId: "us", number: "15550001111", accessToken: "t", appSecret: "s", verifyToken: "v" });
  const opened = (id: string) => {
    const body = new TextEncoder().encode(JSON.stringify({ entry: [{ changes: [{ value: { metadata: { phone_number_id: id }, messages: [{ id: "1" }] } }] }] }));
    return box.open(body, `sha256=${createHmac("sha256", "s").update(body).digest("hex")}`)!;
  };
  assert.deepEqual([opened("us").messages.length, opened("us").otherNumber], [1, false]);
  assert.deepEqual([opened("the account").messages.length, opened("the account").otherNumber], [0, true]);
});

test("a WhatsApp answer that couldn't be sent is tried again with the next message", async () => {
  const app = await setup(), { texts, owner } = app;
  const { send, at } = await owner("kavya@example.test"), text = whatsappFrom(app);
  await text(say(await joinWords(send, at)));
  texts.refused = true;
  await text(say("I won!"), { answers: 3 });
  texts.refused = false;
  assert.match((await text(say("And I got a job"), { answers: 2 })).said[1]!, /Got it/);
});

test("the website says that WhatsApp can't answer, until it can", async () => {
  const { raw } = await setup();
  const me = await json(await raw("GET", "/api/me"));
  assert.deepEqual([me.whatsapp, me.whatsappAnswers, me.repliesRecorded], [true, false, false]);
});

test("a judge signs in with one press, and has a made-up family that is ready for a bulletin", async () => {
  const { raw, dials } = await setup({ charging: false });
  const enter = async (judge: string) => {
    const res = await raw("POST", "/auth/judge", form({ judge }), { origin: BASE });
    const cookie = res.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
    return { res, send: (method: string, path: string, body?: FormData) => raw(method, path, body, { origin: BASE, cookie }) };
  };
  const list = async () => (({ judges, moreJudges }) => ({ judges, moreJudges }))(await json(await raw("GET", "/api/me")));
  assert.deepEqual(await list(), { judges: [], moreJudges: true });

  // Two people pressing at the same moment are two different judges.
  const both = await Promise.all([enter("new"), enter("new")]);
  const seen = await Promise.all(both.map(async ({ send }) => json(await send("GET", "/api/me"))));
  assert.deepEqual(seen.map((me) => [me.account, me.judge, me.judges, me.families.length]), [["Judge 1", true, null, 1], ["Judge 2", true, null, 1]]);
  assert.notEqual(seen[0].families[0].id, seen[1].families[0].id);
  assert.deepEqual(await list(), { judges: [1, 2], moreJudges: true });

  const { send } = both[0]!, at = `/api/families/${seen[0].families[0].id}`;
  const chat = await json(await send("GET", `${at}/chat`));
  assert.deepEqual([chat.waiting, chat.callable], [5, []], "nobody can be rung until the developer's phone is set");
  assert.equal((await send("POST", `${at}/bulletins`)).status, 201);
  assert.equal((await json(await send("GET", `${at}/chat`))).bulletins[0].recordings.length, 1);
  assert.equal(dials.length, 0);

  // Choosing Judge 1 again opens the same account, not a fresh one.
  const again = await json(await (await enter("1")).send("GET", "/api/me"));
  assert.deepEqual([again.account, again.families.map((f: any) => f.id)], ["Judge 1", [seen[0].families[0].id]]);
});

test("the judge login never opens a real person's account, and can't delete or join a family", async () => {
  const { raw, owner, db } = await setup();
  const real = await owner("kavya@example.test");
  const post = (judge: string, headers: Record<string, string> = { origin: BASE }) => raw("POST", "/auth/judge", form({ judge }), headers);
  const [{ id: person }] = await db.system((query) => query<{ id: string }>("select id from auth.users where email = 'kavya@example.test'")) as [{ id: string }];
  for (const judge of ["", "0", "1", "31", "-1", "01", "1.5", "kavya@example.test", person, real.id]) {
    const res = await post(judge);
    assert.deepEqual([res.status, res.headers.getSetCookie()], [409, []], judge);
  }
  assert.equal((await post("new", { origin: "https://evil.test" })).status, 403);

  const res = await post("new");
  const cookie = res.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
  const send = (method: string, path: string, body?: FormData) => raw(method, path, body, { origin: BASE, cookie });
  const { families: [family] } = await json(await send("GET", "/api/me"));
  assert.equal((await send("GET", `${real.at}/chat`)).status, 404);
  assert.equal((await send("POST", `/api/families/${family.id}/delete`, form({ name: family.name }))).status, 403);
  const { joinCode } = (await json(await real.send("GET", "/api/me"))).families[0];
  assert.equal((await send("POST", "/api/families", form({ name: "Judge", code: joinCode }))).status, 403);
  assert.equal((await json(await send("GET", "/api/me"))).families.length, 1);

  // A number whose account isn't the one on the list is refused, whoever it belongs to.
  await db.system((query) => query("update public.judges set user_id = $1 where number = 1", [person]));
  const swapped = await post("1");
  assert.deepEqual([swapped.status, swapped.headers.getSetCookie()], [500, []]);
});

test("there are 30 judges at most, and none at all while the setting is off", async () => {
  const { raw, db } = await setup();
  await db.system(async (query) => {
    await query("insert into auth.users (email) select 'j' || n from generate_series(1, 29) n");
    await query("insert into public.users (id) select id from auth.users");
    await query("insert into public.judges (number, user_id) select row_number() over (), id from public.users");
  });
  const post = (app: typeof raw, judge = "new") => app("POST", "/auth/judge", form({ judge }), { origin: BASE });
  assert.deepEqual((await Promise.all([post(raw), post(raw)])).map((r) => r.status), [200, 409]);
  const { judges, moreJudges } = await json(await raw("GET", "/api/me"));
  assert.deepEqual([judges.length, moreJudges], [30, false]);
  assert.equal((await post(raw, "30")).status, 200, "the ones on the list still open");

  const off = await setup({ judgeLogin: false });
  assert.deepEqual([(await post(off.raw)).status, (await post(off.raw, "1")).status], [404, 404]);
  assert.equal((await json(await off.raw("GET", "/api/me"))).judges, null);
});

test("Supabase is only asked for judges' accounts, with the secret key, and an account without our mark is refused", async () => {
  const asked: Array<[string, string, any]> = [];
  let mark: object = { judge: 3 };
  const auth = new SupabaseAuth("https://x.test", "public", (async (url: string, init: RequestInit) => {
    asked.push([new URL(url).pathname, (init.headers as Record<string, string>).apikey!, JSON.parse(String(init.body))]);
    // The account is already there, from a try that didn't finish.
    if (url.endsWith("/admin/users")) return Response.json({}, { status: 422 });
    if (url.endsWith("/admin/generate_link")) return Response.json({ id: "u3", email: "judge-3@judges.invalid", app_metadata: mark, hashed_token: "once" });
    return Response.json({ access_token: "a", refresh_token: "r", expires_in: 60 });
  }) as typeof fetch, undefined, "secret");
  assert.deepEqual(await auth.judge(3, true), { session: { access: "a", refresh: "r", lasts: 60 }, userId: "u3" });
  assert.deepEqual(asked, [
    ["/auth/v1/admin/users", "secret", { email: "judge-3@judges.invalid", email_confirm: true, app_metadata: { judge: 3 } }],
    ["/auth/v1/admin/generate_link", "secret", { type: "magiclink", email: "judge-3@judges.invalid" }],
    ["/auth/v1/verify", "public", { type: "magiclink", token_hash: "once" }],
  ]);
  for (mark of [{}, { judge: 4 }]) await assert.rejects(auth.judge(3, false), /isn't a judge/);
  assert.equal(asked.filter(([path]) => path.endsWith("/verify")).length, 1, "a refused account is never signed in to");
});

test("a judge's calls ring the developer's phone, never the number they typed, and only by day and by hand", async () => {
  const developer = "+919900000000", typed = "+919876543210";
  const rules: CallRules = { perDay: 3, sitePerDay: 100, onlyTo: [developer, typed], anytime: [developer], judgesTo: developer };
  const { raw, dials, clock, callDue, owner } = await setup({ charging: false, callRules: rules });
  const enter = async () => {
    const res = await raw("POST", "/auth/judge", form({ judge: "new" }), { origin: BASE });
    const cookie = res.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
    const send = (method: string, path: string, body?: FormData) => raw(method, path, body, { origin: BASE, cookie });
    const at = `/api/families/${(await json(await send("GET", "/api/me"))).families[0].id}`;
    return { send, at, chat: async () => json(await send("GET", `${at}/chat`)) };
  };
  const one = await enter();
  // This phone could really be rung for anyone else, and agreeing and the days are left as they come.
  const details = form({ name: "Thatha", phone: typed, language: "te-IN", callTime: "12:00" });
  for (const day of [1, 2, 3, 4, 5, 6, 7]) details.append("day", String(day));
  assert.equal((await one.send("POST", `${one.at}/listeners`, details)).status, 201);
  const { id } = await json(await one.send("POST", `${one.at}/bulletins`));
  const { callable, toDeveloper } = await one.chat();
  assert.deepEqual([toDeveloper, callable.map((l: any) => [l.name, l.rings, l.openNow, l.autoCall])], [true, [["Ammamma", true, true, false], ["Thatha", true, true, false]]]);
  assert.doesNotMatch(JSON.stringify([await one.chat(), await json(await one.send("GET", `${one.at}/people`))]), /9876543210|9900000000/);

  await callDue();
  assert.equal(dials.length, 0, "nobody is called by itself");
  const call = (who: typeof one, bulletin: string, listener: string) => who.send("POST", `${who.at}/bulletins/${bulletin}/call`, form({ listener }));
  assert.equal((await call(one, id, callable[1].id)).status, 200);
  assert.deepEqual(dials.map((d) => d.to.replace("+", "")), [developer.slice(1)]);

  // All judges share the one phone, and so its limits.
  const two = await enter(), other = await json(await two.send("POST", `${two.at}/bulletins`)), [ammamma] = (await two.chat()).callable;
  assert.match((await json(await call(two, other.id, ammamma.id))).error, /last two minutes/);
  clock.now = new Date(+clock.now + 10 * 3_600_000);
  assert.match((await json(await call(two, other.id, ammamma.id))).error, /9 AM to 9 PM/, "even though that phone may be rung at any hour by hand");
  assert.equal((await two.chat()).callable[0].openNow, false);
  assert.equal(dials.length, 1);
  assert.equal((await json(await (await owner("kavya@example.test")).send("GET", "/api/me"))).judge, false);
});
