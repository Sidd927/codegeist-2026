// Forge event handlers: Jira issue triggers, lifecycle (migrations), queue consumers and the
// scheduled reconciler. Triggers only record + enqueue (fast, never blocking Jira); all screening
// work happens in the queue consumer, which is idempotent because delivery is at-least-once.
// The handler logic is in runtime.js; this module builds the real services and Forge clients.
import { Queue, InvocationError, InvocationErrorCode } from '@forge/events';
import { chat, list } from '@forge/llm';
import { createPricing } from '../adapters/pricing.js';
import { createJiraAdapter } from '../adapters/jira.js';
import { createLlmAdapter } from '../adapters/llm.js';
import { createScreeningService } from '../services/screening.js';
import { createReviewService } from '../services/review.js';
import { createLedgerService } from '../services/ledger.js';
import * as repos from '../repositories/sql-repositories.js';
import { applyMigrations } from '../db/schema.js';
import { configFor, settingsFromEnv } from '../lib/config.js';
import { log } from '../lib/logger.js';
import { createHandlers, pushRescreens, siteIdOf, classifyChange } from './runtime.js';

export { siteIdOf, classifyChange };

export const SCREENING_QUEUE = 'a25-screening';
export const MAINTENANCE_QUEUE = 'a25-maintenance';
const screeningQueue = new Queue({ key: SCREENING_QUEUE });
const maintenanceQueue = new Queue({ key: MAINTENANCE_QUEUE });

// Forge LLM transport (the `llm` module is declared in the manifest, approved 22 Nov 2026 for development).
// Calls still require A25_AI_ENABLED=true, a daily call budget and a hard spend cap (settingsFromEnv).
const pricing = createPricing(list);

/** Ledger (signed record) for this site. Keys are only usable when the site id is known. */
export function buildLedger(siteId) {
  const settings = settingsFromEnv();
  return createLedgerService({
    repos, log, siteId,
    settings: siteId ? settings : { ...settings, signingKey: null, recordKey: null, recordKeyPrevious: null, recordTrustedKeys: [] },
    rescreen: (issueId) => pushRescreens(maintenanceQueue, [issueId]),
    rescreenMany: (issueIds, opts) => pushRescreens(maintenanceQueue, issueIds, opts),
  });
}

export function buildReview(environmentType, siteId, ledger = buildLedger(siteId)) {
  const config = configFor(environmentType);
  return createReviewService({ repos, jira: createJiraAdapter({ timeoutMs: config.upstreamTimeoutMs }), log, settings: settingsFromEnv(), siteId, ledger });
}

export function buildScreening(environmentType, siteId = null) {
  const config = configFor(environmentType);
  const settings = settingsFromEnv();
  const review = buildReview(environmentType, siteId);
  return createScreeningService({
    onCompleted: (args) => review.onScreeningCompleted(args),
    repos,
    jira: createJiraAdapter({ timeoutMs: config.upstreamTimeoutMs }),
    llm: createLlmAdapter({ chat, model: settings.aiModel, timeoutMs: 25_000 }),
    pricing,
    // `opts` carries Forge queue options for background (migration) jobs: a fixed concurrency key.
    queue: { push: (body, opts) => screeningQueue.push({ body, ...(opts?.concurrency ? { concurrency: opts.concurrency } : {}) }) },
    log,
    settings,
    // The text-extraction migration pauses while a restore of the decision record is in progress.
    restoreState: () => buildLedger(siteId).restoreState(),
  });
}

// Handler logic lives in runtime.js (testable, every Forge dependency injected); this wires the real ones.
const handlers = createHandlers({
  screeningFor: buildScreening,
  ledgerFor: buildLedger,
  reviewFor: buildReview,
  repos,
  screeningQueue,
  maintenanceQueue,
  applyMigrations,
  jiraFor: () => createJiraAdapter({ timeoutMs: 8000 }),
  log,
  retry: (seconds) => new InvocationError({ retryAfter: seconds, retryReason: InvocationErrorCode.FUNCTION_RETRY_REQUEST }),
});
export const { onIssueEvent, onLifecycle, screeningConsumer, maintenanceConsumer, reconcileSchedule, requestMigration } = handlers;
