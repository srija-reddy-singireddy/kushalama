import { readdirSync, readFileSync } from "node:fs";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import { isIP } from "node:net";
import { Readable } from "node:stream";
import { logError } from "./log.ts";

const MAX_BODY = 9 * 1024 * 1024;
const TYPES: Record<string, string> = {
  svg: "image/svg+xml", png: "image/png", mp3: "audio/mpeg", json: "application/json", woff2: "font/woff2", js: "text/javascript",
};

const read = (name: string) => readFileSync(new URL(`./${name}`, import.meta.url), "utf8");
/** The footer is the same on every public page, and dark mode and the language ring work the same way on all of them. */
const page = (name: string) => read(name).replace("{{footer}}", () => read("footer.html")).replace("{{theme}}", () => read("theme.html")).replace("{{language}}", () => read("language.html"));
/** `contact` is where people write about their privacy. */
export const readPages = (contact = "") => ({
  site: page("site.html"), app: page("page.html"),
  support: page("support.html"),
  privacy: page("privacy.html").replaceAll("{{contact}}", contact || "(no address set yet)"),
});

/** What the pages say, in each language: one phrase on each line, the same line in every file. */
const phrases = (code: string) => read(`words/${code}.txt`).split(/\r?\n/).filter((line) => line && !line.startsWith("#"));
export function readWords() {
  const english = phrases("en");
  return ["te", "hi", "ta", "kn", "ml", "mr", "bn", "gu", "pa", "or"].map((code) => ({ code, pairs: phrases(code).map((words, i) => [english[i] ?? "", words] as const) }));
}

/** Everything in public/ and the words of the pages, read once at the start. */
export function readAssets() {
  const folder = new URL("../public/", import.meta.url);
  const words = readWords().map(({ code, pairs }) => [`/words-${code}.json`, { body: new TextEncoder().encode(JSON.stringify(pairs)), type: TYPES.json! }] as const);
  return new Map([...words, ...readdirSync(folder).flatMap((name) => {
    const type = TYPES[name.split(".").pop() ?? ""];
    return type ? [[`/${name}`, { body: new Uint8Array(readFileSync(new URL(name, folder))), type }] as const] : [];
  })]);
}

/** An address as limits should see it. One home or phone has a whole block of IPv6 addresses, so only the block counts. */
function addressKey(address: string): string | null {
  const plain = address.trim().replace(/^::ffff:(?=\d+\.)/i, "");
  if (isIP(plain) === 4) return plain;
  if (isIP(plain) !== 6) return null;
  // The URL parser writes every IPv6 address the same short way.
  const [start = "", end] = new URL(`http://[${plain.split("%")[0]}]`).hostname.slice(1, -1).split("::");
  const [before, after] = [start, end ?? ""].map((part) => part.split(":").filter(Boolean));
  const all = [...before!, ...Array(end === undefined ? 0 : 8 - before!.length - after!.length).fill("0"), ...after!];
  return `${all.slice(0, 4).join(":")}::/64`;
}

/**
 * Where a request came from. Anyone can send any header, so one is only believed if it is named in the settings,
 * which should only be done if the host always sets it itself. X-Forwarded-For is never read, because visitors
 * can add to it. Otherwise it is whoever connected to us.
 */
export function visitorOf(headers: IncomingHttpHeaders, connected = "", header = ""): string {
  const named = headers[header.trim().toLowerCase()];
  return (typeof named === "string" && addressKey(named)) || addressKey(connected) || "unknown";
}

/** Connects the app, which speaks web-standard requests, to Node's own server. */
export function serve(
  app: (request: Request, visitor: string) => Promise<Response>, port: number, publicUrl: string,
  { host, visitorHeader }: { host?: string; visitorHeader?: string | undefined } = {},
): Promise<Server> {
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
        visitorOf(req.headers, req.socket.remoteAddress, visitorHeader),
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
  return new Promise((done) => server.listen(port, host, () => done(server)));
}
