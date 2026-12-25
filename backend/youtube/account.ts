/**
 * File Description: The owner's YouTube sign-in: takes the app file Google gives for a Desktop app, runs Google's official sign-in for installed apps (the owner's own browser, an answer address on this machine, PKCE and a state check), gives out short-lived access tokens, and disconnects. A password never passes through here. The kept sign-in lives in the vault only.
 * Inputs and outputs: Google's client file and the owner's consent in the browser -> a kept sign-in; a kept sign-in -> an access token, or a YoutubeProblem in plain words.
 * Used by: backend/youtube/reader.ts, backend/youtube/routes.ts, backend/youtube/cli.ts.
 */

import crypto from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { z } from "zod";
import { askGoogle, askWithToken, googleAddresses, YOUTUBE_SCOPES, YoutubeProblem } from "./google";
import { deleteSecret, readSecret, requireVault, writeSecret } from "./vault";

const SIGN_IN_MS = 10 * 60_000;
/** How long Google lets a sign-in of a test-mode app live. */
const TEST_MODE_MS = 7 * 24 * 60 * 60_000;

const clientSchema = z.object({ id: z.string().regex(/^[\w.-]+\.apps\.googleusercontent\.com$/).max(200), secret: z.string().regex(/^[\w-]+$/).max(200) });
const keptSchema = z.strictObject({
  schema: z.literal("aideos.youtube-sign-in/1"),
  client: clientSchema,
  signIn: z.strictObject({
    refreshToken: z.string().min(1),
    channel: z.string(),
    connectedAt: z.number(),
    /** When Google ends the sign-in; null when Google did not say. */
    endsAt: z.number().nullable(),
  }).nullable(),
  /** Why the last sign-in stopped working. */
  ended: z.enum(["expired", "revoked"]).nullable(),
});
type Kept = z.infer<typeof keptSchema>;

const tokenSchema = z.object({ access_token: z.string().min(1), refresh_token: z.string().min(1).optional(), refresh_token_expires_in: z.number().optional(), scope: z.string().optional() });
type Tokens = z.infer<typeof tokenSchema>;

/** What people may see of the connection. It never holds a token. */
export interface AccountStatus {
  hasClient: boolean;
  /** The name of the connected channel, or null when not connected. */
  channel: string | null;
  /** When Google will ask for a new sign-in, as an ISO time. */
  endsAt: string | null;
  /** Why an earlier sign-in stopped, in plain words. */
  ended: string | null;
}

// The kept sign-in, or null when nothing was kept. Damaged contents are told without showing them.
function kept(): Kept | null {
  const text = readSecret();
  if (text === null) return null;
  try {
    return keptSchema.parse(JSON.parse(text));
  } catch {
    throw new Error("The kept YouTube sign-in is damaged. Run `aideos youtube disconnect --forget-app` and connect again.");
  }
}

// Keeps the sign-in as plain ASCII, which both kinds of vault give back unchanged.
function keep(next: Kept): void {
  writeSecret(JSON.stringify(next).replace(/[\u0080-￿]/g, (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`));
}

/** What to show about the connection. */
export function accountStatus(): AccountStatus {
  const now = kept();
  return {
    hasClient: now !== null,
    channel: now?.signIn?.channel ?? null,
    endsAt: now?.signIn?.endsAt ? new Date(now.signIn.endsAt).toISOString() : null,
    ended: now?.ended ? new YoutubeProblem(now.ended).message : null,
  };
}

/** Takes the JSON file Google gives for a Desktop app. Only the id and the secret are kept; the addresses inside it are ignored. */
export function saveClientFile(text: string): void {
  if (kept()?.signIn) throw new YoutubeProblem("still-connected");
  let file: unknown;
  try {
    file = JSON.parse(text);
  } catch {
    throw new YoutubeProblem("bad-client");
  }
  const installed = z.object({ installed: z.object({ client_id: z.string(), client_secret: z.string() }) }).safeParse(file).data?.installed;
  const client = clientSchema.safeParse({ id: installed?.client_id, secret: installed?.client_secret });
  if (!client.success) throw new YoutubeProblem("bad-client");
  keep({ schema: "aideos.youtube-sign-in/1", client: client.data, signIn: null, ended: null });
}

// Asks Google for tokens. A refused grant is reported as `refusedGrant`, because its meaning depends on the caller.
async function askForTokens(client: Kept["client"], grant: Record<string, string>, refusedGrant: () => Error): Promise<Tokens> {
  const response = await askGoogle(googleAddresses().token, { method: "POST", redirect: "error", body: new URLSearchParams({ client_id: client.id, client_secret: client.secret, ...grant }) });
  const body: unknown = await response.json().catch(() => null);
  if (response.ok) {
    const tokens = tokenSchema.safeParse(body);
    if (!tokens.success) throw new YoutubeProblem("google-down");
    return tokens.data;
  }
  const code = z.object({ error: z.string() }).safeParse(body).data?.error;
  if (code === "invalid_grant") throw refusedGrant();
  if (code === "invalid_client" || code === "unauthorized_client" || code === "deleted_client") throw new YoutubeProblem("client-gone");
  if (response.status === 429) throw new YoutubeProblem("too-fast");
  if (response.status >= 500) throw new YoutubeProblem("google-down");
  throw new Error(`Google refused the sign-in (${response.status}${code && /^\w{1,60}$/.test(code) ? `, ${code}` : ""}).`);
}

// Tells Google to cancel a token; true when Google no longer accepts it.
async function revoke(token: string): Promise<boolean> {
  try {
    const response = await askGoogle(googleAddresses().revoke, { method: "POST", redirect: "error", body: new URLSearchParams({ token }) });
    if (response.ok) return true;
    return z.object({ error: z.literal("invalid_token") }).safeParse(await response.json().catch(() => null)).success;
  } catch {
    return false;
  }
}

// The name of the channel a token belongs to.
async function channelOf(accessToken: string): Promise<string> {
  const answer: unknown = await (await askWithToken(`${googleAddresses().channels}?${new URLSearchParams({ part: "snippet", mine: "true" })}`, accessToken)).json();
  const channel = z.object({ items: z.array(z.object({ snippet: z.object({ title: z.string() }) })).optional() }).parse(answer).items?.[0];
  if (!channel) throw new YoutubeProblem("no-channel");
  return channel.snippet.title.slice(0, 100);
}

// The page the owner sees in the browser after Google sends them back.
function answerPage(title: string, text: string): string {
  const safe = (value: string) => value.replace(/[&<>"]/g, (char) => `&#${char.charCodeAt(0)};`);
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${safe(title)}</title><style>:root{color-scheme:light dark}body{font:16px/1.5 system-ui,sans-serif;max-width:32rem;margin:20vh auto;padding:0 1.5rem}h1{font-size:1.5rem}</style><h1>${safe(title)}</h1><p>${safe(text)}</p></html>`;
}

/** A sign-in the owner has to finish in the browser. */
export interface SignInAttempt {
  /** Google's page to open. */
  url: string;
  /** Settles with the channel name once connected, or with the reason it was not. */
  done: Promise<string>;
  cancel: () => void;
}

/** Starts a sign-in: listens on this machine for Google's answer and gives the page to open. */
export async function startSignIn(): Promise<SignInAttempt> {
  requireVault();
  const client = kept()?.client;
  if (!client) throw new YoutubeProblem("no-client");
  const verifier = crypto.randomBytes(48).toString("base64url");
  const state = crypto.randomBytes(24).toString("base64url");
  const server = http.createServer();
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const redirect = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  let answered = false;
  let over = false;
  let settle: { connected: (channel: string) => void; failed: (reason: unknown) => void } | null = null;
  const done = new Promise<string>((connected, failed) => {
    settle = { connected, failed };
  });

  // Ends the attempt once; later calls do nothing.
  const finish = (outcome: { channel: string } | { reason: unknown }) => {
    if (over) return;
    over = true;
    clearTimeout(timer);
    server.close();
    server.closeIdleConnections();
    if ("channel" in outcome) settle?.connected(outcome.channel);
    else settle?.failed(outcome.reason);
  };
  const timer = setTimeout(() => finish({ reason: new YoutubeProblem("timed-out") }), SIGN_IN_MS);

  // Turns Google's one-time code into a kept sign-in. Anything incomplete is cancelled at Google again.
  const exchange = async (code: string): Promise<string> => {
    const tokens = await askForTokens(client, { grant_type: "authorization_code", code, code_verifier: verifier, redirect_uri: redirect }, () => new Error("Google did not accept its own sign-in answer. Connect again."));
    try {
      const granted = (tokens.scope ?? "").split(" ").filter(Boolean).sort();
      if (granted.join(" ") !== [...YOUTUBE_SCOPES].sort().join(" ")) throw new YoutubeProblem("missing-permission");
      if (!tokens.refresh_token) throw new YoutubeProblem("google-down");
      const channel = await channelOf(tokens.access_token);
      if (over) throw new YoutubeProblem("cancelled");
      const now = Date.now();
      keep({ schema: "aideos.youtube-sign-in/1", client, ended: null, signIn: { refreshToken: tokens.refresh_token, channel, connectedAt: now, endsAt: tokens.refresh_token_expires_in ? now + tokens.refresh_token_expires_in * 1000 : null } });
      return channel;
    } catch (cause) {
      await revoke(tokens.refresh_token ?? tokens.access_token);
      throw cause;
    }
  };

  server.on("request", (req, res) => {
    const answer = new URL(req.url ?? "/", redirect).searchParams;
    const reply = (status: number, title: string, text: string) => {
      res.writeHead(status, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "Referrer-Policy": "no-referrer", "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'", Connection: "close" });
      res.end(answerPage(title, text));
    };
    const given = Buffer.from(answer.get("state") ?? "");
    const code = answer.get("code");
    const error = answer.get("error");
    // A page that does not know the state cannot finish or stop the sign-in.
    if (req.method !== "GET" || answered || given.length !== state.length || !crypto.timingSafeEqual(given, Buffer.from(state)) || (!code && !error)) {
      reply(400, "Nothing happened", "This address only takes Google's answer to the sign-in that is open now.");
      return;
    }
    answered = true;
    const outcome = code
      ? exchange(code)
      : Promise.reject(error === "access_denied" ? new YoutubeProblem("denied") : new Error(`Google stopped the sign-in${error && /^\w{1,60}$/.test(error) ? ` (${error})` : ""}. Connect again.`));
    outcome.then((channel) => {
      reply(200, "YouTube is connected", `aideos can now read the numbers of "${channel}". You can close this tab.`);
      finish({ channel });
    }, (reason: unknown) => {
      reply(200, "YouTube is not connected", reason instanceof Error ? reason.message : String(reason));
      finish({ reason });
    });
  });

  const query = new URLSearchParams({
    client_id: client.id,
    redirect_uri: redirect,
    response_type: "code",
    scope: YOUTUBE_SCOPES.join(" "),
    code_challenge: crypto.createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
    state,
    access_type: "offline",
    prompt: "consent select_account",
  });
  return { url: `${googleAddresses().signIn}?${query}`, done, cancel: () => finish({ reason: new YoutubeProblem("cancelled") }) };
}

/** Whether a sign-in is kept. */
export function isSignedIn(): boolean {
  return Boolean(kept()?.signIn);
}

/** A new access token (good for about an hour). When Google has ended the sign-in, that is remembered and told. */
export async function freshAccessToken(): Promise<string> {
  const now = kept();
  if (!now?.signIn) throw new YoutubeProblem(now?.ended ?? "not-connected");
  const { refreshToken, connectedAt, endsAt } = now.signIn;
  const tokens = await askForTokens(now.client, { grant_type: "refresh_token", refresh_token: refreshToken }, () => {
    const ended = Date.now() >= (endsAt ?? connectedAt + TEST_MODE_MS) ? "expired" : "revoked";
    // Another window may have connected again meanwhile; that newer sign-in stays.
    if (kept()?.signIn?.refreshToken === refreshToken) keep({ ...now, signIn: null, ended });
    return new YoutubeProblem(ended);
  });
  return tokens.access_token;
}

/** Cancels the sign-in at Google and deletes it here. The app file stays, so connecting again is one press, unless `forgetApp` is set. Returns what happened in plain words. */
export async function disconnect(forgetApp = false): Promise<string> {
  let now: Kept | null = null;
  try {
    now = kept();
  } catch (cause) {
    if (!forgetApp) throw cause;
  }
  if (forgetApp) deleteSecret();
  else if (now?.signIn) keep({ ...now, signIn: null, ended: null });
  if (!now?.signIn) return forgetApp ? "The app file was deleted. YouTube was not connected." : "YouTube was not connected.";
  return (await revoke(now.signIn.refreshToken))
    ? "YouTube is disconnected. The numbers already read are kept."
    : "The sign-in was deleted here, but Google could not be told. Remove aideos yourself at https://myaccount.google.com/connections.";
}
