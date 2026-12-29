import { createHash, randomBytes } from "node:crypto";

export interface Session {
  access: string;
  refresh: string;
  /** Seconds until `access` stops working. */
  lasts: number;
}

/** Someone signed in. The email is only used to show them which account they are using. */
export interface Person {
  id: string;
  email: string;
}

export interface Ways {
  google: boolean;
  email: boolean;
}

export interface Auth {
  /** Emails a one-time code. */
  sendCode(email: string): Promise<void>;
  /** Null if the code is wrong or too old. */
  checkCode(email: string, code: string): Promise<Session | null>;
  refresh(token: string): Promise<Session | null>;
  /** Who is signed in, or null. */
  user(access: string): Promise<Person | null>;
  signOut(access: string): Promise<void>;
  /** Which ways to sign in are switched on. */
  ways(): Promise<Ways>;
  googleUrl(returnTo: string, challenge: string): string;
  finishGoogle(code: string, verifier: string, returnTo: string): Promise<Session | null>;
  /** Signs in to a hackathon judge's account, and makes it first if it is new. It can't open anyone else's. */
  judge(number: number, isNew: boolean): Promise<{ session: Session; userId: string }>;
}

/** No email can ever reach this address, so nobody else can sign up with it. */
export const judgeEmail = (number: number) => `judge-${number}@judges.invalid`;

export class AuthError extends Error {
  readonly status: number;
  constructor(status: number) {
    super(`Sign-in failed with ${status}`);
    this.status = status;
  }
}

/** Proves that the browser that comes back from Google is the one that left. */
export function newVerifier(): { verifier: string; challenge: string } {
  const verifier = randomBytes(32).toString("base64url");
  return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") };
}

/** The same Google client that Supabase has. */
export interface GoogleClient {
  id: string;
  secret: string;
}

export class SupabaseAuth implements Auth {
  readonly #url: string;
  readonly #key: string;
  readonly #fetch: typeof fetch;
  readonly #client: GoogleClient | undefined;
  readonly #secretKey: string;
  #ways: { on: Ways; until: number } | undefined;

  /** With `client`, Google sends people straight back here, so its page shows our address and not Supabase's. `secretKey` is only for the judges' accounts. */
  constructor(url: string, publishableKey: string, fetchImpl: typeof fetch = fetch, client?: GoogleClient, secretKey = "") {
    this.#client = client;
    this.#secretKey = secretKey;
    this.#url = `${url}/auth/v1`;
    this.#key = publishableKey;
    this.#fetch = fetchImpl;
  }

  #send(path: string, body?: object, access?: string): Promise<Response> {
    return this.#fetch(this.#url + path, {
      method: body ? "POST" : "GET",
      headers: {
        apikey: this.#key,
        ...(access ? { authorization: `Bearer ${access}` } : {}),
        ...(body ? { "content-type": "application/json" } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(15_000),
    });
  }

  async #session(path: string, body: object): Promise<Session | null> {
    const res = await this.#send(path, body);
    // 4xx means the code or token was refused. Being told to slow down is not the same as a wrong code.
    if (res.status >= 400 && res.status < 500 && res.status !== 429) return null;
    if (!res.ok) throw new AuthError(res.status);
    const data = (await res.json()) as { access_token: string; refresh_token: string; expires_in: number };
    return { access: data.access_token, refresh: data.refresh_token, lasts: data.expires_in };
  }

  async sendCode(email: string): Promise<void> {
    const res = await this.#send("/otp", { email, create_user: true });
    if (!res.ok) throw new AuthError(res.status);
  }

  checkCode(email: string, code: string) {
    return this.#session("/verify", { type: "email", email, token: code });
  }

  #asAdmin(path: string, body: object): Promise<Response> {
    return this.#fetch(`${this.#url}/admin${path}`, {
      method: "POST",
      headers: { apikey: this.#secretKey, authorization: `Bearer ${this.#secretKey}`, "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    });
  }

  /** There is no password. Supabase gives our server a token that works once, and it is used here straight away. */
  async judge(number: number, isNew: boolean): Promise<{ session: Session; userId: string }> {
    const email = judgeEmail(number);
    if (isNew) {
      const made = await this.#asAdmin("/users", { email, email_confirm: true, app_metadata: { judge: number } });
      // 422 means it was made before, by a try that didn't finish.
      if (!made.ok && made.status !== 422) throw new AuthError(made.status);
    }
    const res = await this.#asAdmin("/generate_link", { type: "magiclink", email });
    if (!res.ok) throw new AuthError(res.status);
    const account = (await res.json()) as { id: string; email?: string; app_metadata?: { judge?: number }; hashed_token: string };
    // Only the secret key can write this mark, so an account without it isn't one of ours.
    if (account.email !== email || account.app_metadata?.judge !== number) throw new Error("That isn't a judge's account");
    const session = await this.#session("/verify", { type: "magiclink", token_hash: account.hashed_token });
    if (!session) throw new Error("Supabase refused a judge's sign-in");
    return { session, userId: account.id };
  }

  refresh(token: string) {
    return this.#session("/token?grant_type=refresh_token", { refresh_token: token });
  }

  async user(access: string): Promise<Person | null> {
    const res = await this.#send("/user", undefined, access);
    if (res.status === 401 || res.status === 403) return null;
    if (!res.ok) throw new AuthError(res.status);
    const { id, email } = (await res.json()) as { id: string; email?: string };
    return { id, email: email ?? "" };
  }

  async signOut(access: string): Promise<void> {
    await this.#send("/logout?scope=local", {}, access);
  }

  /** Asks Supabase, so each way only shows once it is really set up there. Emailed codes are only for when Google is off. */
  async ways(): Promise<Ways> {
    if (this.#ways && this.#ways.until > Date.now()) return this.#ways.on;
    const res = await this.#send("/settings");
    if (!res.ok) return this.#ways?.on ?? { google: false, email: true };
    const { external } = (await res.json()) as { external?: Partial<Ways> };
    const google = external?.google === true;
    const on = { google, email: !google && external?.email !== false };
    this.#ways = { on, until: Date.now() + 5 * 60_000 };
    return on;
  }

  googleUrl(returnTo: string, challenge: string): string {
    if (this.#client) {
      return `https://accounts.google.com/o/oauth2/v2/auth?${new URLSearchParams({
        client_id: this.#client.id, redirect_uri: returnTo, response_type: "code", scope: "openid email profile",
        code_challenge: challenge, code_challenge_method: "S256", prompt: "select_account",
      })}`;
    }
    const query = new URLSearchParams({
      provider: "google", redirect_to: returnTo, code_challenge: challenge, code_challenge_method: "s256",
      // Always ask which Google account, so signing out is a way to switch.
      prompt: "select_account",
    });
    return `${this.#url}/authorize?${query}`;
  }

  async finishGoogle(code: string, verifier: string, returnTo: string): Promise<Session | null> {
    if (this.#client) {
      const res = await this.#fetch("https://oauth2.googleapis.com/token", {
        method: "POST",
        body: new URLSearchParams({
          client_id: this.#client.id, client_secret: this.#client.secret, redirect_uri: returnTo,
          grant_type: "authorization_code", code, code_verifier: verifier,
        }),
        signal: AbortSignal.timeout(15_000),
      });
      if (res.status === 400) return null;
      if (!res.ok) throw new AuthError(res.status);
      const { id_token } = (await res.json()) as { id_token: string };
      // Supabase checks Google's signature, and finds or makes the same account as before.
      return this.#session("/token?grant_type=id_token", { provider: "google", id_token });
    }
    return this.#session("/token?grant_type=pkce", { auth_code: code, code_verifier: verifier });
  }
}
