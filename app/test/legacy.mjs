// Test helpers that write state the way an EARLIER build stored it (same row shapes, decision ids and
// Ed25519 records), for compatibility tests. Synthetic data only.
import assert from 'node:assert/strict';
import { buildScreeningText, fingerprint } from '../src/core/screening-text.js';
import { analyse } from '../src/core/analyse.js';
import { decisionIdOf, signalSetOf } from '../src/core/review.js';
import { screeningIdOf } from '../src/backend/services/screening.js';
import { REV1, APPROVE, nextRid } from './world.mjs';

export const LEGACY_PV = 't1.r1.0.0.f2.noai';
const NOINV = { configured: false, approvedVendors: [], projectCategories: [] };

/** Write a SCREENED work item with a stored screening (as `pipelineVersion` produced it). */
export async function storedScreening(w, issueId, { fp, text, pipelineVersion, result }) {
  const { repos } = w.fake;
  const i = w.issues[issueId];
  const sid = screeningIdOf(String(issueId), fp, pipelineVersion);
  const now = w.clock();
  await repos.screenings.insert({ screeningId: sid, issueId: String(issueId), fp, pipelineVersion, mode: 'rules', model: null, outcome: result.outcome, result, quality: { rejected: 0, dropped: 0 }, aiStatus: 'not_enabled', createdAt: now });
  await repos.workItems.recordEvent({ issueId: String(issueId), issueKey: i.key, projectKey: i.projectKey, now, contentChange: true });
  const row = await repos.workItems.claim({ issueId: String(issueId), token: 'legacy', now, leaseMs: 1000 });
  assert.ok(await repos.workItems.finalize({ issueId: String(issueId), token: 'legacy', screeningId: sid, fp, outcome: result.outcome, seqAtClaim: row.request_seq, now }));
  return { sid, fp, text, result };
}

/** A human APPROVED decision on the stored screening, written and signed exactly as decide() would. */
export async function directApproval(w, issueId, { sid, fp, pipelineVersion, result }) {
  const { repos } = w.fake;
  const latest = await repos.decisions.latest(String(issueId));
  const d = { issueId: String(issueId), seq: (latest?.seq ?? 0) + 1, requestId: nextRid(), kind: 'human', decision: 'APPROVED', rationale: APPROVE.rationale, conditions: [], questions: [], decidedBy: REV1, decidedAt: w.clock(), screeningId: sid, fp, pipelineVersion, outcome: result.outcome, signalSet: signalSetOf({ ...result, outcome: result.outcome }), detail: null };
  assert.ok(await repos.decisions.insert({ ...d, decisionId: decisionIdOf(d) }));
  assert.equal((await w.ledgerFor().anchor(await repos.decisions.latest(String(issueId)))).anchored, true);
}

/**
 * The state 1.0.0 left behind: a t1 screening of `seenByT1` (what 1.0.0 extracted, with the plain t1
 * fingerprint it used even for truncated text), a SCREENED work item and optionally an approval.
 * `resultOverride` lets a test reproduce a result the r1.0.0 rules produced.
 */
export async function legacyState(w, issueId, seenByT1, { approve = true, resultOverride = null } = {}) {
  const i = w.issues[issueId];
  const st = buildScreeningText({ summary: i.summary, description: seenByT1 });
  const fp = fingerprint(st.text);
  const result = { ...analyse(st, null, 'rules', NOINV).result, pipelineVersion: LEGACY_PV, rulesVersion: 'r1.0.0', truncated: st.truncated, ...(resultOverride ?? {}) };
  delete result.unsupported; // 1.0.0 did not record it
  const s = await storedScreening(w, issueId, { fp, text: st.text, pipelineVersion: LEGACY_PV, result });
  if (approve) await directApproval(w, issueId, { sid: s.sid, fp, pipelineVersion: LEGACY_PV, result });
  return s;
}
