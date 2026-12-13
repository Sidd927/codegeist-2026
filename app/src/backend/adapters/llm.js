// AI extraction adapter. The LLM transport (`chat`, i.e. @forge/llm) is injected so the adapter is
// testable without billable calls. While `chat` is null (no `llm` module approved in the manifest),
// AI is unavailable and screening uses the deterministic extractor, clearly labelled.
import { SYSTEM_PROMPT, TOOL, toolArgumentsFrom } from '../../core/extraction/schema.js';

export const AI_STATUS = Object.freeze({
  OK: 'ok',
  NOT_ENABLED: 'not_enabled', // no approved LLM module / switch off
  OVER_BUDGET: 'over_budget', // today's call budget is used up
  SPEND_CAP: 'spend_cap_reached', // the installation's cumulative AI spending limit is reached
  UNAVAILABLE: 'unavailable', // transport error or timeout
  MALFORMED: 'malformed_output', // no valid tool call / schema violation
  MODEL_INVALID: 'model_invalid', // the configured model is not offered by Forge LLM (no call made)
});
/**
 * Why a call returned no response, for budget accounting:
 *  - 'timeout'  no answer in time: the request may still have been processed and billed;
 *  - 'not_sent' rejected by the SDK's own validation before any request was made;
 *  - 'rejected' the service refused the request (HTTP 4xx);
 *  - 'error'    any other failure (HTTP 5xx, network): it may have been processed.
 */
export const CALL_FAILURE = Object.freeze({ TIMEOUT: 'timeout', NOT_SENT: 'not_sent', REJECTED: 'rejected', ERROR: 'error' });
const failureOf = (e) => {
  if (e?.code === 'timeout') return CALL_FAILURE.TIMEOUT;
  if (e?.name === 'PromptValidationError') return CALL_FAILURE.NOT_SENT;
  if (Number.isInteger(e?.status) && e.status >= 400 && e.status < 500) return CALL_FAILURE.REJECTED;
  return CALL_FAILURE.ERROR;
};

const withTimeout = (p, ms) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(Object.assign(new Error('timeout'), { code: 'timeout' })), ms))]);

/**
 * @param {{ chat: Function|null, model: string, timeoutMs: number, maxTokens?: number }} opts
 */
export function createLlmAdapter({ chat, model, timeoutMs, maxTokens = 2000 }) {
  return {
    available: typeof chat === 'function',
    model,
    maxTokens,
    /** @returns {Promise<{ status: string, raw?: object, usage?: object, ms: number }>} */
    async extract(text) {
      const t0 = Date.now();
      if (typeof chat !== 'function') return { status: AI_STATUS.NOT_ENABLED, ms: 0 };
      let res;
      try {
        res = await withTimeout(
          chat({
            model,
            max_completion_tokens: maxTokens,
            messages: [
              { role: 'system', content: [{ type: 'text', text: SYSTEM_PROMPT }] },
              { role: 'user', content: [{ type: 'text', text: `<ITEM>${text}</ITEM>` }] },
            ],
            tools: [TOOL],
            tool_choice: 'auto', // forced tool choice is rejected by the 5.5 models (verified, research doc 15 §7.1)
          }),
          timeoutMs,
        );
      } catch (e) {
        return { status: AI_STATUS.UNAVAILABLE, failure: failureOf(e), httpStatus: Number.isInteger(e?.status) ? e.status : null, ms: Date.now() - t0 };
      }
      const raw = toolArgumentsFrom(res);
      const finish = String(res?.choices?.[0]?.finish_reason ?? res?.choices?.[0]?.stop_reason ?? 'unknown').slice(0, 32);
      const usage = { tokensIn: res?.usage?.prompt_tokens ?? res?.usage?.input_tokens ?? null, tokensOut: res?.usage?.completion_tokens ?? res?.usage?.output_tokens ?? null };
      return raw ? { status: AI_STATUS.OK, raw, usage, finish, ms: Date.now() - t0 } : { status: AI_STATUS.MALFORMED, usage, finish, ms: Date.now() - t0 };
    },
  };
}
