// Usage accounting, list-price cost and the one-line status footer (arXiv 2612.02442, Appendix B).

export interface Usage {
  input: number;        // all input tokens of the call, cached ones included
  cached: number;       // input tokens read from the prompt cache
  cacheWrite: number;   // input tokens written to the cache (Anthropic only)
  output: number;       // output tokens, reasoning included
}

export const zeroUsage = (): Usage => ({ input: 0, cached: 0, cacheWrite: 0, output: 0 });

export interface Price {
  input: number; cached: number; output: number; cacheWrite?: number;
  // Long-context tier: above `above` context tokens, these prices apply to the whole call.
  long?: { above: number; input: number; cached: number; output: number };
}

// USD per 1M tokens, list prices. Subscription sign-ins show what the same tokens would cost on the API.
export const PRICES: Record<string, Price> = {
  "gpt-6.1-sol": { input: 2, cached: 0.1, output: 10, long: { above: 272_000, input: 4, cached: 0.2, output: 15 } },
  "gpt-6.2-sol": { input: 2, cached: 0.1, output: 10, long: { above: 272_000, input: 4, cached: 0.2, output: 15 } },
  "gpt-6-astra": { input: 10, cached: 1, output: 50 },
  "claude-fable-5-2": { input: 8, cached: 0.2, output: 40, cacheWrite: 10 },
  "claude-opus-5-5": { input: 4, cached: 0.2, output: 20, cacheWrite: 5 },
  "claude-sonnet-5-5": { input: 2, cached: 0.1, output: 10, cacheWrite: 2.5 },
  "claude-haiku-5-5": { input: 0.1, cached: 0.01, output: 0.5, cacheWrite: 0.125 },
};

/** Add prices at run time (e.g. from a provider's model list). */
export function registerPrice(model: string, p: Price): void { PRICES[model] ??= p; }

export function priceFor(model: string): Price | undefined {
  return PRICES[model] ?? PRICES[model.replace(/^[^/]+\//, "")];
}

/** Cost of one call. `input` includes cached and cache-write tokens; each part is billed at its own rate. */
export function callCost(model: string, u: Usage): number | undefined {
  const p = priceFor(model);
  if (!p) return undefined;
  const r = p.long && u.input > p.long.above ? { ...p, ...p.long } : p;
  const uncached = Math.max(0, u.input - u.cached - u.cacheWrite);
  return (uncached * r.input + u.cached * r.cached + u.cacheWrite * (p.cacheWrite ?? r.input) + u.output * r.output) / 1e6;
}

export class Meter {
  turn = 0;
  context = 0;               // tokens in the latest call: its input plus its output
  total: Usage = zeroUsage();
  cost = 0;
  costKnown = true;
  readonly started = Date.now();
  startedOffset = 0;        // minutes already spent in a resumed session, in ms

  add(model: string, u: Usage): void {
    this.turn += 1;
    this.context = u.input + u.output;
    this.total.input += u.input; this.total.cached += u.cached;
    this.total.cacheWrite += u.cacheWrite; this.total.output += u.output;
    const c = callCost(model, u);
    if (c === undefined) this.costKnown = false; else this.cost += c;
  }

  minutes(now = Date.now()): number { return (now - this.started + this.startedOffset) / 60_000; }

  footer(now = Date.now()): string {
    const t = this.total;
    const cost = this.costKnown ? `$${this.cost.toFixed(2)}` : "$?";
    return `[harness] turn ${this.turn} | context ${this.context} tokens | total in ${t.input} (cached ${t.cached}) out ${t.output} | ${cost} | ${this.minutes(now).toFixed(1)} min elapsed`;
  }
}
