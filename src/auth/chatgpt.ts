// Sign in with ChatGPT: OpenAI's documented self-serve flow for open-source, locally run agents
// (developers.openai.com/siwc/token-sharing-open-source). The first sign-in registers this install with
// client_id=dynamic_agent_client and receives an issued client id; later sign-ins and refreshes use that id.
// The access token is a Bearer token for api.openai.com/v1/responses and draws on the ChatGPT plan's usage.
import http from "node:http";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { loadAuth, saveAuth, hostId, home, type ChatGPTAccount } from "../config.ts";

export const DYNAMIC_CLIENT_ID = "dynamic_agent_client";
export const RESOURCE = "https://api.openai.com/v1";
export const PLAN_SCOPE = "chatgpt.tokens.use.direct";
export const SCOPE = `openid profile email offline_access resource.invoke ${PLAN_SCOPE}`;
export const CALLBACK_PATH = "/auth/callback";
export const DEFAULT_PORT = 1455;
const REFRESH_MARGIN_S = 300;
const TERMINAL = new Set(["invalid_grant", "invalid_refresh_token", "token_expired", "refresh_token_expired", "refresh_token_invalidated", "refresh_token_reused"]);

export class NeedLogin extends Error {}

export const authBase = () => (process.env.NOTHING_AUTH_BASE || "https://auth.openai.com").replace(/\/$/, "");
export const b64url = (b: Buffer) => b.toString("base64url");

export function pkce(): { verifier: string; challenge: string } {
  const verifier = b64url(crypto.randomBytes(32));
  return { verifier, challenge: b64url(crypto.createHash("sha256").update(verifier).digest()) };
}

export function jwtClaims(token: string): any {
  try { return JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString("utf8")); }
  catch { throw new Error("malformed ID token"); }
}

async function postForm(url: string, fields: Record<string, string>): Promise<any> {
  const res = await fetch(url, { method: "POST", body: new URLSearchParams(fields), headers: { accept: "application/json" } });
  const text = await res.text();
  let data: any = {};
  try { data = text ? JSON.parse(text) : {}; } catch { /* not JSON */ }
  if (!res.ok) {
    const code = typeof data.error === "string" ? data.error : data.error?.code ?? data.code;
    const e: any = new Error(`HTTP ${res.status} ${code ?? ""}`.trim());
    e.code = code; e.status = res.status;
    throw e;
  }
  return data;
}

function applyToken(acct: ChatGPTAccount, tok: any, refresh = false): void {
  // A refresh response may leave out refresh_token (no rotation): keep the one we have.
  for (const f of refresh ? ["access_token", "expires_in"] : ["access_token", "refresh_token", "expires_in"]) if (!tok[f]) throw new Error(`token response is missing ${f}`);
  acct.access_token = tok.access_token;
  acct.refresh_token = tok.refresh_token || acct.refresh_token;
  acct.expires_at = Date.now() / 1000 + Number(tok.expires_in);
  acct.scopes = String(tok.scope ?? "").split(/\s+/).filter(Boolean).length ? String(tok.scope).split(/\s+/) : acct.scopes;
  if (tok.id_token) acct.id_token = tok.id_token;
}

/** A valid access token, refreshed when it is near expiry (or when forced after a 401). */
export async function accessToken(force = false): Promise<string> {
  const a = loadAuth();
  const acct = a.chatgpt;
  if (!acct?.refresh_token) throw new NeedLogin("not signed in with ChatGPT; run `nothing login chatgpt`");
  if (!force && (acct.expires_at ?? 0) - REFRESH_MARGIN_S > Date.now() / 1000) return acct.access_token!;
  return withLock(async () => {
    const fresh = loadAuth();
    const cur = fresh.chatgpt!;
    if (!force && (cur.expires_at ?? 0) - REFRESH_MARGIN_S > Date.now() / 1000) return cur.access_token!;
    if (force && cur.access_token !== acct.access_token) return cur.access_token!;   // another process refreshed
    try {
      const tok = await postForm(`${authBase()}/api/accounts/oauth/token`, {
        grant_type: "refresh_token", client_id: cur.client_id, refresh_token: cur.refresh_token!, resource: RESOURCE,
      });
      applyToken(cur, tok, true);
      saveAuth(fresh);
      return cur.access_token!;
    } catch (e: any) {
      if (TERMINAL.has(e.code)) {
        delete cur.access_token; delete cur.refresh_token; delete cur.expires_at;
        saveAuth(fresh);
        throw new NeedLogin(`the ChatGPT sign-in is no longer valid (${e.code}); run \`nothing login chatgpt\``);
      }
      throw new Error(`token refresh failed (${e.message})`);
    }
  });
}

/** Refresh tokens rotate: serialize refreshes across processes so two never race. */
async function withLock<T>(fn: () => Promise<T>): Promise<T> {
  const lock = path.join(home(), "auth.lock");
  fs.mkdirSync(home(), { recursive: true });
  for (let i = 0; ; i++) {
    try { fs.mkdirSync(lock); break; } catch {
      try { if (Date.now() - fs.statSync(lock).mtimeMs > 30_000) { fs.rmdirSync(lock); continue; } } catch { /* gone */ }
      if (i > 300) throw new Error("timed out waiting for the auth lock");
      await new Promise((r) => setTimeout(r, 100));
    }
  }
  try { return await fn(); } finally { try { fs.rmdirSync(lock); } catch { /* ignore */ } }
}

export interface LoginIO {
  notify(msg: string): void;
  /** Ask for a line of input (used for the paste-the-redirect-URL fallback). Return null to keep waiting for the browser. */
  ask?(question: string): Promise<string | null>;
  openBrowser?(url: string): void;
  port?: number;
  manual?: boolean;
}

/** Browser sign-in with PKCE. Returns the signed-in email (if any). */
export async function login(io: LoginIO): Promise<string | undefined> {
  const store = loadAuth();
  const existing = store.chatgpt;
  const reauth = !!existing?.client_id && existing.client_id !== DYNAMIC_CLIENT_ID;
  const clientId = reauth ? existing!.client_id : DYNAMIC_CLIENT_ID;
  const { verifier, challenge } = pkce();
  const state = b64url(crypto.randomBytes(32)), nonce = b64url(crypto.randomBytes(32));

  const cb = await startCallback(state, io.manual ? 0 : (io.port ?? DEFAULT_PORT));
  const redirectUri = `http://127.0.0.1:${cb.port}${CALLBACK_PATH}`;
  const params = new URLSearchParams({
    client_id: clientId, response_type: "code", redirect_uri: redirectUri, scope: SCOPE, resource: RESOURCE,
    state, nonce, code_challenge: challenge, code_challenge_method: "S256", ext_agent_host_id: hostId(),
  });
  if (reauth && existing?.email) params.set("login_hint", existing.email);
  if (!reauth) params.set("agent_name_hint", "nothing");
  const url = `${authBase()}/api/accounts/authorize?${params}`;

  let result: Record<string, string>;
  try {
    io.notify(`Continue with ChatGPT in your browser. If it does not open, visit:\n\n  ${url}\n`);
    if (!io.manual) (io.openBrowser ?? openBrowser)(url);
    const pasted = io.ask
      ? io.ask(`On a remote machine? After signing in, paste the full URL your browser was sent to (it starts with ${redirectUri}), or just wait: `)
          .then((line) => (line ? parseCallbackUrl(line, state) : new Promise<never>(() => {})))
      : new Promise<never>(() => {});
    result = await Promise.race([cb.result, pasted, timeout(10 * 60_000)]);
  } finally { cb.close(); }

  if (result.error) throw new Error(`ChatGPT sign-in was not completed (${result.error})`);
  let issued = result.client_id;
  if (reauth) {
    if (issued && issued !== clientId) throw new Error("the callback returned a different client id than this registration; not saved");
    issued = clientId;
  } else if (!issued || issued === DYNAMIC_CLIENT_ID) throw new Error("registration incomplete: the callback did not contain an issued client id");

  const tok = await postForm(`${authBase()}/api/accounts/oauth/token`, {
    grant_type: "authorization_code", client_id: issued, code: result.code, code_verifier: verifier, redirect_uri: redirectUri, resource: RESOURCE,
  });
  if (!tok.id_token) throw new Error("token response did not contain an ID token");
  const claims = checkIdToken(tok.id_token, issued, nonce);
  const acct: ChatGPTAccount = { ...(existing ?? {}), client_id: issued, subject: claims.sub, email: claims.email };
  applyToken(acct, tok);
  const fresh = loadAuth();
  fresh.chatgpt = acct;
  saveAuth(fresh);
  return claims.email;
}

export function checkIdToken(idToken: string, clientId: string, nonce: string): any {
  const c = jwtClaims(idToken);
  const aud = Array.isArray(c.aud) ? c.aud : [c.aud];
  if (c.iss !== authBase()) throw new Error("ID token issuer does not match");
  if (!aud.includes(clientId)) throw new Error("ID token audience does not match the issued client id");
  if ((c.exp ?? 0) < Date.now() / 1000 - 60) throw new Error("ID token has expired");
  if (c.nonce !== nonce) throw new Error("ID token nonce does not match this sign-in");
  if (!c.sub) throw new Error("ID token has no subject");
  return c;
}

export function parseCallbackUrl(line: string, state: string): Record<string, string> {
  let u: URL;
  try { u = new URL(line.trim()); } catch { return { error: "the pasted text is not a URL" }; }
  const q = Object.fromEntries(u.searchParams);
  if (q.state !== state) return { error: "state_mismatch" };
  if (!q.code && !q.error) return { error: "missing_code" };
  return q;
}

function timeout(ms: number): Promise<never> {
  return new Promise((_, rej) => setTimeout(() => rej(new Error("timed out waiting for the browser sign-in")), ms).unref());
}

async function startCallback(state: string, port: number): Promise<{ port: number; result: Promise<Record<string, string>>; close(): void }> {
  let resolve!: (r: Record<string, string>) => void;
  const result = new Promise<Record<string, string>>((r) => { resolve = r; });
  const page = (res: http.ServerResponse, status: number, text: string) => {
    res.writeHead(status, { "content-type": "text/html; charset=utf-8" });
    res.end(`<!doctype html><meta charset=utf-8><title>nothing</title><body style="font-family:system-ui;padding:3em"><p>${text}</p></body>`);
  };
  const server = http.createServer((req, res) => {
    const u = new URL(req.url ?? "/", "http://127.0.0.1");
    if (u.pathname !== CALLBACK_PATH) return page(res, 404, "Not found.");
    const q = Object.fromEntries(u.searchParams);
    if (q.state !== state) return page(res, 400, "This sign-in link does not match the pending sign-in.");
    if (q.error) page(res, 400, "ChatGPT was not connected. You can close this window.");
    else if (!q.code) { page(res, 400, "The callback did not contain an authorization code."); q.error = "missing_code"; }
    else page(res, 200, "Signed in. You can close this window and return to the terminal.");
    resolve(q);
  });
  const listen = (p: number) => new Promise<number>((ok, fail) => {
    server.once("error", fail);
    server.listen(p, "127.0.0.1", () => ok((server.address() as any).port));
  });
  let actual: number;
  try { actual = await listen(port); } catch { actual = await listen(0); }
  return { port: actual, result, close: () => server.close() };
}

function openBrowser(url: string): void {
  const cmd = process.platform === "darwin" ? "open" : process.platform === "win32" ? "cmd" : "xdg-open";
  const args = process.platform === "win32" ? ["/c", "start", "", url] : [url];
  try { spawn(cmd, args, { stdio: "ignore", detached: true }).on("error", () => {}).unref(); } catch { /* print only */ }
}

export async function logout(): Promise<void> {
  const a = loadAuth();
  const acct = a.chatgpt;
  if (acct?.refresh_token) {
    try {
      const conf = await (await fetch(`${authBase()}/.well-known/openid-configuration`)).json() as any;
      if (conf.revocation_endpoint) await postForm(conf.revocation_endpoint, { token: acct.refresh_token, token_type_hint: "refresh_token", client_id: acct.client_id });
    } catch { /* tokens are cleared locally either way */ }
    delete acct.access_token; delete acct.refresh_token; delete acct.id_token; delete acct.expires_at;
    saveAuth(a);
  }
}
