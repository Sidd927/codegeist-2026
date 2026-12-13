// Screening pipeline service. Delivery is at-least-once (Forge async events), so every step is
// idempotent and guarded:
//   lease (conditional UPDATE) → re-read issue as app → fingerprint → reuse identical screening
//   → extract (AI or rule-based) → verify evidence → rules → INSERT IGNORE screening
//   → finalize only while holding the lease → follow-up job if newer events arrived.
// No ticket text is logged or stored; only offsets, redacted excerpts and codes.
import { createHash, randomUUID } from 'node:crypto';
import { buildScreeningText, TEXT_VERSION } from '../../core/screening-text.js';
import { analyse, pipelineVersion } from '../../core/analyse.js';
import { AI_STATUS, CALL_FAILURE } from '../adapters/llm.js';
import { estimateInputTokens } from '../adapters/pricing.js';
import { AppError, ErrorCode } from '../lib/errors.js';

export const LEASE_MS = 150_000; // > consumer timeout (120 s), so a crashed worker's lease expires
export const MAX_ATTEMPTS = 4;
export const RETRY_BASE_SECONDS = 20;

// ---- text-extraction migration (see migrateTextExtraction) --------------------------------------
/** Background (migration) checks may use AI only up to this share of the daily budget, and spend at
 *  most this share of the spending cap from their own account. Real edits are never limited by it. */
export const BACKGROUND_AI_SHARE = 0.5;
/** Part of the spending cap that only real edits may use: background checks stop when the total spend
 *  (real edits and background together) would go above cap × (1 − this). */
export const REAL_EDIT_SPEND_RESERVE = 0.25;
/** Longest text a check can send (core/text.js limits + summary), for worst-case reservations. */
const MAX_SCREENED_CHARS = 32_000 + 255 + 16;
/** One background check at a time per installation (Forge concurrency keys are per installation). */
export const BACKGROUND_CONCURRENCY = Object.freeze({ key: 'a25-text-migration', limit: 1 });
const PROBE_BATCH = 20; // work items probed per run: a Jira read each, no AI
const DISPATCH_BATCH = 5; // owed background checks queued per run
const PROBE_MAX_ATTEMPTS = 5;
const MAX_AI_ATTEMPTS = 6; // background AI-assisted attempts per work item before `ai_failed`
const HOUR = 3_600_000;
const backoff = (attempts, baseMs, maxMs = 24 * HOUR) => Math.min(maxMs, baseMs * 2 ** Math.max(0, attempts));
const nextUtcDay = (now) => {
  const d = new Date(now);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1) + 5 * 60_000;
};
const NO_INVENTORY = { configured: false, approvedVendors: [], projectCategories: [] };

export const screeningIdOf = (issueId, fp, version) => createHash('sha256').update(`${issueId}|${fp}|${version}`).digest('hex');
const dayOf = (now) => new Date(now).toISOString().slice(0, 10);

/**
 * @param {object} deps { repos: {workItems, screenings, usage}, jira, llm, queue, log, clock, settings }
 */
export function createScreeningService({ repos, jira, llm, queue, log, clock = () => Date.now(), settings, pricing, onCompleted = null, restoreState = null }) {
  const { workItems, screenings, usage, spend, textMigration, aiBreaker } = repos;
  const versionFor = (mode) => pipelineVersion(mode, mode === 'ai' ? llm.model : null);
  /** AI-assisted checks are switched on and capped: a rule-based result is then a fallback, not the norm. */
  const aiExpected = () => Boolean(llm.available && settings.aiEnabled && settings.aiSpendCapMicros > 0 && pricing && spend);
  const backgroundBudget = () => Math.floor((settings.dailyAiBudget ?? 0) * BACKGROUND_AI_SHARE);
  const backgroundCapMicros = () => Math.floor((settings.aiSpendCapMicros ?? 0) * BACKGROUND_AI_SHARE);
  const backgroundTotalCapMicros = () => Math.floor((settings.aiSpendCapMicros ?? 0) * (1 - REAL_EDIT_SPEND_RESERVE));

  /** Called from the issue trigger: record + enqueue. Must stay fast and never block Jira. */
  async function onIssueEvent({ issueId, issueKey, projectKey, contentChange, eventAt }) {
    if (!settings.isProjectInScope(projectKey)) return { status: 'out_of_scope' };
    const now = clock();
    const seq = await workItems.recordEvent({ issueId, issueKey, projectKey, now, contentChange });
    await queue.push({ issueId, seq, reason: contentChange ? 'content' : 'possible-content', enqueuedAt: now, eventAt: eventAt ?? now });
    return { status: 'queued', seq };
  }

  async function onIssueDeleted({ issueId }) {
    await screenings.removeForIssue(issueId);
    await textMigration?.removeForIssue(issueId);
    await workItems.remove(issueId);
    return { status: 'deleted' };
  }

  async function requestManual({ issueId, issueKey, projectKey }) {
    if (!settings.isProjectInScope(projectKey)) throw new AppError(ErrorCode.NOT_AVAILABLE_YET, 'This project is not in Article25 scope.');
    const now = clock();
    const accepted = await workItems.requestManual({ issueId, issueKey, projectKey, now, minIntervalMs: settings.manualRescreenIntervalMs });
    if (!accepted) return { status: 'rate_limited' };
    await queue.push({ issueId, seq: null, reason: 'manual', enqueuedAt: now });
    return { status: 'queued' };
  }

  /**
   * AI extraction guarded by (1) the approved module + switch, (2) an atomic daily call budget and
   * (3) a HARD cumulative spend cap: the worst-case cost is reserved atomically before the call and
   * settled to the actual token cost afterwards. Any guard failing → labelled rule-based check.
   */
  async function extract(text, { background = false } = {}) {
    if (!aiExpected()) return { mode: 'rules', aiStatus: AI_STATUS.NOT_ENABLED };
    // A model Forge LLM does not offer (the model list was read and does not contain it) is never
    // called, and nothing is reserved for it. A model list that cannot be read does not stop AI.
    if ((await modelState()) === 'unknown') return { mode: 'rules', aiStatus: AI_STATUS.MODEL_INVALID };
    // Background checks make no AI call (and reserve nothing) while the breaker is open after a
    // background AI failure: an outage costs at most one failed call per back-off period.
    if (background && (await breakerOpen())) return { mode: 'rules', aiStatus: AI_STATUS.UNAVAILABLE };
    // Background checks reserve against LOWER thresholds of the same atomic counters, so they can never
    // take the share kept for real edits (the conditional UPDATE is the whole guarantee).
    const day = dayOf(clock());
    const withinDaily = await usage.reserveAiCall({ day, budget: background ? backgroundBudget() : settings.dailyAiBudget });
    if (!withinDaily) return { mode: 'rules', aiStatus: AI_STATUS.OVER_BUDGET };
    // One rate snapshot for the reservation AND its settlement (the model list can be re-read meanwhile).
    const rates = await pricing.ratesFor(llm.model);
    const costOf = (tokensIn, tokensOut) => Math.ceil((tokensIn ?? 0) * rates.inMicros + (tokensOut ?? 0) * rates.outMicros);
    const reserved = costOf(estimateInputTokens(text.length + 16), llm.maxTokens);
    // Background checks also have their OWN spend account ('background', capped at the share), so the
    // migration can never take more than its share of the cap, however much real edits have spent; and
    // on the shared total they stop short of the part reserved for real edits.
    if (background && !(await spend.reserve({ micros: reserved, capMicros: backgroundCapMicros(), scope: 'background' }))) return { mode: 'rules', aiStatus: AI_STATUS.SPEND_CAP };
    if (!(await spend.reserve({ micros: reserved, capMicros: background ? backgroundTotalCapMicros() : settings.aiSpendCapMicros }))) {
      if (background) await spend.adjust({ deltaMicros: -reserved, scope: 'background' });
      return { mode: 'rules', aiStatus: AI_STATUS.SPEND_CAP };
    }
    const r = await llm.extract(text);
    // Settle to the actual cost when usage is reported. A request that was REFUSED (by the SDK before
    // sending, or by the service with HTTP 4xx: invalid request, unknown model, rate limit) was not
    // processed: it costs nothing and gives its place in today's call budget back. Any other failure
    // (timeout, HTTP 5xx, network) may have been processed and billed: the worst-case reservation and
    // the daily place are kept, so the daily budget bounds what an outage can cost.
    const refused = r.status === AI_STATUS.UNAVAILABLE && (r.failure === CALL_FAILURE.NOT_SENT || r.failure === CALL_FAILURE.REJECTED);
    const actual = Number.isFinite(r.usage?.tokensIn) ? costOf(r.usage.tokensIn, r.usage.tokensOut ?? 0) : refused ? 0 : reserved;
    if (refused) await usage.releaseAiCall?.({ day }).catch(() => undefined);
    await spend.adjust({ deltaMicros: actual - reserved });
    if (background) await spend.adjust({ deltaMicros: actual - reserved, scope: 'background' });
    if (background) await (r.status === AI_STATUS.UNAVAILABLE ? tripBreaker() : resetBreaker());
    if (r.status !== AI_STATUS.OK) {
      if (r.status === AI_STATUS.UNAVAILABLE) log.warn({ evt: 'ai.call_failed', reason: r.failure ?? 'error', status: r.httpStatus ?? undefined, ms: r.ms, mode: background ? 'background' : 'edit' });
      return { mode: 'rules', aiStatus: r.status, usage: r.usage, modelMs: r.ms, costMicros: actual, finish: r.finish };
    }
    return { mode: 'ai', aiStatus: AI_STATUS.OK, raw: r.raw, usage: r.usage, modelMs: r.ms, costMicros: actual, finish: r.finish };
  }

  /**
   * Process one queued job. Returns a result object; throws only for retryable errors
   * (the consumer converts them into an InvocationError retry).
   */
  async function processJob(job, { retryCount = 0 } = {}) {
    const t0 = clock();
    const timing = { dbMs: 0, jiraMs: 0 };
    const timed = async (bucket, fn) => {
      const s = clock();
      try {
        return await fn();
      } finally {
        timing[bucket] += clock() - s;
      }
    };
    const token = randomUUID();
    const issueId = String(job.issueId);
    const row = await timed('dbMs', () => workItems.claim({ issueId, token, now: t0, leaseMs: LEASE_MS }));
    if (!row) return { status: 'busy' }; // another worker holds the lease; it will pick up newer events
    const seqAtClaim = row.request_seq;

    try {
      let issue;
      try {
        issue = await timed('jiraMs', () => jira.getIssueForScreening(issueId));
      } catch (e) {
        if (e?.code === ErrorCode.NOT_FOUND) {
          await onIssueDeleted({ issueId });
          return { status: 'deleted' };
        }
        throw e;
      }

      const st = buildScreeningText(issue);
      const unchanged = st.fingerprint === row.screened_fp && Boolean(row.screening_id);
      // The fingerprint covers the text only: what the extraction could NOT read (images, macros, ...)
      // and whether it was shortened always come from the CURRENT document, never from a stored result.
      const currentCoverage = (result) => ({ ...(result ?? {}), truncated: st.truncated, unsupported: st.unsupported });
      const keepCurrent = () => workItems.finalize({ issueId, token, screeningId: row.screening_id, fp: row.screened_fp, outcome: row.outcome, seqAtClaim, now: clock() });
      const migrationJob = MIGRATION_KINDS.has(job.migration);
      const mrow = migrationJob ? await migrationRow(issueId) : null;
      // The text is what the migration probed (or nothing says otherwise): this is migration work. If it
      // has demonstrably changed since, it is a real edit and is handled like one.
      const migrationWork = migrationJob && !(mrow?.fp && mrow.fp !== st.fingerprint && !unchanged);
      // 0) Migration work never runs while a restore of the decision record is in progress (or while
      //    that cannot be determined): the item keeps its current result (the gate keeps judging the
      //    CURRENT text against it, so a moved fingerprint stays blocked) and the work stays owed.
      if (migrationWork && row.screening_id && restoreState && (await restoreState().catch(() => true))) {
        const ok = await keepCurrent();
        await followUpIfNeeded(issueId, seqAtClaim);
        return { status: ok ? 'paused' : 'lease_lost' };
      }
      // 0b) A re-judgement of unchanged text uses the STORED screening, whatever its mode (no AI, no new
      //     screening): it only runs the approval judgement that did not complete before.
      if (job.migration === 'rejudge' && unchanged) {
        const stored = await timed('dbMs', () => screenings.get(row.screening_id));
        if (stored) {
          const ok = await keepCurrent();
          const hooked = ok ? await notifyCompleted(issueId, { screeningId: row.screening_id, fp: row.screened_fp, outcome: stored.outcome, result: currentCoverage(stored.result), pipelineVersion: stored.pipelineVersion ?? stored.pipeline_version }) : false;
          // aiStatus null: this screening's AI outcome was already counted when it was made.
          if (ok) await settleMigration(issueId, { mode: stored.mode, aiStatus: null, fp: st.fingerprint, hooked });
          await followUpIfNeeded(issueId, seqAtClaim);
          return { status: ok ? 'rejudged' : 'lease_lost' };
        }
      }
      // 1) Identical content already screened with the same pipeline version? Reuse it (no AI call).
      for (const mode of ['ai', 'rules']) {
        const existingId = screeningIdOf(issueId, st.fingerprint, versionFor(mode));
        const existing = await timed('dbMs', () => screenings.get(existingId));
        if (existing && (mode === 'ai' || !settings.aiEnabled || !llm.available)) {
          const ok = await workItems.finalize({ issueId, token, screeningId: existingId, fp: st.fingerprint, outcome: existing.outcome, seqAtClaim, now: clock() });
          const hooked = ok ? await notifyCompleted(issueId, { screeningId: existingId, fp: st.fingerprint, outcome: existing.outcome, result: currentCoverage(existing.result), pipelineVersion: existing.pipelineVersion ?? existing.pipeline_version }) : false;
          if (ok) await settleMigration(issueId, { mode, aiStatus: mode === 'ai' ? AI_STATUS.OK : existing.aiStatus ?? existing.ai_status ?? null, fp: st.fingerprint, hooked });
          await followUpIfNeeded(issueId, seqAtClaim);
          log.info({ evt: 'screening.reused', issueId, outcome: existing.outcome, mode, ms: clock() - t0, queueMs: job.enqueuedAt ? t0 - job.enqueuedAt : undefined, dbMs: timing.dbMs, jiraMs: timing.jiraMs });
          return { status: ok ? 'reused' : 'lease_lost', screeningId: existingId, outcome: existing.outcome };
        }
      }

      // 2) Extract → verify → rules. A migration job is a BACKGROUND check (AI within its share only)
      // unless the text has demonstrably changed since the probe, in which case it is an ordinary
      // content change and gets the full budget like any real edit. Unknown → background (fail safe:
      // the smaller share, never the real-edit budget).
      const background = migrationWork;
      const ex = await extract(st.text, { background });
      let analysis = analyse(st, ex.raw ?? null, ex.mode, NO_INVENTORY, ex.mode === 'ai' ? llm.model : null);
      let aiStatus = ex.aiStatus;
      if (!analysis.ok) {
        // AI output failed validation: fall back to the deterministic floor, labelled, never "clean" by default.
        aiStatus = AI_STATUS.MALFORMED;
        analysis = analyse(st, null, 'rules', NO_INVENTORY);
      }
      // A background check of UNCHANGED text that did not end AI-assisted while AI is on (no budget, AI
      // unavailable, invalid AI output) is deferred, never stored as a finished rule-based result: the
      // work item keeps its current screening (and any approval), and the AI-assisted check is retried
      // later. Only when the AI has returned invalid output MAX_AI_ATTEMPTS times does the migration give
      // up on AI: the labelled rule-based result is then stored and any approval is judged against it
      // (`ai_failed`), so a 1.0.0 approval is never left without its one updated check.
      const giveUpOnAi = aiFailuresAfter(mrow, aiStatus) >= MAX_AI_ATTEMPTS;
      if (background && !giveUpOnAi && analysis.result.mode !== 'ai' && aiExpected() && unchanged) {
        const ok = await keepCurrent();
        await deferMigration(issueId, aiStatus, st.fingerprint);
        await followUpIfNeeded(issueId, seqAtClaim);
        log.info({ evt: 'migration.deferred', issueId, aiStatus, reason: job.migration });
        return { status: ok ? 'deferred' : 'lease_lost', aiStatus };
      }
      const mode = analysis.result.mode;
      const version = versionFor(mode);
      const screeningId = screeningIdOf(issueId, st.fingerprint, version);
      const now = clock();
      await timed('dbMs', () => screenings.insert({
        screeningId, issueId, fp: st.fingerprint, pipelineVersion: version, mode, model: mode === 'ai' ? llm.model : null,
        outcome: analysis.result.outcome, result: { ...analysis.result, truncated: st.truncated, unsupported: st.unsupported }, quality: analysis.quality, aiStatus,
        tokensIn: ex.usage?.tokensIn ?? null, tokensOut: ex.usage?.tokensOut ?? null, modelMs: ex.modelMs ?? null,
        totalMs: now - t0, queueMs: job.enqueuedAt ? t0 - job.enqueuedAt : null, createdAt: now,
      }));
      await timed('dbMs', () => usage.record({ day: dayOf(now), fallback: mode !== 'ai', tokensIn: ex.usage?.tokensIn ?? 0, tokensOut: ex.usage?.tokensOut ?? 0 }));
      const ok = await timed('dbMs', () => workItems.finalize({ issueId, token, screeningId, fp: st.fingerprint, outcome: analysis.result.outcome, seqAtClaim, now }));
      // The review hook sees exactly the stored result, including whether the text was cut. The
      // migration row is settled only after the hook has judged any approval against this screening.
      const hooked = ok ? await notifyCompleted(issueId, { screeningId, fp: st.fingerprint, outcome: analysis.result.outcome, result: { ...analysis.result, truncated: st.truncated, unsupported: st.unsupported }, pipelineVersion: version }) : false;
      if (ok) await settleMigration(issueId, { mode, aiStatus, fp: st.fingerprint, hooked });
      await followUpIfNeeded(issueId, seqAtClaim);
      log.info({
        evt: 'screening.done', issueId, outcome: analysis.result.outcome, mode, aiStatus, ms: clock() - t0, queueMs: job.enqueuedAt ? t0 - job.enqueuedAt : undefined,
        dbMs: timing.dbMs, jiraMs: timing.jiraMs, modelMs: ex.modelMs, count: analysis.result.findings.length,
        rejected: analysis.quality.rejected, dropped: analysis.quality.dropped, sensitive: analysis.result.findings.some((f) => f.kind === 'sensitive_data') ? 1 : 0,
        tokensIn: ex.usage?.tokensIn ?? undefined, tokensOut: ex.usage?.tokensOut ?? undefined, costMicros: ex.costMicros, finish: ex.finish,
      });
      return { status: ok ? 'screened' : 'lease_lost', screeningId, outcome: analysis.result.outcome, mode, aiStatus };
    } catch (e) {
      const code = e?.code ?? 'INTERNAL';
      const terminal = retryCount + 1 >= MAX_ATTEMPTS || code === ErrorCode.NOT_AUTHORISED;
      await workItems.fail({ issueId, token, code: String(code).slice(0, 40), terminal, now: clock() });
      log.warn({ evt: 'screening.failed', issueId, code: String(code), count: retryCount + 1, status: terminal ? 1 : 0 });
      if (terminal) return { status: 'failed', code };
      throw Object.assign(new Error('retryable screening failure'), { retryable: true, retryAfter: RETRY_BASE_SECONDS * 2 ** retryCount });
    }
  }

  /**
   * Evidence-locked approval hook (M3). A failure leaves the derived status at PENDING_RECHECK (safe).
   * Returns whether the hook completed its judgement (false: it failed, or deferred during a restore).
   */
  async function notifyCompleted(issueId, screening) {
    if (!onCompleted) return true;
    try {
      const r = await onCompleted({ issueId, screening });
      return r?.status !== 'deferred_restore';
    } catch (e) {
      log.warn({ evt: 'review.hook.failed', issueId, code: e?.code ?? 'INTERNAL' });
      return false;
    }
  }

  async function followUpIfNeeded(issueId, seqAtClaim) {
    const latest = await workItems.get(issueId);
    if (latest && latest.request_seq > seqAtClaim) await queue.push({ issueId, seq: latest.request_seq, reason: 'follow-up', enqueuedAt: clock() });
  }

  /** Scheduled: re-enqueue stuck rows; give up (visibly) after repeated attempts. */
  async function reconcile({ staleMs = 5 * 60_000, limit = 25 } = {}) {
    const now = clock();
    const stuck = await workItems.listStuck({ olderThan: now - staleMs, now, limit });
    let requeued = 0;
    let failed = 0;
    for (const r of stuck) {
      if (r.attempts >= MAX_ATTEMPTS * 2) {
        if (await workItems.markFailedIfStuck({ issueId: r.issue_id, code: 'STUCK', now })) failed++;
        continue;
      }
      // A stuck row with owed migration work is re-sent AS a migration job (background share and
      // concurrency key); processJob still treats it as a real edit if the text changed. If the
      // migration state cannot be read right now, the row is left for the next run (never guessed).
      let owed;
      try {
        owed = migrationKindOf(textMigration ? (await textMigration.get({ issueId: String(r.issue_id), textVersion: TEXT_VERSION }))?.state : null);
      } catch (e) {
        log.warn({ evt: 'reconcile.migration_read_failed', issueId: String(r.issue_id), code: e?.code ?? 'INTERNAL' });
        continue;
      }
      await workItems.touch({ issueId: r.issue_id, now });
      await queue.push(owed ? { issueId: r.issue_id, seq: null, reason: 'reconcile', migration: owed, enqueuedAt: now } : { issueId: r.issue_id, seq: null, reason: 'reconcile', enqueuedAt: now }, owed ? { concurrency: BACKGROUND_CONCURRENCY } : undefined);
      requeued++;
    }
    return { requeued, failed };
  }

  // ---- text-extraction migration ---------------------------------------------------------------
  //
  // After TEXT_VERSION changes, work items screened by the older extraction are migrated by the
  // scheduled reconciler, in two steps (state per work item in text_migration, schema v016):
  //  1. PROBE (no AI, no screening): read the work item as the app and fingerprint it with the current
  //     extraction. Same fingerprint → `confirmed`: the older extraction missed nothing here, so the
  //     approval binding stays valid and the gate keeps allowing it. Moved → `recheck`: content the
  //     older extraction did not read; the gate already blocks (current-text fingerprint), and the
  //     next re-check never carries the old approval over (services/review.js).
  //  2. DISPATCH background re-checks for owed work, a few per run, one at a time per installation
  //     (Forge concurrency key), with AI limited to BACKGROUND_AI_SHARE of the daily budget and of
  //     the spending cap. Real edits use the ordinary queue path and the full budget, so they always
  //     come first and can never be starved of AI by the migration.
  // A background check that cannot use AI while AI is on is never recorded as a finished upgraded
  // screening: unchanged text keeps its current result and is retried later (`deferMigration`);
  // changed text is screened rule-based now (protected transitions need a result) and stays
  // `ai_pending`, so an AI-assisted check follows when the share allows. Every step is idempotent:
  // rows are upserted, dispatch marks the work item QUEUED only if still SCREENED, duplicate jobs
  // reuse identical screenings, and lost queue messages are recovered by `reconcile`.
  const MIGRATION_KINDS = new Set(['recheck', 'refresh', 'ai', 'rejudge']);
  /** The background job kind owed in a migration state (null: nothing owed). */
  const migrationKindOf = (state) => ({ recheck: 'recheck', confirmed: 'refresh', ai_pending: 'ai', rejudge: 'rejudge' })[state] ?? null;

  /** The configured model as Forge LLM lists it: 'active' | 'deprecated' | 'unknown' | 'unverified'. */
  async function modelState() {
    if (!pricing?.modelState) return 'unverified';
    try {
      return await pricing.modelState(llm.model);
    } catch {
      return 'unverified';
    }
  }

  /**
   * AI health for Settings (codes and numbers only), or null while AI is off. Each reason a check would
   * be rule-based right now: the model is not offered or could not be confirmed, today's budget is
   * used up, the spending limit has no room for a typical check (2,000 characters, full output), the
   * background breaker is open.
   */
  async function aiHealth() {
    if (!aiExpected()) return null;
    const read = (p) => p.then((v) => v, () => undefined);
    const [model, breaker, u, total, typical] = await Promise.all([
      modelState(), aiBreaker ? read(aiBreaker.get(BREAKER)) : null, read(usage.get(dayOf(clock()))), read(spend.get('total')),
      read(pricing.costMicros(llm.model, estimateInputTokens(2_000 + 16), llm.maxTokens)),
    ]);
    const calls = Number(u?.llm_calls ?? 0);
    return {
      // Some fact could not be read: Settings says so instead of showing nothing.
      unreadable: [breaker, u, total, typical].some((x) => x === undefined),
      model, // as listed by Forge LLM
      callsToday: u === undefined ? null : calls,
      dailyBudget: settings.dailyAiBudget,
      budgetUsedUp: u === undefined ? null : calls >= settings.dailyAiBudget,
      spendCapReached: total === undefined || typical === undefined ? null : Number(total?.micros ?? 0) + typical > settings.aiSpendCapMicros,
      backgroundPaused: breaker === undefined ? null : Number(breaker?.untilAt ?? 0) > clock(),
    };
  }

  // ---- background AI circuit breaker (schema v017) ----
  const BREAKER = 'background';
  async function breakerOpen() {
    if (!aiBreaker) return false;
    try {
      return (await aiBreaker.get(BREAKER)).untilAt > clock();
    } catch (e) {
      // Unreadable: treat as open (no background AI call; nothing is lost, it is retried). Logged, so an
      // administrator can tell this apart from a real AI outage.
      log.warn({ evt: 'migration.ai_breaker.unreadable', code: e?.code ?? 'INTERNAL' });
      return true;
    }
  }
  async function tripBreaker() {
    if (!aiBreaker) return;
    try {
      const b = await aiBreaker.get(BREAKER);
      const failures = b.failures + 1;
      await aiBreaker.set({ scope: BREAKER, failures, untilAt: clock() + backoff(failures - 1, 15 * 60_000, 6 * HOUR), now: clock() });
      log.warn({ evt: 'migration.ai_breaker.open', count: failures });
    } catch (e) {
      log.warn({ evt: 'migration.ai_breaker.failed', code: e?.code ?? 'INTERNAL' });
    }
  }
  async function resetBreaker() {
    if (!aiBreaker) return;
    try {
      if ((await aiBreaker.get(BREAKER)).failures) await aiBreaker.set({ scope: BREAKER, failures: 0, untilAt: 0, now: clock() });
    } catch {
      /* a stale breaker only delays background work */
    }
  }

  /**
   * Why background checks cannot use AI right now, or null if they can: 'ai_unavailable' (breaker
   * open after an outage) or 'ai_share_used' (the background share of today's budget, its own spend
   * account, or the total cap short of the real-edit reserve, has no room for one WORST-CASE call:
   * longest text, full output, so nothing is dispatched that the reservation would then refuse).
   */
  async function backgroundAiBlocker() {
    if (!aiExpected()) return 'ai_off';
    try {
      if ((await modelState()) === 'unknown') return 'ai_model_invalid';
      if (await breakerOpen()) return 'ai_unavailable';
      const [u, bg, total, worst] = await Promise.all([usage.get(dayOf(clock())), spend.get('background'), spend.get('total'), pricing.costMicros(llm.model, estimateInputTokens(MAX_SCREENED_CHARS), llm.maxTokens)]);
      const room = Number(u?.llm_calls ?? 0) < backgroundBudget() && Number(bg?.micros ?? 0) + worst <= backgroundCapMicros() && Number(total?.micros ?? 0) + worst <= backgroundTotalCapMicros();
      return room ? null : 'ai_share_used';
    } catch {
      return 'ai_share_used';
    }
  }
  const backgroundAiAllowance = async () => (await backgroundAiBlocker()) === null;

  /** When the next AI-assisted attempt makes sense, from why this one could not use AI. */
  const retryAt = (aiStatus, attempts, now) =>
    aiStatus === AI_STATUS.OVER_BUDGET ? nextUtcDay(now) : aiStatus === AI_STATUS.SPEND_CAP ? now + 24 * HOUR : now + backoff(attempts, 15 * 60_000);

  async function migrationRow(issueId) {
    if (!textMigration) return null;
    try {
      return await textMigration.get({ issueId: String(issueId), textVersion: TEXT_VERSION });
    } catch {
      return null;
    }
  }

  /**
   * A completed screening settles an existing migration row (never creates one), AFTER the review hook
   * has judged any approval against it. If that judgement did not complete (hook failure, or deferred
   * during a restore), the row becomes `rejudge`: dispatched again later, it reuses the screening (no
   * AI) and runs the judgement once more. Never fails a job.
   */
  /** Invalid AI output counts towards giving up; no budget, spend limit or outage ever does. */
  const aiFailuresAfter = (row, aiStatus) => (row?.ai_failures ?? 0) + (aiStatus === AI_STATUS.MALFORMED ? 1 : 0);

  async function settleMigration(issueId, { mode, aiStatus, fp, hooked = true }) {
    const row = await migrationRow(issueId);
    if (!row) return;
    const now = clock();
    const owedAi = mode !== 'ai' && aiExpected();
    const aiFailures = owedAi ? aiFailuresAfter(row, aiStatus) : 0;
    const attempts = owedAi || !hooked ? row.attempts + 1 : 0;
    const state = !hooked ? 'rejudge' : owedAi ? (aiFailures >= MAX_AI_ATTEMPTS ? 'ai_failed' : 'ai_pending') : 'done';
    const nextAt = !hooked ? now + backoff(attempts, 5 * 60_000) : state === 'ai_pending' ? retryAt(aiStatus, attempts, now) : 0;
    try {
      await textMigration.update({ issueId: String(issueId), textVersion: TEXT_VERSION, state, fp, attempts, aiFailures, nextAt, now });
    } catch (e) {
      log.warn({ evt: 'migration.settle.failed', issueId: String(issueId), code: e?.code ?? 'INTERNAL' });
    }
  }

  /**
   * Keep the current result and retry the AI-assisted check later (back-off; no budget, spend limit
   * or outage ever gives up). A `recheck` whose text turned out unchanged (its probe had failed) is in
   * fact `confirmed`, with the same evidence as a probe.
   */
  async function deferMigration(issueId, aiStatus, fp) {
    const row = await migrationRow(issueId);
    if (!row) return;
    const now = clock();
    const attempts = row.attempts + 1;
    await textMigration.update({ issueId: String(issueId), textVersion: TEXT_VERSION, state: row.state === 'recheck' ? 'confirmed' : row.state, fp: fp ?? row.fp, confirmedFp: fp ?? null, attempts, aiFailures: aiFailuresAfter(row, aiStatus), nextAt: retryAt(aiStatus, attempts, now), now });
  }

  /**
   * Scheduled step of the migration (see above). `restoreState` (optional) pauses it while a restore of
   * the decision record is being verified or applied. Returns counts for logging.
   */
  async function migrateTextExtraction({ probeLimit = PROBE_BATCH, dispatchLimit = DISPATCH_BATCH } = {}) {
    const out = { probed: 0, confirmed: 0, recheck: 0, retry: 0, dispatched: 0, paused: false };
    if (!textMigration) return out;
    if (restoreState && (await restoreState())) return { ...out, paused: true };
    const now = clock();
    const textVersion = TEXT_VERSION;
    const candidates = await textMigration.probeCandidates({ currentPrefix: `${TEXT_VERSION}.`, textVersion, projects: settings.scopeProjects ?? [], now, limit: probeLimit });
    for (const c of candidates) {
      out.probed++;
      let fp;
      try {
        fp = buildScreeningText(await jira.getIssueForScreening(c.issue_id)).fingerprint;
      } catch (e) {
        if (e?.code === ErrorCode.NOT_FOUND) {
          await onIssueDeleted({ issueId: c.issue_id }); // the same handling as a re-check that finds it gone
          continue;
        }
        const attempts = c.attempts + 1;
        // Bounded: after repeated failures it becomes an ordinary re-check, which retries and, if it
        // keeps failing, ends visibly in SCREENING_FAILED (never "clean", never silently skipped).
        if (attempts >= PROBE_MAX_ATTEMPTS) {
          await textMigration.put({ issueId: c.issue_id, textVersion, state: 'recheck', fp: null, attempts, nextAt: now, now });
          out.recheck++;
        } else {
          await textMigration.put({ issueId: c.issue_id, textVersion, state: 'probe_retry', fp: null, attempts, nextAt: now + backoff(attempts, 5 * 60_000), now });
          out.retry++;
        }
        continue;
      }
      const same = fp === c.screened_fp;
      // `confirmedFp` is evidence (kept once written): the current extraction reads the stored text
      // to exactly the fingerprint its result, and any approval of it, is bound to.
      await textMigration.put({ issueId: c.issue_id, textVersion, state: same ? 'confirmed' : 'recheck', fp, confirmedFp: same ? fp : null, attempts: 0, nextAt: now, now });
      out[same ? 'confirmed' : 'recheck']++;
    }

    // Dispatch, in two separate queues so work that can run is never starved by work that cannot:
    //  1. re-checks of moved fingerprints and pending re-judgements: always (they keep protected
    //     transitions blocked, or need no AI);
    //  2. AI-assisted refreshes and owed AI checks: only while the background share allows (with AI
    //     off, refreshes run rule-based, which is then the configured thoroughness).
    const urgent = await textMigration.due({ textVersion, states: ['recheck', 'rejudge'], now, limit: dispatchLimit });
    const room = dispatchLimit - urgent.length;
    const allowance = room > 0 ? await backgroundAiAllowance() : false;
    const later = room > 0 && (allowance || !aiExpected()) ? await textMigration.due({ textVersion, states: allowance ? ['confirmed', 'ai_pending'] : ['confirmed'], now, limit: room }) : [];
    for (const r of [...urgent, ...later]) {
      if (!(await workItems.queueIfScreened({ issueId: r.issue_id, now }))) continue;
      await queue.push({ issueId: r.issue_id, seq: null, reason: 'text-migration', migration: migrationKindOf(r.state), enqueuedAt: now }, { concurrency: BACKGROUND_CONCURRENCY });
      out.dispatched++;
    }
    return out;
  }

  /** Migration progress for Settings: rows per state and, if AI-assisted checks are waiting, why. */
  async function textMigrationStatus() {
    if (!textMigration?.counts) return null;
    const counts = await textMigration.counts({ textVersion: TEXT_VERSION });
    const waitingForAi = (counts.confirmed ?? 0) + (counts.ai_pending ?? 0) > 0 ? await backgroundAiBlocker() : null;
    // Paused while a restore of the decision record runs (or when that cannot be determined): the same
    // condition that stops migrateTextExtraction and migration jobs.
    const owed = ['probe_retry', 'confirmed', 'recheck', 'rejudge', 'ai_pending'].some((k) => (counts[k] ?? 0) > 0);
    const paused = owed && restoreState ? await restoreState().then(Boolean, () => true) : false;
    return { textVersion: TEXT_VERSION, counts, waitingForAi: waitingForAi === 'ai_off' ? null : waitingForAi, paused };
  }

  return { onIssueEvent, onIssueDeleted, requestManual, processJob, reconcile, migrateTextExtraction, textMigrationStatus, aiHealth, aiAvailable: llm.available };
}
