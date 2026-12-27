import { createHmac, timingSafeEqual } from "node:crypto";

/** What to answer when Meta first checks one of our addresses, or null if it isn't Meta. */
export function challenge(query: URLSearchParams, verifyToken: string): string | null {
  const known = query.get("hub.mode") === "subscribe" && query.get("hub.verify_token") === verifyToken;
  return known ? query.get("hub.challenge") : null;
}

/** What Meta sent, or null if the signature is wrong. */
export function openSigned<T>(body: Uint8Array, signature: string, appSecret: string): T | null {
  const right = Buffer.from(`sha256=${createHmac("sha256", appSecret).update(body).digest("hex")}`);
  const given = Buffer.from(signature);
  if (right.length !== given.length || !timingSafeEqual(right, given)) return null;
  return JSON.parse(Buffer.from(body).toString("utf8")) as T;
}
