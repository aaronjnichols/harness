// POST with retries for rate limits, server errors and dropped connections.
import { APIError, Interrupted, type StreamSink } from "./types.ts";
import { VERSION } from "../config.ts";

export const USER_AGENT = `nothing/${VERSION}`;
const MAX_ATTEMPTS = 6;

const sleep = (ms: number, signal?: AbortSignal) => new Promise<void>((res, rej) => {
  const t = setTimeout(res, ms);
  signal?.addEventListener("abort", () => { clearTimeout(t); rej(new Interrupted()); }, { once: true });
});

function retryAfterMs(h: Headers): number | undefined {
  const v = h.get("retry-after");
  if (!v) return undefined;
  const s = Number(v);
  if (Number.isFinite(s)) return s * 1000;
  const d = Date.parse(v);
  return Number.isFinite(d) ? Math.max(0, d - Date.now()) : undefined;
}

export const retryable = (status: number) => status === 408 || status === 409 || status === 429 || status >= 500;

/**
 * Sends the request and hands the response to `consume`. A retryable HTTP status, or a network error before or
 * while reading the stream, starts the whole call again after a backoff. `headers` is a function so a refreshed
 * token is used on the next attempt.
 */
export async function postStream<T>(url: string, headers: () => Promise<Record<string, string>>, body: unknown,
  consume: (res: Response) => Promise<T>, opts: { signal?: AbortSignal; sink?: StreamSink; onAuthError?: () => Promise<boolean> }): Promise<T> {
  let authRetried = false;
  for (let attempt = 1; ; attempt++) {
    if (opts.signal?.aborted) throw new Interrupted();
    let res: Response;
    try {
      res = await fetch(url, {
        method: "POST", body: JSON.stringify(body), signal: opts.signal,
        headers: { "content-type": "application/json", "user-agent": USER_AGENT, ...(await headers()) },
      });
    } catch (e: any) {
      if (opts.signal?.aborted) throw new Interrupted();
      if (attempt >= MAX_ATTEMPTS) throw e;
      opts.sink?.retry?.(`network error (${e?.cause?.code ?? e?.message}); retrying`);
      await sleep(backoff(attempt), opts.signal);
      continue;
    }
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      if (res.status === 401 && opts.onAuthError && !authRetried) {
        authRetried = true;
        if (await opts.onAuthError()) { attempt--; continue; }
      }
      if (retryable(res.status) && attempt < MAX_ATTEMPTS) {
        const wait = retryAfterMs(res.headers) ?? backoff(attempt);
        opts.sink?.retry?.(`HTTP ${res.status}; retrying in ${(wait / 1000).toFixed(1)}s`);
        await sleep(wait, opts.signal);
        continue;
      }
      throw new APIError(res.status, text);
    }
    try {
      return await consume(res);
    } catch (e: any) {
      if (opts.signal?.aborted) throw new Interrupted();
      if (e instanceof APIError || attempt >= MAX_ATTEMPTS) throw e;
      opts.sink?.retry?.(`stream interrupted (${e?.message}); retrying the call`);
      await sleep(backoff(attempt), opts.signal);
    }
  }
}

function backoff(attempt: number): number {
  const base = Math.min(30_000, 500 * 2 ** (attempt - 1));
  return base * (0.9 + Math.random() * 0.2);
}
