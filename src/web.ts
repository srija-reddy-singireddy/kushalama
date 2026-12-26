import { readdirSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { Readable } from "node:stream";
import { logError } from "./log.ts";

const MAX_BODY = 9 * 1024 * 1024;
const TYPES: Record<string, string> = {
  svg: "image/svg+xml", png: "image/png", mp3: "audio/mpeg", json: "application/json", woff2: "font/woff2", js: "text/javascript",
};

const page = (name: string) => readFileSync(new URL(`./${name}`, import.meta.url), "utf8");
export const readPages = () => ({ site: page("site.html"), app: page("page.html") });

/** Everything in public/, read once at the start. */
export function readAssets() {
  const folder = new URL("../public/", import.meta.url);
  return new Map(readdirSync(folder).flatMap((name) => {
    const type = TYPES[name.split(".").pop() ?? ""];
    return type ? [[`/${name}`, { body: new Uint8Array(readFileSync(new URL(name, folder))), type }] as const] : [];
  }));
}

/** Connects the app, which speaks web-standard requests, to Node's own server. */
export function serve(app: (request: Request) => Promise<Response>, port: number, publicUrl: string, host?: string): Promise<void> {
  const server = createServer(async (req, res) => {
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
      // Each cookie needs its own header, and a plain object would keep only the last one.
      const headers: Record<string, string | string[]> = Object.fromEntries(response.headers);
      const cookies = response.headers.getSetCookie();
      if (cookies.length > 0) headers["set-cookie"] = cookies;
      res.writeHead(response.status, headers);
      if (response.body) Readable.fromWeb(response.body as import("node:stream/web").ReadableStream).pipe(res);
      else res.end();
    } catch (error) {
      logError(error);
      if (!res.headersSent) res.writeHead(400);
      res.end();
    }
  });
  return new Promise((done) => server.listen(port, host, done));
}
