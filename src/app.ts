import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { filterNews } from "./filter.ts";
import { answerXml, EMPTY_XML, type Phone } from "./phone.ts";
import type { Sarvam } from "./sarvam.ts";
import { writeScript, type ScriptOptions } from "./script.ts";
import type { Bulletin, Store, StoredMessage } from "./store.ts";

export interface AppOptions {
  sarvam: Sarvam;
  store: Store;
  /** Leave out to run without calling. */
  phone?: Phone;
  speak: (script: string) => Promise<Uint8Array>;
  scriptOptions: ScriptOptions;
  /** The code relatives type to use the page. */
  familyCode: string;
  /** Signs the links given to the phone service. */
  secret: string;
  /** Public https address of this server. */
  publicUrl: string;
  page: string;
}

const MIN_GAP_MS = 2 * 60_000;
const MAX_BYTES = 9 * 1024 * 1024;

class UserError extends Error {
  readonly status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

const same = (a: string, b: string) => {
  const [x, y] = [a, b].map((s) => createHmac("sha256", "compare").update(s).digest());
  return timingSafeEqual(x!, y!);
};

export function createApp(options: AppOptions): (request: Request) => Promise<Response> {
  const { sarvam, store, phone, speak, familyCode, secret, publicUrl, page } = options;
  let making = false;

  const sign = (id: string) => createHmac("sha256", secret).update(id).digest("hex");
  const link = (action: string, id: string) => `${publicUrl}/call/${id}/${sign(id)}/${action}`;

  async function understandPhoto(photo: File): Promise<string> {
    const description = await sarvam.describePhoto(new Uint8Array(await photo.arrayBuffer()), photo.type);
    if (!/\b(text|reads?|says|written|certificate|card|invitation|banner|poster|letter)\b/i.test(description)) return description;
    // Cards and certificates carry names and dates, so they are read line by line as well.
    const words = await sarvam.readDocument(photo, photo.name).catch((error) => (console.error(error), ""));
    return words ? `${description}\nWords on it:\n${words.slice(0, 1500)}` : description;
  }

  async function addMessage(form: FormData) {
    const from = String(form.get("from") ?? "").trim().slice(0, 60);
    const typed = String(form.get("text") ?? "").trim().slice(0, 4000);
    const photo = form.get("photo");
    const voice = form.get("voice");
    if (!from) throw new UserError("Add your name first.");

    const id = randomUUID();
    const parts = typed ? [typed] : [];
    const shown = [...parts];
    let photoType = "";
    if (photo instanceof File && photo.size > 0) {
      if (!/^image\/(jpeg|png|webp)$/.test(photo.type)) throw new UserError("Send the photo as a JPEG, PNG or WebP.");
      parts.push(`[Photo: ${await understandPhoto(photo)}]`);
      store.savePhoto(id, new Uint8Array(await photo.arrayBuffer()));
      photoType = photo.type;
    }
    if (voice instanceof File && voice.size > 0) {
      const text = await sarvam.dictate(voice, voice.name).catch(async (error) => {
        console.error(error);
        return (await sarvam.transcribe(voice, voice.name)).text;
      });
      if (!text.trim()) throw new UserError("We couldn't hear any words in that voice note. Try recording it again.");
      parts.push(text);
      shown.push(text);
    }
    if (parts.length === 0) throw new UserError("Write a message, or add a photo or voice note.");

    const message: StoredMessage = {
      id, from, text: parts.join("\n"), at: new Date().toISOString(), shown: shown.join("\n"),
      ...(photoType ? { photo: photoType } : {}),
      ...(voice instanceof File && voice.size > 0 ? { voice: true } : {}),
    };
    store.data.messages.push(message);
    store.save();
    return message;
  }

  async function makeBulletin(): Promise<Bulletin> {
    if (making) throw new UserError("A bulletin is already being made.", 409);
    const waiting = store.data.messages.filter((m) => !m.bulletinId);
    if (waiting.length === 0) throw new UserError("There are no new messages yet.");
    making = true;
    try {
      const { news, held } = await filterNews(sarvam, waiting.map(({ id, from, text }) => ({ id, from, text })));
      const id = randomUUID();
      const script = news.length > 0 ? await writeScript(sarvam, news, options.scriptOptions) : "";
      if (script) store.saveAudio("bulletin", id, await speak(script));
      const bulletin: Bulletin = { id, at: new Date().toISOString(), news, held, script };
      for (const message of waiting) message.bulletinId = id;
      store.data.bulletins.push(bulletin);
      store.save();
      return bulletin;
    } finally {
      making = false;
    }
  }

  async function placeCall(bulletin: Bulletin) {
    if (!phone) throw new UserError("Calling isn't set up yet.", 503);
    if (!bulletin.script) throw new UserError("There is nothing to read out in this bulletin.");
    const recent = store.data.bulletins.some((b) => b.calledAt && Date.now() - Date.parse(b.calledAt) < MIN_GAP_MS);
    if (recent) throw new UserError("A call was placed in the last two minutes. Wait a little first.", 409);
    // Saved before dialling, so two quick taps cannot ring the phone twice.
    bulletin.calledAt = new Date().toISOString();
    store.save();
    await phone.call(link("answer", bulletin.id));
  }

  async function saveReply(bulletin: Bulletin, form: FormData) {
    const url = String(form.get("RecordUrl") ?? form.get("RecordFile") ?? "");
    if (!url || !phone || bulletin.reply) return;
    const audio = await phone.downloadRecording(url);
    store.saveAudio("reply", bulletin.id, audio);
    // Her voice matters more than the words on screen, so a failed transcript doesn't lose the reply.
    const text = await sarvam.transcribe(new Blob([audio], { type: "audio/mpeg" }), "reply.mp3")
      .then((heard) => heard.text, (error) => (console.error(error), ""));
    const english = text && (await sarvam.toEnglish(text).catch((error) => (console.error(error), "")));
    bulletin.reply = { at: new Date().toISOString(), text, ...(english ? { english } : {}) };
    store.save();
  }

  async function route(request: Request): Promise<Response> {
    const { pathname } = new URL(request.url);
    const key = `${request.method} ${pathname}`;
    if (key === "GET /") {
      return new Response(page, { headers: { "content-type": "text/html; charset=utf-8" } });
    }
    if (key === "GET /health") return new Response("ok");

    // Links used by the phone service. The signature is the only way in.
    const hook = /^\/call\/([\w-]+)\/([0-9a-f]{64})\/(\w+)$/.exec(pathname);
    if (hook) {
      const [, id = "", signature = "", action] = hook;
      const bulletin = store.bulletin(id);
      if (!bulletin || !same(signature, sign(id))) throw new UserError("Not found", 404);
      if (action === "audio" && request.method === "GET") return audioResponse("bulletin", id);
      if (request.method !== "POST") throw new UserError("Not found", 404);
      const xml = { "content-type": "application/xml; charset=utf-8" };
      if (action === "answer") {
        return new Response(answerXml(link("audio", id), link("recorded", id), link("empty", id)), { headers: xml });
      }
      if (action === "recorded") await saveReply(bulletin, await request.formData());
      return new Response(EMPTY_XML, { headers: xml });
    }

    if (!pathname.startsWith("/api/")) throw new UserError("Not found", 404);
    if (!same(request.headers.get("x-family-code") ?? "", familyCode)) throw new UserError("That code isn't right.", 401);

    if (key === "GET /api/state") {
      return Response.json({
        canCall: Boolean(phone),
        messages: store.data.messages.slice(-100),
        waiting: store.data.messages.filter((m) => !m.bulletinId),
        bulletins: store.data.bulletins.slice(-10).reverse(),
      });
    }
    if (key === "POST /api/messages") return Response.json(await addMessage(await request.formData()), { status: 201 });
    if (key === "POST /api/bulletins") return Response.json(await makeBulletin(), { status: 201 });

    const picture = /^\/api\/messages\/([\w-]+)\/photo$/.exec(pathname);
    const pictured = picture && store.data.messages.find((m) => m.id === picture[1]);
    if (request.method === "GET" && pictured?.photo) {
      const headers = { "content-type": pictured.photo, "x-content-type-options": "nosniff" };
      return new Response(new Uint8Array(await store.readPhoto(pictured.id)), { headers });
    }

    const one = /^\/api\/bulletins\/([\w-]+)\/(call|bulletin\.mp3|reply\.mp3)$/.exec(pathname);
    const bulletin = one && store.bulletin(one[1] ?? "");
    if (one && bulletin) {
      if (one[2] === "call" && request.method === "POST") {
        await placeCall(bulletin);
        return Response.json({ ok: true });
      }
      if (request.method === "GET" && one[2] === "bulletin.mp3" && bulletin.script) return audioResponse("bulletin", bulletin.id);
      if (request.method === "GET" && one[2] === "reply.mp3" && bulletin.reply) return audioResponse("reply", bulletin.id);
    }
    throw new UserError("Not found", 404);
  }

  async function audioResponse(kind: "bulletin" | "reply", id: string) {
    return new Response(new Uint8Array(await store.readAudio(kind, id)), { headers: { "content-type": "audio/mpeg" } });
  }

  return async (request) => {
    try {
      if (Number(request.headers.get("content-length") ?? 0) > MAX_BYTES) {
        throw new UserError("That file is too big. Keep it under 9 MB.", 413);
      }
      return await route(request);
    } catch (error) {
      if (error instanceof UserError) return Response.json({ error: error.message }, { status: error.status });
      console.error(error);
      return Response.json({ error: "Something went wrong on our side. Try again in a minute." }, { status: 500 });
    }
  };
}
