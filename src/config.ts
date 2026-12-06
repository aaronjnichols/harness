// Settings, credentials and session directories. Everything lives under $NOTHING_HOME (default ~/.nothing).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";

export const VERSION = "0.1.0";

export function home(): string {
  return process.env.NOTHING_HOME || path.join(os.homedir(), ".nothing");
}

export type ProviderId = "chatgpt" | "openai" | "anthropic" | "opencode-go";
export const PROVIDERS: ProviderId[] = ["chatgpt", "openai", "anthropic", "opencode-go"];

export const DEFAULT_MODEL: Record<ProviderId, string> = {
  chatgpt: "gpt-6.1-sol",
  openai: "gpt-6.1-sol",
  anthropic: "claude-opus-5-5",
  "opencode-go": "kimi-k3.1-pro",
};

export interface Settings {
  provider?: ProviderId;
  model?: string;
  effort?: string;
  base_url?: Partial<Record<ProviderId, string>>;
}

export function writePrivate(file: string, text: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text, { mode: 0o600 });
  fs.renameSync(tmp, file);
  fs.chmodSync(file, 0o600);
}

function readJson<T>(file: string, fallback: T): T {
  try { return JSON.parse(fs.readFileSync(file, "utf8")) as T; } catch { return fallback; }
}

export function loadSettings(): Settings { return readJson(path.join(home(), "settings.json"), {} as Settings); }
export function saveSettings(s: Settings): void {
  fs.mkdirSync(home(), { recursive: true });
  fs.writeFileSync(path.join(home(), "settings.json"), JSON.stringify(s, null, 2) + "\n");
}

// ---- credentials -------------------------------------------------------------------------------------------- //
export interface ChatGPTAccount {
  client_id: string; subject?: string; email?: string;
  access_token?: string; refresh_token?: string; id_token?: string; expires_at?: number; scopes?: string[];
}
export interface AuthFile { keys: Partial<Record<"openai" | "anthropic" | "opencode-go", string>>; chatgpt?: ChatGPTAccount; host_id?: string }

const authPath = () => path.join(home(), "auth.json");
export function loadAuth(): AuthFile { const a = readJson<AuthFile>(authPath(), { keys: {} }); a.keys ??= {}; return a; }
export function saveAuth(a: AuthFile): void { writePrivate(authPath(), JSON.stringify(a, null, 2) + "\n"); }

export const KEY_ENV: Record<"openai" | "anthropic" | "opencode-go", string> = {
  openai: "OPENAI_API_KEY", anthropic: "ANTHROPIC_API_KEY", "opencode-go": "OPENCODE_API_KEY",
};

/** An API key: the environment wins over a saved key. */
export function apiKey(p: "openai" | "anthropic" | "opencode-go"): string | undefined {
  return process.env[KEY_ENV[p]] || loadAuth().keys[p] || undefined;
}

export function hostId(): string {
  const a = loadAuth();
  if (!a.host_id) { a.host_id = crypto.randomUUID(); saveAuth(a); }
  return a.host_id;
}

// ---- sessions ----------------------------------------------------------------------------------------------- //
export interface Session { id: string; dir: string; transcriptPath: string }

export function newSession(dir?: string): Session {
  const id = `${new Date().toISOString().replace(/[-:]/g, "").replace(/\..+/, "")}-${crypto.randomBytes(3).toString("hex")}`;
  const d = path.resolve(dir ?? path.join(home(), "sessions", id));   // never $NOTHING_SESSION: a nested run gets its own
  fs.mkdirSync(d, { recursive: true });
  return { id: crypto.randomUUID(), dir: d, transcriptPath: path.join(d, "transcript.json") };
}

export function openSession(dir: string): Session {
  const d = path.resolve(dir);
  const meta = readJson<{ session_id?: string }>(path.join(d, "meta.json"), {});
  return { id: meta.session_id ?? crypto.randomUUID(), dir: d, transcriptPath: path.join(d, "transcript.json") };
}
