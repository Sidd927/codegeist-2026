// Forge LLM model catalogue and pricing, from the runtime model list (`list()` in @forge/llm: free, no
// tokens). Each entry has `model`, `status` (active | deprecated) and `pricing` (credits per 1M tokens).
// Forge pricing: $0.10 per input credit and $0.50 per output credit (forge-llms-api-pricing, checked
// for Stage D). Unknown prices use a conservative Opus tier, so the spend cap is never underestimated.
//
// Model validation: when the list has been read and the configured model is not in it, the model is
// `unknown` and NO AI call is made or reserved for it. When the list cannot be read (or is empty), the
// model is `unverified`: AI calls are still made (a list outage must not switch off a working model),
// priced at the conservative tier, and Settings says the model could not be confirmed.
const FALLBACK = { inputCreditsPerMillionTokens: 50, outputCreditsPerMillionTokens: 50 };
export const CATALOG_TTL_MS = 60 * 60_000; // a list that was read is reused for an hour
export const CATALOG_RETRY_MS = 5 * 60_000; // a list that could not be read is retried after 5 minutes
export function createPricing(listModels, { clock = () => Date.now() } = {}) {
  let cache = null; // { at, models: Map | null }  (null: the list could not be read)
  async function catalog() {
    const fresh = cache && clock() - cache.at < (cache.models ? CATALOG_TTL_MS : CATALOG_RETRY_MS);
    if (fresh) return cache;
    try {
      const l = await listModels();
      const entries = (Array.isArray(l?.models) ? l.models : []).filter((m) => typeof m?.model === 'string');
      cache = { at: clock(), models: entries.length ? new Map(entries.map((m) => [m.model, m])) : null };
    } catch {
      cache = { at: clock(), models: null };
    }
    return cache;
  }
  async function ratesFor(model) {
    const p = (await catalog()).models?.get(model)?.pricing ?? FALLBACK;
    // USD per token × 1e6 = micro-USD per token
    return { inMicros: (p.inputCreditsPerMillionTokens ?? 50) * 0.1, outMicros: (p.outputCreditsPerMillionTokens ?? 50) * 0.5 };
  }
  return {
    ratesFor,
    /** 'active' | 'deprecated' | 'unknown' (not offered: never called) | 'unverified' (list unreadable). */
    async modelState(model) {
      const c = await catalog();
      if (!c.models) return 'unverified';
      const m = c.models.get(model);
      if (!m) return 'unknown';
      return m.status === 'deprecated' ? 'deprecated' : 'active';
    },
    /** Cost in micro-USD for a call (rounded up). */
    async costMicros(model, tokensIn, tokensOut) {
      const r = await ratesFor(model);
      return Math.ceil((tokensIn ?? 0) * r.inMicros + (tokensOut ?? 0) * r.outMicros);
    },
  };
}
/** Input-token upper bound for reservations: one token per character (ordinary text averages 3–4
 *  characters per token), plus the system prompt and tool schema. Over-reserving is harmless (it is
 *  settled to the actual cost right after the call); under-reserving could let the cap be exceeded. */
export const estimateInputTokens = (textChars) => textChars + 1_600;
