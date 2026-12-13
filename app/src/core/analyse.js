// Pure composition of one screening: validate → verify evidence → merge deterministic floor → rules.
// In AI mode the rule-based extractor ALWAYS runs as well. AI may ADD evidence, but it can never
// weaken what the rule-based floor found (including via prompt injection in the ticket text):
//  1. evidence: floor categories, criteria and questions are kept (union), and a recipient the floor
//     identifies as external stays external even if the model calls it internal;
//  2. outcome: if the floor alone reaches an outcome that needs a human decision, the AI-assisted
//     outcome is never less severe than it (R-FLOOR-BOUND). Below that line (CLEAR vs.
//     INVENTORY_UPDATE, both "no review needed") the AI-assisted evaluation decides.
import { validateExtraction, EXTRACTOR_VERSION } from './extraction/schema.js';
import { verifySignals } from './extraction/verify.js';
import { extractWithRules, FALLBACK_VERSION } from './extraction/fallback.js';
import { evaluate, severityOf, RULES_VERSION } from './rules.js';
import { TEXT_VERSION } from './screening-text.js';
import { sanitizeResult } from './redact.js';

/** The least severe outcome that needs a human decision (core/review.js NEEDS_DECISION). */
const FLOOR_BOUND_FROM = severityOf('NEEDS_INFO');

/** Version of everything that can change a screening result for the same text. */
export function pipelineVersion(mode, model = null) {
  return [TEXT_VERSION, RULES_VERSION, FALLBACK_VERSION, mode === 'ai' ? `${EXTRACTOR_VERSION}:${model ?? 'unknown'}` : 'noai'].join('.');
}

const tag = (signals, provenance) => {
  const out = { ...signals };
  for (const k of ['categories', 'criteria', 'recipients', 'transfers', 'retention', 'purposes', 'negations']) out[k] = (signals[k] ?? []).map((s) => ({ ...s, provenance }));
  out.openQuestions = (signals.openQuestions ?? []).map((q) => ({ ...q, provenance }));
  return out;
};

/**
 * Recipients by name (case-insensitive), AI first, floor entries added where the AI did not report
 * the name. One correction: an AI entry that calls a recipient INTERNAL is replaced by the floor's
 * EXTERNAL entry of the same name (with the floor's own verified evidence), so a model cannot remove
 * a vendor finding by relabelling it. Everything else is exactly the previous merge.
 */
function mergeRecipients(ai, floor) {
  const key = (r) => r.name.toLowerCase();
  const floorExternal = new Map((floor ?? []).filter((r) => r.external).map((r) => [key(r), r]));
  const fromAi = (ai ?? []).map((r) => (!r.external && floorExternal.has(key(r)) ? floorExternal.get(key(r)) : r));
  const seen = new Set(fromAi.map(key));
  return [...fromAi, ...(floor ?? []).filter((r) => !seen.has(key(r)))];
}

/** AI signals first; floor signals added where the AI did not report the same value. */
function mergeFloor(ai, floor) {
  const merge = (k, key) => {
    const seen = new Set((ai[k] ?? []).map(key));
    return [...(ai[k] ?? []), ...(floor[k] ?? []).filter((s) => !seen.has(key(s)))];
  };
  return {
    ...ai,
    categories: merge('categories', (s) => s.value),
    criteria: merge('criteria', (s) => s.value),
    recipients: mergeRecipients(ai.recipients, floor.recipients),
    // Negations come from the AI only (dropping the floor's own can only make the outcome stricter).
    // A negation can never outrank high-risk criteria (R-NEG) or lower a floor review outcome
    // (R-FLOOR-BOUND), so an injected "no personal data" sentence cannot clear flagged text.
    negations: ai.negations ?? [],
    openQuestions: [...(ai.openQuestions ?? []), ...(floor.openQuestions ?? [])],
    changeType: ai.changeType,
  };
}

/**
 * @param {{ text: string, segments: object[] }} screeningText
 * @param {object|null} raw     raw AI tool arguments (mode 'ai'); ignored in mode 'rules'
 * @param {'ai'|'rules'} mode
 * @returns {{ ok: true, result: object, quality: object } | { ok: false, reason: 'malformed_output', quality: object }}
 */
export function analyse(screeningText, raw, mode, inventory, model = null) {
  const floorValidation = validateExtraction(extractWithRules(screeningText.text));
  const floor = tag(verifySignals(floorValidation.signals, screeningText).signals, 'rules');
  const quality = { dropped: 0, droppedReasons: {}, rejected: 0, rejectedReasons: {} };

  let signals = floor;
  if (mode === 'ai') {
    const validation = validateExtraction(raw);
    quality.dropped = validation.dropped.length;
    quality.droppedReasons = countBy(validation.dropped);
    if (validation.malformed) return { ok: false, reason: 'malformed_output', quality };
    const { signals: verified, rejected } = verifySignals(validation.signals, screeningText);
    quality.rejected = rejected.length;
    quality.rejectedReasons = countBy(rejected);
    signals = mergeFloor(tag(verified, 'ai'), floor);
  }
  let result = evaluate(signals, { mode, inventory });
  // The floor is evaluated as an AI-mode check here: its silence is not evidence (no fail-safe
  // NEEDS_INFO), only what it actually found can bound the outcome.
  if (mode === 'ai') result = boundByFloor(result, evaluate(floor, { mode: 'ai', inventory }));
  // sanitizeResult: the last step before a result can be stored or handed on. Free text was already
  // redacted once at the schema and the excerpt; this is the second scan, over every field in one place
  // (the review hook and the read paths scan again; see core/redact.js).
  return { ok: true, result: sanitizeResult({ ...result, mode, pipelineVersion: pipelineVersion(mode, model), purposes: signals.purposes, changeType: signals.changeType }), quality };
}

/**
 * Outcome floor: an AI-assisted outcome is never less severe than an outcome needing a human
 * decision that the rule-based floor reaches on its own. The findings stay those of the merged
 * (AI + floor) evaluation; the outcome, the explanation and the rule trace come from the floor (so
 * reasons and trace always agree), and R-FLOOR-BOUND records what the AI-assisted evaluation said.
 */
function boundByFloor(merged, floorOnly) {
  const floorSeverity = severityOf(floorOnly.outcome);
  if (floorSeverity < FLOOR_BOUND_FROM || floorSeverity <= severityOf(merged.outcome)) return merged;
  return {
    ...merged,
    outcome: floorOnly.outcome,
    reasons: [...floorOnly.reasons, { ruleId: 'R-FLOOR-BOUND', outcome: floorOnly.outcome, params: { aiOutcome: merged.outcome, aiRuleId: merged.reasons[0]?.ruleId ?? null } }],
    trace: [...floorOnly.trace, { ruleId: 'R-FLOOR-BOUND', result: 'fired' }],
  };
}

function countBy(items) {
  return items.reduce((m, x) => ({ ...m, [`${x.list}:${x.reason}`]: (m[`${x.list}:${x.reason}`] ?? 0) + 1 }), {});
}
