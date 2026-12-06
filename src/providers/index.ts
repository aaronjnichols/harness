import { apiKey, KEY_ENV, type ProviderId, type Settings } from "../config.ts";
import { accessToken } from "../auth/chatgpt.ts";
import { ResponsesAdapter } from "./responses.ts";
import { AnthropicAdapter } from "./anthropic.ts";
import { ChatAdapter } from "./chat.ts";
import type { Adapter } from "./types.ts";

export const DEFAULT_BASE: Record<ProviderId, string> = {
  chatgpt: "https://api.openai.com/v1",
  openai: "https://api.openai.com/v1",
  anthropic: "https://api.anthropic.com",
  "opencode-go": "https://opencode.ai/inference/go",
};

export class NoCredentials extends Error {}

function key(p: "openai" | "anthropic" | "opencode-go"): string {
  const k = apiKey(p);
  if (!k) throw new NoCredentials(`no ${p} credentials: run \`nothing login ${p}\` or set ${KEY_ENV[p]}`);
  return k;
}

/** Which wire format OpenCode Go should use for a model (every Go model accepts every API; native is best). */
export function goApi(model: string): "responses" | "anthropic" | "chat" {
  if (/^claude-/.test(model)) return "anthropic";
  if (/^(gpt-|grok-|muse-)/.test(model)) return "responses";
  return "chat";
}

export function makeAdapter(provider: ProviderId, model: string, settings: Settings = {}, api?: string): Adapter {
  const base = (settings.base_url?.[provider] ?? process.env[`NOTHING_${provider.toUpperCase().replace("-", "_")}_BASE_URL`] ?? DEFAULT_BASE[provider]).replace(/\/$/, "");
  switch (provider) {
    case "openai":
      key("openai");
      return new ResponsesAdapter({ baseUrl: base, headers: async () => ({ authorization: `Bearer ${key("openai")}` }) });
    case "chatgpt":
      return new ResponsesAdapter({
        baseUrl: base,   // a plan sign-in needs stream:true and no max_output_tokens, which every request already meets
        headers: async () => ({ authorization: `Bearer ${await accessToken()}` }),
        onAuthError: async () => { await accessToken(true); return true; },
      });
    case "anthropic":
      key("anthropic");
      return new AnthropicAdapter({ baseUrl: base, headers: async () => ({ "x-api-key": key("anthropic") }) });
    case "opencode-go": {
      key("opencode-go");
      const auth = async () => ({ authorization: `Bearer ${key("opencode-go")}` });
      const session = (id: string) => ({ "x-opencode-session": id });
      const which = api ?? goApi(model);
      if (which === "anthropic") return new AnthropicAdapter({ baseUrl: `${base}/anthropic`, headers: async () => ({ "x-api-key": key("opencode-go") }), extraHeaders: session });
      if (which === "responses") return new ResponsesAdapter({ baseUrl: `${base}/openai/v1`, headers: auth, extraHeaders: session });
      return new ChatAdapter({ baseUrl: `${base}/openai/v1`, headers: auth, extraHeaders: session });
    }
  }
}
