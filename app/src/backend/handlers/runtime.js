// Handler logic for the Forge trigger, queue consumers and scheduled reconciler. Every Forge
// dependency (queues, retry requests, services, migrations) is injected: events.js wires the real
// ones, the tests wire fakes with the same delivery semantics. Nothing here logs work-item content.
//
// Forge async-event semantics this relies on (developer.atlassian.com/platform/forge/runtime-reference/
// async-events-api, checked for Stage D): delivery is at-least-once; an event that returns an
// InvocationError, throws or times out is retried with back-off within a 24-hour retention window
// (`retryContext.retentionWindow.remainingTimeMs`), after which an app-level failure is dropped;
// `retryAfter` and `delayInSeconds` are at most 900 s; one push carries at most 50 events and 200 KB.
// Scheduled triggers are not retried and may, rarely, run twice.
import { isSchemaMissing, isSqlExecutionError, ErrorCode } from '../lib/errors.js';
import { errorFacts } from '../lib/logger.js';

/** A Jira event that could not be recorded is handed to the screening queue and retried until it is. */
export const DEFERRED_EVENT = Object.freeze({
  delaySeconds: 30, // first attempt: time for a queued schema migration to run
  retryBaseSeconds: 30, // then 30 s, 60 s, 120 s … capped at Forge's 900 s
  renewBelowMs: 2 * 3_600_000, // retention window nearly used up: push a fresh copy instead
  windowMs: 24 * 3_600_000, // Forge's retention window (used when retryContext does not report it)
  maxGenerations: 6, // fresh copies (each a new 24-hour window): about a week in all
});
/**
 * Post-restore re-checks: work-item ids per maintenance event, events per push (Forge: ≤ 50 events and
 * ≤ 200 KB per push). One batch runs at a time per installation (a fixed concurrency key), and each item
 * pushes one screening job, so re-checks stay well inside Forge's per-installation event rate.
 */
export const RESCREEN = Object.freeze({ batch: 100, eventsPerPush: 25, budgetMs: 240_000, maxAttempts: 5, concurrency: Object.freeze({ key: 'a25-rescreen', limit: 1 }) });
/** A migration job retries itself only a few times: the reconciler (every 5 minutes while the database
 *  fails), resolvers and waiting events request new ones, so retries never pile up. */
export const MIGRATE_MAX_RETRIES = 3;
const ISSUE_ID = /^\d{1,18}$/;
const backoffSeconds = (base, n) => Math.min(900, base * 2 ** Math.max(0, n));

/** Site (cloud) id for signing, from whichever invocation context carries it. */
export function siteIdOf(context, event) {
  if (context?.cloudId) return String(context.cloudId);
  if (event?.context?.cloudId) return String(event.context.cloudId);
  const m = /site\/([0-9a-f-]{36})/i.exec(String(context?.installContext ?? event?.context?.installContext ?? ''));
  return m ? m[1] : null;
}

/** Classify an update's changelog. Item key names are not documented, so be defensive. */
export function classifyChange(event) {
  if (event?.eventType === 'avi:jira:created:issue') return 'content';
  const items = event?.changelog?.items;
  if (!Array.isArray(items) || items.length === 0) return 'unknown';
  const name = (it) => String(it?.fieldId ?? it?.field ?? '').toLowerCase();
  if (items.some((it) => ['summary', 'description'].includes(name(it)))) return 'content';
  return items.every((it) => name(it)) ? 'irrelevant' : 'unknown';
}

/** Maintenance events for post-restore re-checks, RESCREEN.batch ids each. `round`: reconciler round. */
export function rescreenEvents(issueIds, { attempt = 0, round = 0, delayInSeconds = 0 } = {}) {
  const ids = [...new Set(issueIds.map(String).filter((id) => ISSUE_ID.test(id)))];
  const events = [];
  for (let i = 0; i < ids.length; i += RESCREEN.batch) events.push({ body: { type: 'rescreen', issueIds: ids.slice(i, i + RESCREEN.batch), attempt, round }, concurrency: RESCREEN.concurrency, ...(delayInSeconds ? { delayInSeconds } : {}) });
  return events;
}
const pushEvents = async (queue, events) => {
  for (let i = 0; i < events.length; i += RESCREEN.eventsPerPush) await queue.push(events.slice(i, i + RESCREEN.eventsPerPush));
};
/** Push post-restore re-checks as maintenance events of RESCREEN.batch ids, a few pushes in all. */
export async function pushRescreens(queue, issueIds, opts = {}) {
  const events = rescreenEvents(issueIds, opts);
  await pushEvents(queue, events);
  return events.reduce((n, e) => n + e.body.issueIds.length, 0);
}

/**
 * @param {object} d
 * @param {(env, siteId) => object} d.screeningFor   screening service
 * @param {(siteId) => object} d.ledgerFor           ledger service
 * @param {(env, siteId, ledger) => object} d.reviewFor review service
 * @param {object} d.repos                           repositories (purges)
 * @param {{ push: Function }} d.screeningQueue      Forge Queue (push({ body, delayInSeconds?, concurrency? } | array))
 * @param {{ push: Function }} d.maintenanceQueue
 * @param {() => Promise} d.applyMigrations
 * @param {() => object} d.jiraFor                   Jira adapter (as the app)
 * @param {(seconds: number) => object} d.retry      builds the InvocationError that asks Forge to retry
 */
export function createHandlers({ screeningFor, ledgerFor, reviewFor, repos, screeningQueue, maintenanceQueue, applyMigrations, jiraFor, log, retry, clock = () => Date.now() }) {
  const requestMigration = () => maintenanceQueue.push({ body: { type: 'migrate' } });
  const codeOf = (e) => String(e?.code ?? 'INTERNAL').slice(0, 40);

  /** Hand an event that could not be recorded to the screening queue (retried there until recorded). */
  async function deferEvent(body, cause) {
    if (isSchemaMissing(cause)) await requestMigration().catch(() => undefined);
    try {
      await screeningQueue.push({ body: { ...body, generation: 0, deferredAt: clock() }, delayInSeconds: DEFERRED_EVENT.delaySeconds });
      log.warn({ evt: 'trigger.deferred', issueId: body.issueId, code: codeOf(cause) });
    } catch (e) {
      // Nothing more can be done in this invocation. If the work item row was already recorded, the
      // reconciler re-queues it (stuck QUEUED rows); otherwise the next edit of the work item screens it.
      log.error({ evt: 'trigger.lost', issueId: body.issueId, code: codeOf(cause), ...errorFacts(e) });
    }
  }

  /** Jira trigger: record + enqueue. Never throws (Jira must not wait), never drops a content event. */
  async function onIssueEvent(event, context) {
    const issueId = String(event?.issue?.id ?? '');
    if (!ISSUE_ID.test(issueId)) return;
    const deleted = event?.eventType === 'avi:jira:deleted:issue';
    const kind = deleted ? 'deleted' : classifyChange(event);
    const issueKey = String(event?.issue?.key ?? '');
    const projectKey = event?.issue?.fields?.project?.key ?? issueKey.split('-')[0];
    const body = deleted ? { type: 'event', issueId, deleted: true } : { type: 'event', issueId, issueKey, projectKey, contentChange: kind === 'content', eventAt: event?.timestamp ?? null };
    try {
      const svc = screeningFor(context?.environmentType, siteIdOf(context, event));
      if (deleted) {
        await svc.onIssueDeleted({ issueId });
        log.info({ evt: 'trigger.deleted', issueId });
        return;
      }
      // Log only the SHAPE of the changelog (key names), to verify the undocumented structure. Never values.
      const keys = Object.keys(event?.changelog?.items?.[0] ?? {}).sort().join('.').slice(0, 64);
      log.info({ evt: 'trigger.received', issueId, reason: kind, shape: keys || 'none' });
      if (kind === 'irrelevant') return;
      const r = await svc.onIssueEvent({ issueId, issueKey, projectKey, contentChange: body.contentChange, eventAt: body.eventAt ?? undefined });
      log.info({ evt: 'trigger.queued', issueId, reason: r.status, count: r.seq ?? 0 });
    } catch (e) {
      // Fresh install (schema not applied yet), a pending upgrade, or a database or queue failure:
      // the event is kept, not dropped.
      await deferEvent(body, e);
    }
  }

  /** A deferred Jira event, delivered by the screening queue: record it now, or ask for a retry. */
  async function deliverDeferredEvent(event, context) {
    const job = event?.body ?? {};
    const issueId = String(job.issueId ?? '');
    if (!ISSUE_ID.test(issueId)) return undefined;
    const retryCount = event?.retryContext?.retryCount ?? 0;
    try {
      const svc = screeningFor(context?.environmentType, siteIdOf(context, event));
      if (job.deleted) await svc.onIssueDeleted({ issueId });
      else {
        const issueKey = String(job.issueKey ?? '');
        const projectKey = typeof job.projectKey === 'string' ? job.projectKey : issueKey.split('-')[0];
        await svc.onIssueEvent({ issueId, issueKey, projectKey, contentChange: job.contentChange === true, eventAt: Number.isFinite(job.eventAt) ? job.eventAt : undefined });
      }
      log.info({ evt: 'trigger.recovered', issueId, count: retryCount });
      return undefined;
    } catch (e) {
      // Ask for the migration again now and then (the migration job retries itself; one request per
      // retry of every waiting event would flood the maintenance queue during a long outage).
      if (isSchemaMissing(e) && retryCount % 8 === 0) await requestMigration().catch(() => undefined);
      const generation = Number.isInteger(job.generation) ? job.generation : 0;
      // Time left in this copy's retention window: as Forge reports it, or (the field is optional) from
      // when the copy was pushed.
      const reported = event?.retryContext?.retentionWindow?.remainingTimeMs;
      const remaining = Number.isFinite(reported) ? reported : Number.isFinite(job.deferredAt) ? job.deferredAt + DEFERRED_EVENT.windowMs - clock() : null;
      if (remaining !== null && remaining < DEFERRED_EVENT.renewBelowMs) {
        if (generation < DEFERRED_EVENT.maxGenerations) {
          try {
            await screeningQueue.push({ body: { ...job, generation: generation + 1, deferredAt: clock() }, delayInSeconds: 900 });
            log.warn({ evt: 'trigger.deferred_renewed', issueId, code: codeOf(e), count: generation + 1 });
            return undefined;
          } catch {
            /* keep retrying this copy while its window lasts */
          }
        } else log.error({ evt: 'trigger.expiring', issueId, code: codeOf(e), count: generation });
      }
      log.warn({ evt: 'trigger.deferred_retry', issueId, code: codeOf(e), count: retryCount });
      return retry(backoffSeconds(DEFERRED_EVENT.retryBaseSeconds, retryCount));
    }
  }

  async function screeningConsumer(event, context) {
    const job = event?.body ?? {};
    if (job.type === 'event') return deliverDeferredEvent(event, context);
    const retryCount = event?.retryContext?.retryCount ?? 0;
    try {
      const svc = screeningFor(context?.environmentType, siteIdOf(context, event));
      const r = await svc.processJob(job, { retryCount });
      log.info({ evt: 'consumer.done', issueId: String(job.issueId ?? ''), reason: r.status, outcome: r.outcome, mode: r.mode, count: retryCount });
      return undefined;
    } catch (e) {
      if (isSchemaMissing(e)) {
        if (retryCount % 8 === 0) await requestMigration().catch(() => undefined);
        return retry(60);
      }
      if (e?.retryable) return retry(Math.min(900, e.retryAfter ?? 30));
      log.error({ evt: 'consumer.error', issueId: String(job.issueId ?? ''), code: codeOf(e), ...errorFacts(e) });
      return retry(60);
    }
  }

  /** Forge refused a push because too many events were pushed this minute. */
  const isRateLimited = (e) => e?.name === 'RateLimitError' || e?.code === 'RATE_LIMITED' || /rate ?limit/i.test(String(e?.message));

  /**
   * Post-restore re-checks: each work item is read as the app and queued for screening. Bounded: a
   * batch out of time continues in a new event; a rate-limited batch continues a minute later; items
   * that fail are retried up to RESCREEN.maxAttempts times; when the batch cannot even be re-queued, it
   * is retried by Forge up to the same bound, and after that the items it gave up on are recorded as
   * owed, so the reconciler queues THEM again later, in at most RESCREEN_MAX_ROUNDS rounds
   * (ledger.resumeRescreen), then asks an administrator. Nothing is retried for ever.
   */
  async function rescreenBatch(event, context) {
    const body = event.body;
    const ids = (Array.isArray(body.issueIds) ? body.issueIds : [body.issueId]).map(String).filter((id) => ISSUE_ID.test(id)).slice(0, RESCREEN.batch);
    if (!ids.length) return undefined;
    const attempt = Number.isInteger(body.attempt) ? body.attempt : 0;
    const round = Number.isInteger(body.round) ? body.round : 0;
    const retryCount = event?.retryContext?.retryCount ?? 0;
    const siteId = siteIdOf(context, event);
    const deadline = clock() + RESCREEN.budgetMs;
    const svc = screeningFor(context?.environmentType, siteId);
    const jira = jiraFor();
    const failed = [];
    let rest = [];
    let limited = false;
    let done = 0;
    for (let i = 0; i < ids.length; i++) {
      if (clock() > deadline) {
        rest = ids.slice(i);
        break;
      }
      try {
        const doc = await jira.getIssueForScreening(ids[i]);
        await svc.onIssueEvent({ issueId: ids[i], issueKey: doc.key, projectKey: doc.projectKey, contentChange: true });
        done++;
      } catch (e) {
        if (e?.code === ErrorCode.NOT_FOUND) {
          log.info({ evt: 'rescreen.gone', issueId: ids[i] }); // deleted: stays unscreened (the gate blocks)
          done++;
        } else if (isRateLimited(e)) {
          rest = ids.slice(i); // Forge's event rate: continue a minute later
          limited = true;
          break;
        } else {
          failed.push(ids[i]);
          log.warn({ evt: 'rescreen.failed', issueId: ids[i], code: codeOf(e) });
        }
      }
    }
    // A rate-limited batch that made no progress counts as an attempt (so it cannot loop for ever).
    const restAttempt = limited && done === 0 ? attempt + 1 : attempt;
    const giveUp = [];
    const next = [];
    if (rest.length) {
      if (restAttempt < RESCREEN.maxAttempts) next.push(...rescreenEvents(rest, { attempt: restAttempt, round, delayInSeconds: limited ? 60 : 0 }));
      else giveUp.push(...rest);
    }
    if (failed.length) {
      if (attempt + 1 < RESCREEN.maxAttempts) next.push(...rescreenEvents(failed, { attempt: attempt + 1, round, delayInSeconds: backoffSeconds(60, attempt) }));
      else giveUp.push(...failed);
    }
    try {
      await pushEvents(maintenanceQueue, next); // one push: a partial success cannot duplicate on redelivery
    } catch (e) {
      log.warn({ evt: 'rescreen.requeue_failed', code: codeOf(e), count: rest.length + failed.length });
      // Forge re-delivers this whole batch (re-checks are idempotent), a bounded number of times.
      if (retryCount + 1 < RESCREEN.maxAttempts) return retry(backoffSeconds(60, retryCount));
      giveUp.push(...rest, ...failed);
    }
    if (giveUp.length) {
      log.error({ evt: 'rescreen.gave_up', count: giveUp.length });
      if (siteId) await ledgerFor(siteId).markRescreenPending({ issueIds: giveUp, round }).catch(() => undefined);
    }
    return undefined;
  }

  async function maintenanceConsumer(event, context) {
    const type = event?.body?.type;
    if (type === 'rescreen') return rescreenBatch(event, context);
    if (type !== 'migrate') return undefined;
    try {
      const applied = await applyMigrations();
      log.info({ evt: 'migrations.applied', count: Array.isArray(applied) ? applied.length : 0 });
      return undefined;
    } catch (e) {
      const retryCount = event?.retryContext?.retryCount ?? 0;
      log.error({ evt: 'migrations.failed', code: codeOf(e), count: retryCount, ...errorFacts(e) });
      return retryCount < MIGRATE_MAX_RETRIES ? retry(backoffSeconds(60, retryCount)) : undefined;
    }
  }

  /**
   * Scheduled maintenance. Every step is independent: one that fails is logged (reconcile.step_failed,
   * with its name in `reason`) and the others still run. Scheduled triggers are not retried by Forge;
   * a failed step simply runs again on the next schedule.
   */
  async function reconcileSchedule(event, context) {
    const env = context?.environmentType;
    const siteId = siteIdOf(context, event);
    const now = clock();
    const failed = [];
    let sqlFailure = false;
    let screening;
    let ledger;
    const lazy = {
      screening: () => (screening ??= screeningFor(env, siteId)),
      ledger: () => (ledger ??= ledgerFor(siteId)),
    };
    /** Work that could conflict with a restore pauses while one runs, or while that cannot be read. */
    const restorePaused = async () => {
      try {
        return Boolean(await lazy.ledger().restoreState());
      } catch (e) {
        log.warn({ evt: 'reconcile.restore_state_unreadable', code: codeOf(e) });
        return true;
      }
    };
    const steps = [
      // Stuck QUEUED / SCREENING rows (lost queue messages, crashed workers) are re-queued.
      ['stuck_screening', async () => {
        const r = await lazy.screening().reconcile();
        if (r.requeued || r.failed) log.info({ evt: 'reconcile', count: r.requeued, value: r.failed });
      }],
      // Key registration and legacy attestation write to the record: never while a restore runs.
      ['keys', siteId ? async () => {
        if (await restorePaused()) return;
        await lazy.ledger().ensureKeys();
      } : null],
      // Sign decisions whose record is missing (repairChain pauses itself during a restore).
      ['chain_repair', siteId ? async () => {
        const repaired = await reviewFor(env, siteId, lazy.ledger()).repairChain();
        if (repaired) log.info({ evt: 'reconcile.chain', count: repaired });
      } : null],
      // Re-checks after a restore whose queueing failed (resumeRescreen pauses during a restore).
      ['restore_rescreen', siteId ? async () => {
        const n = await lazy.ledger().resumeRescreen();
        if (n) log.info({ evt: 'reconcile.restore_rescreen', count: n });
      } : null],
      // Retention: gate events are operational evidence, kept 30 days (decisions are kept indefinitely).
      ['gate_events_purge', async () => {
        const purged = await repos.purgeGateEvents(now - 30 * 24 * 3600 * 1000);
        if (purged) log.info({ evt: 'reconcile.gate_events_purged', count: purged });
      }],
      // Archive transfers are temporary (they contain decision data): kept one hour at most.
      ['transfers_purge', async () => {
        const purged = await repos.transfers.purge(now - 3600 * 1000);
        if (purged) log.info({ evt: 'reconcile.transfers_purged', count: purged });
      }],
      // Move to the current text extraction (pauses itself during a restore). LAST: it reads up to 20
      // work items from Jira, so if the invocation runs out of time (55 s by default for a scheduled
      // function), every cheaper step above has already run.
      ['text_migration', async () => {
        const o = await lazy.screening().migrateTextExtraction();
        if (o.probed || o.dispatched) log.info({ evt: 'reconcile.text_migration', count: o.probed, value: o.dispatched });
      }],
    ];
    for (const [name, run] of steps) {
      if (!run) continue;
      try {
        await run();
      } catch (e) {
        failed.push(name);
        sqlFailure ||= isSqlExecutionError(e) || isSchemaMissing(e);
        log.warn({ evt: 'reconcile.step_failed', reason: name, code: codeOf(e), ...errorFacts(e) });
      }
    }
    if (sqlFailure) await requestMigration().catch(() => undefined); // self-heal a fresh install or a pending upgrade
    if (failed.length) log.error({ evt: 'reconcile.failed', count: failed.length });
    return { failed };
  }

  async function onLifecycle() {
    await requestMigration();
    log.info({ evt: 'lifecycle.migrate-queued' });
  }

  return { onIssueEvent, screeningConsumer, maintenanceConsumer, reconcileSchedule, onLifecycle, requestMigration };
}
