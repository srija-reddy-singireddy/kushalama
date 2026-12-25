import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { Readable } from "node:stream";
import { createApp } from "./app.ts";
import { required, sarvamFromEnv, scriptOptions, speak } from "./env.ts";
import { Phone } from "./phone.ts";
import { Store } from "./store.ts";

const port = Number(process.env.PORT ?? 3000);
const publicUrl = (process.env.PUBLIC_URL ?? `http://localhost:${port}`).replace(/\/$/, "");
const sarvam = sarvamFromEnv();
const phone = process.env.VOBIZ_AUTH_ID
  ? new Phone({
      authId: required("VOBIZ_AUTH_ID"),
      authToken: required("VOBIZ_AUTH_TOKEN"),
      from: required("VOBIZ_NUMBER"),
      to: required("LISTENER_PHONE"),
    })
  : undefined;

const app = createApp({
  sarvam,
  store: new Store(process.env.DATA_DIR ?? "private/data"),
  ...(phone ? { phone } : {}),
  speak: (script) => speak(sarvam, script),
  scriptOptions: scriptOptions(),
  familyCode: required("FAMILY_CODE"),
  secret: required("APP_SECRET"),
  publicUrl,
  page: readFileSync(new URL("./page.html", import.meta.url), "utf8"),
});

const MAX_BODY = 9 * 1024 * 1024;

createServer(async (req, res) => {
  const chunks: Buffer[] = [];
  let size = 0;
  try {
    for await (const chunk of req) {
      size += (chunk as Buffer).length;
      if (size > MAX_BODY) {
        res.writeHead(413, { connection: "close" }).end();
        return;
      }
      chunks.push(chunk as Buffer);
    }
    const hasBody = req.method !== "GET" && req.method !== "HEAD";
    const response = await app(
      new Request(new URL(req.url ?? "/", publicUrl), {
        method: req.method ?? "GET",
        headers: Object.entries(req.headers).flatMap(([k, v]) => (typeof v === "string" ? [[k, v] as [string, string]] : [])),
        ...(hasBody ? { body: Buffer.concat(chunks) } : {}),
      }),
    );
    res.writeHead(response.status, Object.fromEntries(response.headers));
    if (response.body) Readable.fromWeb(response.body as import("node:stream/web").ReadableStream).pipe(res);
    else res.end();
  } catch (error) {
    console.error(error);
    if (!res.headersSent) res.writeHead(400);
    res.end();
  }
}).listen(port, () => console.log(`Listening on ${port}. Calling is ${phone ? "on" : "off"}.`));
