// Stage D: operational reliability. The REAL handler logic (src/backend/handlers/runtime.js), screening,
// review, ledger and gate services, over in-memory repositories and a queue that models Forge async
// events: at-least-once delivery, `delayInSeconds`, retries requested with an InvocationError (or a
// throw) re-delivered with `retryContext` until a 24-hour retention window ends, then dropped.
// This is NOT live Forge: see docs/OPERATIONS_VALIDATION.md for the development-site procedure.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { world, decision, adf, REV1, ADMIN, APPROVE } from './world.mjs';
import { createHandlers, pushRescreens, RESCREEN, DEFERRED_EVENT } from '../src/backend/handlers/runtime.js';
import { RESCREEN_RESUME_AFTER_MS, RESCREEN_MAX_ROUNDS } from '../src/backend/services/ledger.js';
import { createScreeningService } from '../src/backend/services/screening.js';
import { createLedgerService } from '../src/backend/services/ledger.js';
import { createLlmAdapter, AI_STATUS } from '../src/backend/adapters/llm.js';
import { createPricing, CATALOG_RETRY_MS } from '../src/backend/adapters/pricing.js';
import { buildScreeningText } from '../src/core/screening-text.js';
import { settingsFromEnv, configFor } from '../src/backend/lib/config.js';
import { forgeQueue } from './forge-queue.mjs';
import { createDeskServices } from '../src/backend/services/desk.js';

const silent = { info() {}, warn() {}, error() {} };
const PRICES = { models: [{ model: 'claude-haiku-5-5', status: 'active', pricing: { inputCreditsPerMillionTokens: 5, outputCreditsPerMillionTokens: 5 } }, { model: 'claude-haiku-4-5-20251001', status: 'deprecated', pricing: { inputCreditsPerMillionTokens: 10, outputCreditsPerMillionTokens: 10 } }] };

/** A log that keeps every entry, so tests can check what an operator would see. */
function recordingLog() {
  const entries = [];
  const rec = (level) => (f) => entries.push({ level, ...f });
  return { entries, info: rec('info'), warn: rec('warn'), error: rec('error'), has: (evt, f = {}) => entries.some((e) => e.evt === evt && Object.entries(f).every(([k, v]) => e[k] === v)) };
}

/** Make every repository method throw "doesn't exist" while the schema is missing (a fresh install). */
function schemaSwitch(repos) {
  const state = { missing: false };
  for (const group of Object.values(repos)) {
    if (!group || typeof group !== 'object') continue;
    for (const [k, fn] of Object.entries(group)) {
      if (typeof fn !== 'function') continue;
      group[k] = async (...a) => {
        if (state.missing) throw Object.assign(new Error("Table 'work_items' doesn't exist"), { code: 'SQL_EXECUTION_ERROR' });
        return fn.apply(group, a);
      };
    }
  }
  for (const k of ['purgeGateEvents', 'storeCounts', 'trustMaterial', 'gateSnapshot', 'inboxCandidates', 'gateTablesReachable', 'registerRows']) {
    const fn = repos[k];
    if (typeof fn !== 'function') continue;
    repos[k] = async (...a) => {
      if (state.missing) throw Object.assign(new Error("Table 'chain' doesn't exist"), { code: 'SQL_EXECUTION_ERROR' });
      return fn(...a);
    };
  }
  return state;
}

/**
 * The production wiring of events.js, with fakes: one screening service whose queue is the Forge
 * screening queue, a ledger whose post-restore re-checks go to the maintenance queue, and handlers.
 */
async function stack({ chat = null, aiEnv = {}, listModels = async () => PRICES, model = 'claude-haiku-5-5', timeoutMs = 1000 } = {}) {
  const w = await world({ chat, aiEnv });
  const sq = forgeQueue(w.clock);
  const mq = forgeQueue(w.clock);
  const schema = schemaSwitch(w.fake.repos);
  const log = recordingLog();
  const chatCalls = [];
  const settings = chat ? settingsFromEnv({ A25_AI_ENABLED: 'true', A25_AI_SPEND_CAP_USD: '5', A25_AI_DAILY_BUDGET: '300', A25_AI_MODEL: model, A25_SIGNING_KEY: w.settings.signingKey, A25_RECORD_SIGNING_KEY: w.settings.recordKey, ...aiEnv }) : w.settings;
  const pricing = createPricing(listModels, { clock: w.clock });
  const ledgerFor = () => createLedgerService({ repos: w.fake.repos, log: silent, clock: w.clock, settings, siteId: w.siteId, rescreenMany: (ids, opts) => pushRescreens(mq, ids, opts) });
  const screening = createScreeningService({
    repos: w.fake.repos, jira: w.jiraFor(null), llm: createLlmAdapter({ chat: chat ? async (req) => (chatCalls.push(req), chat(req)) : null, model, timeoutMs }),
    queue: { push: (body, opts) => sq.push({ body, ...(opts?.concurrency ? { concurrency: opts.concurrency } : {}) }) },
    log, clock: w.clock, settings, pricing,
    onCompleted: (a) => w.reviewFor(null, ledgerFor()).onScreeningCompleted(a),
    restoreState: () => ledgerFor().restoreState(),
  });
  const migrations = { runs: 0, failures: 0 };
  const h = createHandlers({
    screeningFor: () => screening, ledgerFor, reviewFor: (_env, _site, ledger) => w.reviewFor(null, ledger), repos: w.fake.repos,
    screeningQueue: sq, maintenanceQueue: mq, jiraFor: () => w.jiraFor(null), log, clock: w.clock,
    retry: (seconds) => ({ retryAfter: seconds }),
    applyMigrations: async () => {
      migrations.runs++;
      if (migrations.failures > 0) {
        migrations.failures--;
        throw Object.assign(new Error('ddl failed'), { code: 'SQL_EXECUTION_ERROR' });
      }
      schema.missing = false;
      return ['v001_work_items'];
    },
  });
  const ctx = { environmentType: 'DEVELOPMENT', cloudId: w.siteId };
  /** Run both queues until nothing is due, moving the clock in steps (bounded). */
  async function settle(maxMinutes = 120) {
    for (let m = 0; m < maxMinutes; m++) {
      await mq.deliver(h.maintenanceConsumer, ctx);
      await sq.deliver(h.screeningConsumer, ctx);
      if (!sq.pending.length && !mq.pending.length) return;
      w.advance(60_000);
    }
  }
  const event = (type, id, extra = {}) => ({ eventType: `avi:jira:${type}:issue`, issue: { id: String(id), key: w.issues[id]?.key ?? `X-${id}`, fields: { project: { key: w.issues[id]?.projectKey ?? 'X' } } }, timestamp: w.clock(), ...extra });
  const edited = { changelog: { items: [{ fieldId: 'description', field: 'description' }] } };
  const desk = () => createDeskServices({ jira: w.jiraFor(ADMIN), config: configFor('DEVELOPMENT'), log: silent, repos: w.fake.repos, screening, settings, review: w.reviewFor(ADMIN, ledgerFor()), gate: w.gateFor(ADMIN), ledger: ledgerFor(), clock: w.clock });
  return { w, sq, mq, schema, log, h, ctx, settle, event, edited, migrations, screening, ledgerFor, chatCalls, settings, desk };
}
const item = (s, id) => s.w.fake.items.get(String(id));
const fpOf = (s, id) => buildScreeningText({ summary: s.w.issues[id].summary, description: s.w.issues[id].description }).fingerprint;
const gateReason = async (w, key) => (await w.gateFor(null).validateDetailed({ issue: { key }, transition: { from: { id: '1' }, to: { id: '3' } } })).reason;

// ---------------------------------------------------------------- Task A: fresh install, events first
test('fresh install: a created event before the schema exists is kept, the migration runs, and the work item is screened', async () => {
  const s = await stack();
  s.schema.missing = true;
  await s.h.onIssueEvent(s.event('created', 10001), s.ctx);
  assert.equal(s.w.fake.items.size, 0);
  assert.ok(s.log.has('trigger.deferred', { issueId: '10001' }));
  assert.deepEqual(s.sq.pending.map((e) => e.body.type), ['event']);
  assert.ok(s.mq.pending.some((e) => e.body.type === 'migrate'), 'a migration was requested');
  await s.settle();
  assert.equal(s.migrations.runs, 1);
  assert.deepEqual([item(s, 10001).state, item(s, 10001).screened_fp], ['SCREENED', fpOf(s, 10001)]);
  assert.ok(s.log.has('trigger.recovered', { issueId: '10001' }));
  assert.equal(s.sq.dropped.length, 0);
});

test('fresh install: created, updated and duplicate events while the migration is pending end in ONE screening of the current text', async () => {
  const s = await stack();
  s.schema.missing = true;
  await s.h.onIssueEvent(s.event('created', 10001), s.ctx);
  await s.h.onIssueEvent(s.event('updated', 10001, s.edited), s.ctx);
  await s.h.onIssueEvent(s.event('updated', 10001, s.edited), s.ctx);
  await s.h.onIssueEvent(s.event('created', 10002), s.ctx);
  assert.equal(s.sq.pending.length, 4);
  // The deferred copies are delivered at least once: deliver one of them twice.
  s.sq.pending.push(structuredClone(s.sq.pending[1]));
  await s.settle();
  assert.equal(item(s, 10001).state, 'SCREENED');
  assert.equal(item(s, 10002).state, 'SCREENED');
  assert.equal(s.w.fake.counters.screeningInserts, 2, 'one screening per work item, the repeats reuse it');
  assert.equal(s.w.fake.dec.length, 0);
  assert.equal(s.w.fake.chn.length, 0);
});

test('fresh install: the migration fails twice and is retried; deferred events retry with back-off and are recorded once it succeeds', async () => {
  const s = await stack();
  s.schema.missing = true;
  s.migrations.failures = 2;
  await s.h.onIssueEvent(s.event('created', 10001), s.ctx);
  await s.settle();
  assert.equal(s.migrations.runs >= 3, true);
  assert.equal(item(s, 10001).state, 'SCREENED');
  assert.ok(s.log.has('migrations.failed'));
  assert.ok(s.log.has('trigger.deferred_retry', { issueId: '10001' }));
});

test('fresh install: an event whose retention window is almost used up is pushed again as a fresh copy (bounded), never silently dropped', async () => {
  const s = await stack();
  s.schema.missing = true;
  s.migrations.failures = Infinity; // the schema cannot be applied for a long time
  await s.h.onIssueEvent(s.event('created', 10001), s.ctx);
  // Run through more than two retention windows.
  for (let i = 0; i < 60 * 60; i++) {
    await s.mq.deliver(s.h.maintenanceConsumer, s.ctx);
    await s.sq.deliver(s.h.screeningConsumer, s.ctx);
    s.w.advance(60_000);
  }
  assert.ok(s.log.has('trigger.deferred_renewed', { issueId: '10001' }));
  assert.equal(s.sq.dropped.filter((e) => e.body.type === 'event').length, 0, 'no copy of the event was dropped while renewals remain');
  const live = s.sq.pending.filter((e) => e.body.type === 'event');
  assert.equal(live.length, 1);
  assert.ok(live[0].body.generation >= 2 && live[0].body.generation <= DEFERRED_EVENT.maxGenerations);
  // Bounded load: the waiting event does not flood the maintenance queue with migration requests.
  assert.ok(s.mq.pending.filter((e) => e.body.type === 'migrate').length <= 4, `${s.mq.pending.length} pending migrations`);
  assert.ok(s.migrations.runs < 200, `${s.migrations.runs} migration runs in 60 hours`);
  // The schema can finally be applied. Migration jobs retry only a few times; the reconciler (every five
  // minutes) asks for a new one while the database fails, and the waiting event is then recorded.
  s.migrations.failures = 0;
  await s.h.reconcileSchedule({}, s.ctx);
  await s.settle(30);
  assert.equal(item(s, 10001).state, 'SCREENED');
});

test('fresh install: renewal works even when Forge does not report the retention window (the field is optional)', async () => {
  const s = await stack();
  s.sq.omitRetentionWindow = true;
  s.schema.missing = true;
  s.migrations.failures = Infinity;
  await s.h.onIssueEvent(s.event('created', 10001), s.ctx);
  for (let i = 0; i < 30 * 60; i++) {
    await s.mq.deliver(s.h.maintenanceConsumer, s.ctx);
    await s.sq.deliver(s.h.screeningConsumer, s.ctx);
    s.w.advance(60_000);
  }
  assert.ok(s.log.has('trigger.deferred_renewed', { issueId: '10001' }));
  assert.equal(s.sq.dropped.filter((e) => e.body.type === 'event').length, 0);
  assert.equal(s.sq.pending.filter((e) => e.body.type === 'event').length, 1);
});

test('fresh install: a deleted event before the schema exists is kept too; a stale created copy then finds the work item gone', async () => {
  const s = await stack();
  s.schema.missing = true;
  await s.h.onIssueEvent(s.event('created', 10002), s.ctx);
  delete s.w.issues[10002];
  await s.h.onIssueEvent({ eventType: 'avi:jira:deleted:issue', issue: { id: '10002', key: 'HR-7' } }, s.ctx);
  assert.deepEqual(s.sq.pending.map((e) => [e.body.type, Boolean(e.body.deleted)]), [['event', false], ['event', true]]);
  await s.settle();
  assert.equal(item(s, 10002), undefined, 'no screening row survives for a deleted work item');
  assert.equal([...s.w.fake.scr.values()].filter((x) => x.issue_id === '10002').length, 0);
});

test('queue push failure after the row was recorded: the deferral is attempted, the failure is logged, and the reconciler recovers the row', async () => {
  const s = await stack();
  s.sq.failAll = true; // the screening queue is down: both the job and the deferral fail
  await s.h.onIssueEvent(s.event('created', 10001), s.ctx);
  assert.equal(item(s, 10001).state, 'QUEUED');
  assert.ok(s.log.has('trigger.lost', { issueId: '10001' }), 'the operator sees that the event could not be handed over');
  s.sq.failAll = false;
  s.w.advance(6 * 60_000);
  await s.h.reconcileSchedule({}, s.ctx);
  await s.settle();
  assert.equal(item(s, 10001).state, 'SCREENED');
});

test('queue push failure once: the event is deferred and recorded again; the result is one screening', async () => {
  const s = await stack();
  s.sq.failNext = 1; // only the screening job push fails; the deferral goes through
  await s.h.onIssueEvent(s.event('created', 10001), s.ctx);
  assert.ok(s.log.has('trigger.deferred', { issueId: '10001' }));
  assert.equal(s.mq.pending.filter((e) => e.body.type === 'migrate').length, 0, 'a queue failure is not a schema problem: no migration requested');
  await s.settle();
  assert.equal(item(s, 10001).state, 'SCREENED');
  assert.equal(s.w.fake.counters.screeningInserts, 1);
});

test('a newer edit arriving during recovery wins: a stale deferred event re-checks the CURRENT text and never restores the old result', async () => {
  const s = await stack();
  s.schema.missing = true;
  await s.h.onIssueEvent(s.event('created', 10001), s.ctx); // deferred, text v1
  await s.mq.deliver(s.h.maintenanceConsumer, s.ctx); // the schema is applied
  const v1 = fpOf(s, 10001);
  s.w.issues[10001].description = adf('Record checkout sessions. Share the recordings with AdPartner for targeting.');
  await s.h.onIssueEvent(s.event('updated', 10001, s.edited), s.ctx); // direct path, text v2
  await s.sq.deliver(s.h.screeningConsumer, s.ctx); // the v2 job runs before the deferred copy is due
  const v2 = fpOf(s, 10001);
  assert.notEqual(v1, v2);
  assert.equal(item(s, 10001).screened_fp, v2);
  await s.settle(); // now the stale deferred event
  assert.equal(item(s, 10001).screened_fp, v2);
  assert.equal([...s.w.fake.scr.values()].filter((x) => x.fp === v1).length, 0, 'the old text was never screened');
});

test('duplicate screening jobs for an approved work item create no extra decision or record', async () => {
  const s = await stack();
  await s.h.onIssueEvent(s.event('created', 10001), s.ctx);
  await s.settle();
  await decision(s.w, REV1, 'SHOP-1', APPROVE);
  const [dec, chn] = [s.w.fake.dec.length, s.w.fake.chn.length];
  for (let i = 0; i < 3; i++) await s.h.onIssueEvent(s.event('updated', 10001, s.edited), s.ctx);
  s.sq.pending.push(...s.sq.pending.map((e) => structuredClone(e)));
  await s.settle();
  assert.deepEqual([s.w.fake.dec.length, s.w.fake.chn.length], [dec, chn]);
  assert.equal(await gateReason(s.w, 'SHOP-1'), 'ALLOW_APPROVED');
});

// ---------------------------------------------------------------- Task B: reconciler isolation
/** A world with one stuck row, one unsigned decision, an old gate event and an old transfer. */
async function maintenanceWorld() {
  const s = await stack();
  await s.h.onIssueEvent(s.event('created', 10001), s.ctx);
  await s.settle();
  await decision(s.w, REV1, 'SHOP-1', APPROVE);
  s.w.fake.chn.length = 0; // the decision is now unsigned (as if anchoring had failed)
  await s.w.fake.repos.workItems.recordEvent({ issueId: '10002', issueKey: 'HR-7', projectKey: 'HR', now: s.w.clock(), contentChange: true }); // queued, its job lost
  s.w.fake.gev.push({ id: 1, at: s.w.clock() - 40 * 24 * 3_600_000, issue_id: '10001' });
  await s.w.fake.repos.transfers.put({ transferId: 'a'.repeat(32), idx: 0, kind: 'export', actor: ADMIN, data: 'x', createdAt: s.w.clock() - 2 * 3_600_000 });
  s.w.advance(6 * 60_000);
  return s;
}
const ran = (s) => ({
  stuck: s.sq.pending.some((e) => e.body.issueId === '10002'),
  chain: s.w.fake.chn.length === 1,
  gate: s.w.fake.gev.length === 0,
  transfers: s.w.fake.xfer.length === 0,
});

test('reconciler: every step runs when nothing fails', async () => {
  const s = await maintenanceWorld();
  const r = await s.h.reconcileSchedule({}, s.ctx);
  assert.deepEqual(r.failed, []);
  assert.deepEqual(ran(s), { stuck: true, chain: true, gate: true, transfers: true });
});

for (const [step, breakIt, expected] of [
  ['stuck_screening', (s) => { s.w.fake.repos.workItems.listStuck = async () => { throw new Error('sql unavailable'); }; }, { stuck: false, chain: true, gate: true, transfers: true }],
  ['text_migration', (s) => { s.w.fake.repos.textMigration.probeCandidates = async () => { throw new Error('sql unavailable'); }; }, { stuck: true, chain: true, gate: true, transfers: true }],
  ['keys', (s) => { s.w.fake.repos.trustMaterial = async () => { throw new Error('sql unavailable'); }; }, null],
  ['chain_repair', (s) => { s.w.fake.repos.decisions.unanchored = async () => { throw new Error('sql unavailable'); }; }, { stuck: true, chain: false, gate: true, transfers: true }],
  ['gate_events_purge', (s) => { s.w.fake.repos.purgeGateEvents = async () => { throw new Error('sql unavailable'); }; }, { stuck: true, chain: true, gate: false, transfers: true }],
  ['transfers_purge', (s) => { s.w.fake.repos.transfers.purge = async () => { throw new Error('sql unavailable'); }; }, { stuck: true, chain: true, gate: true, transfers: false }],
]) {
  test(`reconciler: a failing ${step} step is logged by name and every unrelated step still runs`, async () => {
    const s = await maintenanceWorld();
    breakIt(s);
    const r = await s.h.reconcileSchedule({}, s.ctx);
    assert.ok(r.failed.includes(step), `${r.failed}`);
    assert.ok(s.log.has('reconcile.step_failed', { reason: step }));
    assert.ok(s.log.has('reconcile.failed'));
    const got = ran(s);
    if (expected) assert.deepEqual(got, expected);
    else assert.deepEqual([got.stuck, got.gate, got.transfers], [true, true, true]); // keys: anchoring needs the key material too
    // Logs carry codes only: no issue key, text or account id.
    const text = JSON.stringify(s.log.entries.filter((e) => e.evt?.startsWith('reconcile')));
    assert.doesNotMatch(text, /SHOP-1|acc-|checkout/);
  });
}

test('reconciler: a database failure in any step requests the (idempotent) schema migration once', async () => {
  const s = await maintenanceWorld();
  s.schema.missing = true;
  const r = await s.h.reconcileSchedule({}, s.ctx);
  assert.ok(r.failed.length >= 4);
  assert.equal(s.mq.pending.filter((e) => e.body.type === 'migrate').length, 1);
});

test('reconciler during a restore: signing, key bookkeeping, re-check queueing and the migration pause; stuck checks and purges still run', async () => {
  const s = await maintenanceWorld();
  s.w.fake.keys.length = 0; // key bookkeeping would register the signing key again if it ran
  await s.w.fake.repos.ledgerEvents.insert({ at: s.w.clock(), type: 'restore', actor: ADMIN, outcome: 'failed_partial', headSeq: 1, digest: 'd'.repeat(64), summary: {} });
  const keysBefore = s.w.fake.keys.length;
  const cpsBefore = s.w.fake.cps.length;
  const r = await s.h.reconcileSchedule({}, s.ctx);
  assert.deepEqual(r.failed, []);
  assert.deepEqual(ran(s), { stuck: true, chain: false, gate: true, transfers: true });
  assert.deepEqual([s.w.fake.keys.length, s.w.fake.cps.length], [keysBefore, cpsBefore]);
  assert.equal(await gateReason(s.w, 'SHOP-1'), 'RESTORE_INCOMPLETE');
});

test('reconciler: when the restore state cannot be read, restore-sensitive steps fail closed and the rest still run', async () => {
  const s = await maintenanceWorld();
  s.w.fake.keys.length = 0; // key bookkeeping would register the signing key again if it ran
  s.w.fake.repos.recoverySessions.active = async () => { throw new Error('sql unavailable'); };
  const r = await s.h.reconcileSchedule({}, s.ctx);
  assert.equal(s.w.fake.keys.length, 0, 'no key bookkeeping while the restore state is unknown');
  assert.ok(s.log.has('reconcile.restore_state_unreadable'));
  assert.ok(r.failed.includes('chain_repair'), 'the chain repair refuses to sign (its restore check throws)');
  const got = ran(s);
  assert.deepEqual(got, { stuck: true, chain: false, gate: true, transfers: true });
});

// ---------------------------------------------------------------- Task C: AI model and spending safety
const toolResponse = (args) => ({ choices: [{ message: { tool_calls: [{ function: { name: 'report_privacy_signals', arguments: JSON.stringify(args) } }] } }], usage: { prompt_tokens: 1200, completion_tokens: 300 } });
const ARGS = { categories: [], criteria: [], recipients: [], transfers: [], retention: [], purposes: [], no_personal_data_statement: [], data_subjects: [], open_questions: [], change_type: 'bug_fix' };
const okChat = async () => toolResponse(ARGS);
async function screenOnce(s, id = 10001) {
  await s.h.onIssueEvent(s.event('updated', id, s.edited), s.ctx);
  await s.settle();
  return s.w.fake.scr.get(item(s, id).screening_id);
}
const calls = (s) => Number([...s.w.fake.use.values()][0]?.llm_calls ?? 0);

test('AI: a model Forge LLM does not offer is never called and nothing is reserved; Settings says so; fixing the model recovers', async () => {
  const s = await stack({ chat: okChat, model: 'claude-haiku-9-9' });
  const sc = await screenOnce(s);
  assert.deepEqual([sc.mode, sc.ai_status ?? sc.aiStatus], ['rules', AI_STATUS.MODEL_INVALID]);
  assert.equal(s.chatCalls.length, 0);
  assert.equal(calls(s), 0, 'no daily-budget place reserved');
  assert.equal((await s.w.fake.repos.spend.get()).micros ?? 0, 0, 'no spend reserved');
  const health = await s.screening.aiHealth();
  assert.equal(health.model, 'unknown');
  const good = await stack({ chat: okChat });
  assert.equal((await screenOnce(good)).mode, 'ai');
});

test('AI: an unreadable model list does not switch AI off; the call is priced at the conservative tier and the list is read again later', async () => {
  let listCalls = 0;
  let up = false;
  const s = await stack({ chat: okChat, listModels: async () => { listCalls++; if (!up) throw new Error('list unavailable'); return PRICES; } });
  const sc = await screenOnce(s);
  assert.equal(sc.mode, 'ai', 'a working model keeps working');
  assert.equal((await s.screening.aiHealth()).model, 'unverified');
  // Conservative price (Opus tier): 1,200 input × 5 µ$ + 300 output × 25 µ$.
  assert.equal((await s.w.fake.repos.spend.get()).micros, 1200 * 5 + 300 * 25);
  up = true;
  const before = listCalls;
  s.w.advance(CATALOG_RETRY_MS + 1);
  assert.equal((await s.screening.aiHealth()).model, 'active');
  assert.ok(listCalls > before);
});

test('AI: a deprecated model still works and is flagged for the administrator', async () => {
  const s = await stack({ chat: okChat, model: 'claude-haiku-4-5-20251001' });
  assert.equal((await screenOnce(s)).mode, 'ai');
  assert.equal((await s.screening.aiHealth()).model, 'deprecated');
});

test('AI: a server error is rule-based, never "AI-assisted"; it keeps its daily place and reservation (it may have been billed), so the daily budget bounds an outage', async () => {
  const s = await stack({ chat: async () => { throw Object.assign(new Error('bad gateway'), { name: 'ForgeLlmAPIError', status: 502 }); }, aiEnv: { A25_AI_DAILY_BUDGET: '3' } });
  const sc = await screenOnce(s);
  assert.deepEqual([sc.mode, sc.ai_status ?? sc.aiStatus], ['rules', AI_STATUS.UNAVAILABLE]);
  assert.equal(calls(s), 1);
  assert.ok((await s.w.fake.repos.spend.get()).micros > 0, 'the worst-case reservation is kept: the request may have been processed');
  assert.ok(s.log.has('ai.call_failed', { reason: 'error', status: 502 }));
  // A sustained outage: at most the daily budget of failing calls, then rule-based without a call.
  for (let i = 0; i < 6; i++) {
    s.w.issues[10001].description = adf(`Record checkout sessions, revision ${i}.`);
    await screenOnce(s);
  }
  assert.equal(s.chatCalls.length, 3);
});

test('AI: a request the service refused (HTTP 4xx: rate limit, bad request) costs nothing and gives its daily place back', async () => {
  for (const status of [429, 400, 404]) {
    const s = await stack({ chat: async () => { throw Object.assign(new Error('refused'), { name: 'ForgeLlmAPIError', status }); } });
    const sc = await screenOnce(s);
    assert.deepEqual([sc.mode, sc.ai_status ?? sc.aiStatus], ['rules', AI_STATUS.UNAVAILABLE], String(status));
    assert.equal(calls(s), 0, String(status));
    assert.equal((await s.w.fake.repos.spend.get()).micros, 0, String(status));
    assert.ok(s.log.has('ai.call_failed', { reason: 'rejected', status }));
  }
});

test('AI: a timeout keeps both the daily-budget place and the money reservation (it may have been billed)', async () => {
  const s = await stack({ chat: () => new Promise(() => {}), timeoutMs: 20 });
  const sc = await screenOnce(s);
  assert.deepEqual([sc.mode, sc.ai_status ?? sc.aiStatus], ['rules', AI_STATUS.UNAVAILABLE]);
  assert.equal(calls(s), 1);
  assert.ok((await s.w.fake.repos.spend.get()).micros > 0);
});

test('AI: a request refused by the SDK before sending costs nothing (place and reservation both given back)', async () => {
  const s = await stack({ chat: async () => { throw Object.assign(new Error('invalid payload'), { name: 'PromptValidationError' }); } });
  const sc = await screenOnce(s);
  assert.equal(sc.mode, 'rules');
  assert.equal(calls(s), 0);
  assert.equal((await s.w.fake.repos.spend.get()).micros, 0);
});

test('AI: a reservation that fails (database error) makes no AI call; the job is retried and then uses AI', async () => {
  const s = await stack({ chat: okChat });
  const reserve = s.w.fake.repos.usage.reserveAiCall;
  let failures = 1;
  s.w.fake.repos.usage.reserveAiCall = async (a) => {
    if (failures-- > 0) throw new Error('sql unavailable');
    return reserve(a);
  };
  const sc = await screenOnce(s);
  assert.equal(sc.mode, 'ai');
  assert.equal(s.chatCalls.length, 1, 'one call in all: none was made for the failed reservation');
});

test('AI: daily budget and spending cap exhaustion are rule-based, labelled, shown in Settings, and recover', async () => {
  const b = await stack({ chat: okChat, aiEnv: { A25_AI_DAILY_BUDGET: '1' } });
  assert.equal((await screenOnce(b)).mode, 'ai');
  b.w.issues[10001].description = adf('Record checkout sessions for analytics, kept for 30 days.');
  const second = await screenOnce(b);
  assert.deepEqual([second.mode, second.ai_status ?? second.aiStatus], ['rules', AI_STATUS.OVER_BUDGET]);
  let o = await b.desk().settingsOverview(ADMIN);
  assert.ok(o.operations.notices.some((n) => n.code === 'ai_budget_used_up' && n.kind === 'recovering'), JSON.stringify(o.operations));
  b.w.advance(24 * 3_600_000); // a new UTC day
  b.w.issues[10001].description = adf('Record checkout sessions for analytics, kept for 14 days.');
  assert.equal((await screenOnce(b)).mode, 'ai');

  const c = await stack({ chat: okChat, aiEnv: { A25_AI_SPEND_CAP_USD: '0.001' } });
  const capped = await screenOnce(c);
  assert.deepEqual([capped.mode, capped.ai_status ?? capped.aiStatus], ['rules', AI_STATUS.SPEND_CAP]);
  assert.equal(c.chatCalls.length, 0);
  o = await c.desk().settingsOverview(ADMIN);
  assert.ok(o.operations.notices.some((n) => n.code === 'ai_spend_cap_reached' && n.kind === 'action'));
});

test('AI: the default daily budget is 200 checks; an environment value (the production target is 300) overrides it', () => {
  assert.equal(settingsFromEnv({}).dailyAiBudget, 200);
  assert.equal(settingsFromEnv({ A25_AI_DAILY_BUDGET: '300' }).dailyAiBudget, 300);
  assert.equal(settingsFromEnv({ A25_AI_DAILY_BUDGET: 'lots' }).dailyAiBudget, 200);
});

test('AI: the reservation and its settlement use one price, even if the model list is re-read during the call', async () => {
  let price = 5;
  const s = await stack({
    listModels: async () => ({ models: [{ model: 'claude-haiku-5-5', status: 'active', pricing: { inputCreditsPerMillionTokens: price, outputCreditsPerMillionTokens: price } }] }),
    chat: async () => {
      price = 50; // the list changes, and the cached copy expires, while the call runs
      s.w.advance(2 * 3_600_000);
      return toolResponse(ARGS);
    },
  });
  await screenOnce(s);
  assert.equal((await s.w.fake.repos.spend.get()).micros, Math.ceil(1200 * 0.5 + 300 * 2.5), 'settled at the rate it was reserved at');
});

test('Settings: an AI fact that cannot be read is reported as unknown', async () => {
  const s = await stack({ chat: okChat });
  s.w.fake.repos.spend.get = async () => { throw new Error('sql unavailable'); };
  const o = await s.desk().settingsOverview(ADMIN);
  assert.ok(o.operations.notices.some((n) => n.code === 'ai_state_unknown'), JSON.stringify(o.operations));
});

// ---------------------------------------------------------------- Task F: Settings notices
test('Settings: operational notices are codes and counts only, say who must act, and never claim "all clear" when a fact cannot be read', async () => {
  const s = await maintenanceWorld();
  s.w.fake.items.get('10002').updated_at = s.w.clock() - 20 * 60_000; // waited > 15 minutes
  s.w.fake.repos.ledgerEvents.latest = async () => { throw new Error('sql unavailable'); };
  const o = await s.desk().settingsOverview(ADMIN);
  const codes = Object.fromEntries(o.operations.notices.map((n) => [n.code, n]));
  assert.equal(codes.restore_state_unknown?.kind, 'recovering');
  assert.equal(codes.screening_delayed?.count, 1);
  assert.equal(codes.record_signing_pending?.count, 1);
  assert.doesNotMatch(JSON.stringify(o.operations), /SHOP-1|HR-7|acc-|checkout/);
  s.w.fake.items.get('10001').state = 'SCREENING_FAILED';
  const failed = (await s.desk().settingsOverview(ADMIN)).operations.notices.find((n) => n.code === 'screening_failed');
  assert.deepEqual([failed.kind, failed.count], ['action', 1]);
});

// ---------------------------------------------------------------- Task G: restore and recovery
async function approvedAndExported() {
  const s = await stack();
  for (const id of [10001, 10002]) await s.h.onIssueEvent(s.event('created', id), s.ctx);
  await s.settle();
  await decision(s.w, REV1, 'SHOP-1', APPROVE);
  await decision(s.w, REV1, 'HR-7', APPROVE);
  const archive = await s.ledgerFor().exportArchive({ actor: ADMIN });
  s.w.fake.wipe();
  return { s, archive: JSON.parse(JSON.stringify(archive)) };
}
async function restore(s, archive, ledger = s.ledgerFor()) {
  const begin = await ledger.beginRestore({ actor: ADMIN, archive });
  return ledger.confirmRestore({ actor: ADMIN, token: begin.token, archive });
}

test('restore: re-checks are queued in a few pushes, delivered through the maintenance queue, and the gate allows the approval again', async () => {
  const { s, archive } = await approvedAndExported();
  const pushes = s.mq.pushes;
  const r = await restore(s, archive);
  assert.deepEqual([r.outcome, r.rescreenQueued, r.rescreenPending], ['restored_verified', 2, false]);
  assert.equal(s.mq.pushes - pushes, 1);
  assert.equal(await gateReason(s.w, 'SHOP-1'), 'NOT_SCREENED'); // until the re-check runs
  await s.settle();
  assert.equal(await gateReason(s.w, 'SHOP-1'), 'ALLOW_APPROVED');
  assert.equal((await s.ledgerFor().verify()).status, 'verified');
});

test('restore: when the re-checks cannot be queued, that is recorded and shown, and the reconciler queues them later', async () => {
  const { s, archive } = await approvedAndExported();
  s.mq.failAll = true;
  const r = await restore(s, archive);
  assert.deepEqual([r.outcome, r.rescreenQueued, r.rescreenPending], ['restored_verified', 0, true]);
  assert.equal((await s.ledgerFor().status()).rescreenPending, true);
  assert.equal(s.w.fake.lev.at(-1).type, 'rescreen');
  await s.h.reconcileSchedule({}, s.ctx); // still down: nothing lost, retried next time
  assert.equal((await s.ledgerFor().status()).rescreenPending, true);
  s.mq.failAll = false;
  s.w.advance(RESCREEN_RESUME_AFTER_MS);
  // While an archive is being verified for another restore, the re-checks wait too.
  await s.w.fake.repos.recoverySessions.insert({ tokenHash: 'e'.repeat(64), actor: ADMIN, digest: archive.digest, createdAt: s.w.clock(), expiresAt: s.w.clock() + 600_000 });
  await s.h.reconcileSchedule({}, s.ctx);
  assert.equal((await s.ledgerFor().status()).rescreenPending, true);
  s.w.advance(601_000);
  await s.h.reconcileSchedule({}, s.ctx);
  assert.equal((await s.ledgerFor().status()).rescreenPending, false);
  await s.settle();
  assert.equal(await gateReason(s.w, 'SHOP-1'), 'ALLOW_APPROVED');
});

test('restore: large re-check fan-out is batched within Forge push limits, and a batch that runs out of time continues in a new event', async () => {
  const { s } = await approvedAndExported();
  const ids = Array.from({ length: 12_000 }, (_, i) => String(20_000 + i));
  const pushes = s.mq.pushes;
  assert.equal(await pushRescreens(s.mq, ids), 12_000); // the fake queue refuses > 50 events or > 200 KB per push
  assert.equal(s.mq.pushes - pushes, Math.ceil(12_000 / RESCREEN.batch / RESCREEN.eventsPerPush));
  assert.equal(s.mq.pending.length, Math.ceil(12_000 / RESCREEN.batch));
  assert.deepEqual(s.mq.pending.flatMap((e) => e.body.issueIds), ids);
  assert.ok(s.mq.pending.every((e) => e.concurrency?.key === 'a25-rescreen' && e.concurrency.limit === 1), 'one batch at a time per installation');
  // A batch whose Jira reads are slow: the rest is pushed again, nothing is skipped.
  s.mq.pending.length = 0;
  for (const id of ids.slice(0, 5)) s.w.issues[id] = { key: `BIG-${id}`, projectKey: 'BIG', summary: 'Batch export of invoices', description: adf('Nightly export.'), hiddenFrom: [] };
  const jira = s.w.jiraFor(null);
  const slow = { getIssueForScreening: async (id) => { s.w.advance(RESCREEN.budgetMs / 2); return jira.getIssueForScreening(id); } };
  const h2 = createHandlers({ screeningFor: () => s.screening, ledgerFor: s.ledgerFor, reviewFor: () => null, repos: s.w.fake.repos, screeningQueue: s.sq, maintenanceQueue: s.mq, jiraFor: () => slow, log: s.log, clock: s.w.clock, retry: (x) => ({ retryAfter: x }), applyMigrations: async () => [] });
  await h2.maintenanceConsumer({ body: { type: 'rescreen', issueIds: ids.slice(0, 5) } }, s.ctx);
  const continued = s.mq.pending.flatMap((e) => e.body.issueIds);
  assert.ok(continued.length > 0 && continued.length < 5);
  assert.deepEqual([...new Set([...[...s.w.fake.items.keys()].filter((k) => k.startsWith('2')), ...continued])].sort(), ids.slice(0, 5).sort());
});

test('restore: a re-check that fails is retried a bounded number of times, then given up visibly; a deleted work item is skipped', async () => {
  const { s, archive } = await approvedAndExported();
  delete s.w.issues[10002];
  s.w.jiraFailure.current = null;
  await restore(s, archive);
  const jira = s.w.jiraFor(null);
  let fail = true;
  const flaky = { getIssueForScreening: async (id) => { if (fail && id === '10001') throw Object.assign(new Error('jira down'), { code: 'UPSTREAM_UNAVAILABLE' }); return jira.getIssueForScreening(id); } };
  const h2 = createHandlers({ screeningFor: () => s.screening, ledgerFor: s.ledgerFor, reviewFor: (_e, _s, l) => s.w.reviewFor(null, l), repos: s.w.fake.repos, screeningQueue: s.sq, maintenanceQueue: s.mq, jiraFor: () => flaky, log: s.log, clock: s.w.clock, retry: (x) => ({ retryAfter: x }), applyMigrations: async () => [] });
  for (let i = 0; i < 60; i++) {
    await s.mq.deliver(h2.maintenanceConsumer, s.ctx);
    s.w.advance(60_000);
  }
  assert.ok(s.log.has('rescreen.gone', { issueId: '10002' }));
  assert.ok(s.log.has('rescreen.gave_up'));
  assert.equal(s.mq.pending.length, 0, 'bounded: no endless re-pushing');
  fail = false;
  await s.desk().requestRescreen({ issueKey: 'SHOP-1' });
  await s.settle();
  assert.equal(await gateReason(s.w, 'SHOP-1'), 'ALLOW_APPROVED');
});

test('restore: a batch whose re-queueing keeps failing is retried a bounded number of times, then recorded as owed and resumed by the reconciler', async () => {
  const { s, archive } = await approvedAndExported();
  await restore(s, archive);
  // The maintenance queue accepts the batch, then refuses every further push (Jira is slow too, so the
  // batch runs out of time and must re-queue its rest).
  const jira = s.w.jiraFor(null);
  const slow = { getIssueForScreening: async (id) => { s.w.advance(RESCREEN.budgetMs + 1); return jira.getIssueForScreening(id); } };
  const h2 = createHandlers({ screeningFor: () => s.screening, ledgerFor: s.ledgerFor, reviewFor: (_e, _s, l) => s.w.reviewFor(null, l), repos: s.w.fake.repos, screeningQueue: s.sq, maintenanceQueue: s.mq, jiraFor: () => slow, log: s.log, clock: s.w.clock, retry: (x) => ({ retryAfter: x }), applyMigrations: async () => [] });
  s.mq.failAll = true;
  let deliveries = 0;
  for (let i = 0; i < 24 * 60; i++) {
    deliveries += await s.mq.deliver(h2.maintenanceConsumer, s.ctx);
    s.w.advance(60_000);
  }
  assert.ok(deliveries <= RESCREEN.maxAttempts, `${deliveries} deliveries of the batch`);
  assert.ok(s.log.has('rescreen.gave_up'));
  assert.equal((await s.ledgerFor().status()).rescreenPending, true, 'owed, and shown as owed');
  s.mq.failAll = false;
  await s.h.reconcileSchedule({}, s.ctx);
  assert.equal((await s.ledgerFor().status()).rescreenPending, false);
  await s.settle();
  assert.equal(await gateReason(s.w, 'SHOP-1'), 'ALLOW_APPROVED');
});

test('restore: owed re-checks are resumed only after a pause, so a failing Jira cannot make them loop', async () => {
  const { s, archive } = await approvedAndExported();
  s.mq.failAll = true;
  await restore(s, archive);
  s.mq.failAll = false;
  await s.h.reconcileSchedule({}, s.ctx);
  assert.equal((await s.ledgerFor().status()).rescreenPending, true);
  s.w.advance(RESCREEN_RESUME_AFTER_MS);
  await s.h.reconcileSchedule({}, s.ctx);
  assert.equal((await s.ledgerFor().status()).rescreenPending, false);
});

test('restore: a work item that can never be re-checked stops the owed rounds; only IT is retried, and an administrator is asked', async () => {
  const { s, archive } = await approvedAndExported();
  await restore(s, archive);
  const jira = s.w.jiraFor(null);
  const reads = { 10001: 0, 10002: 0 };
  const jiraHalf = { getIssueForScreening: async (id) => {
    reads[id] = (reads[id] ?? 0) + 1;
    if (id === '10002') throw Object.assign(new Error('unauthorised'), { code: 'NOT_AUTHORISED', status: 401 });
    return jira.getIssueForScreening(id);
  } };
  const h2 = createHandlers({ screeningFor: () => s.screening, ledgerFor: s.ledgerFor, reviewFor: (_e, _s, l) => s.w.reviewFor(null, l), repos: s.w.fake.repos, screeningQueue: s.sq, maintenanceQueue: s.mq, jiraFor: () => jiraHalf, log: s.log, clock: s.w.clock, retry: (x) => ({ retryAfter: x }), applyMigrations: async () => [] });
  for (let minute = 0; minute < 48 * 60; minute++) {
    if (minute % 5 === 0) await h2.reconcileSchedule({}, s.ctx);
    await s.mq.deliver(h2.maintenanceConsumer, s.ctx);
    await s.sq.deliver(h2.screeningConsumer, s.ctx);
    s.w.advance(60_000);
  }
  const resumes = s.w.fake.lev.filter((e) => e.type === 'rescreen' && e.outcome === 'queued');
  assert.equal(resumes.length, RESCREEN_MAX_ROUNDS);
  assert.ok(resumes.every((e) => e.summary.issues === 1), 'only the owed work item is queued again');
  assert.equal(reads[10001], 1, 'the healthy work item was re-checked once');
  assert.ok(reads[10002] <= RESCREEN.maxAttempts * (RESCREEN_MAX_ROUNDS + 1), `${reads[10002]} reads of the failing item`);
  assert.equal(s.mq.pending.length, 0, 'nothing left looping');
  const st = await s.ledgerFor().status();
  assert.deepEqual([st.rescreenPending, st.rescreenGaveUp], [false, 1]);
  const notice = (await s.desk().settingsOverview(ADMIN)).operations.notices.find((n) => n.code === 'rescreen_gave_up');
  assert.deepEqual([notice.kind, notice.count], ['action', 1]);
  assert.equal(await gateReason(s.w, 'SHOP-1'), 'ALLOW_APPROVED');
  assert.notEqual(await gateReason(s.w, 'HR-7'), 'ALLOW_APPROVED');
});

test('restore: re-checks that hit Forge\'s event rate limit continue a minute later; none is lost', async () => {
  const { s, archive } = await approvedAndExported();
  await restore(s, archive);
  const push = s.sq.push;
  let refusals = 2;
  s.sq.push = async (e) => {
    if (refusals-- > 0) throw Object.assign(new Error('Too many events pushed this minute'), { name: 'RateLimitError' });
    return push(e);
  };
  await s.settle();
  assert.ok(s.mq.pushes >= 2, 'the rest of the batch was queued again');
  assert.ok(!s.log.has('rescreen.failed'), 'a rate limit is not an item failure: the batch pauses instead of trying every item');
  assert.equal(await gateReason(s.w, 'SHOP-1'), 'ALLOW_APPROVED');
  assert.equal(item(s, 10002).state, 'SCREENED');
});

test('restore: an edit during the restore is judged after it completes; the approval does not pass for changed text', async () => {
  const { s, archive } = await approvedAndExported();
  const ledger = s.ledgerFor();
  const begin = await ledger.beginRestore({ actor: ADMIN, archive }); // verifying: the gate is closed
  s.w.issues[10001].description = adf('Record checkout sessions and sell the recordings to DataBroker Ltd.');
  await s.h.onIssueEvent(s.event('updated', 10001, s.edited), s.ctx);
  await s.settle();
  assert.equal(await gateReason(s.w, 'SHOP-1'), 'RESTORE_INCOMPLETE');
  await ledger.confirmRestore({ actor: ADMIN, token: begin.token, archive });
  await s.settle();
  assert.notEqual(await gateReason(s.w, 'SHOP-1'), 'ALLOW_APPROVED');
  assert.equal((await s.ledgerFor().verify()).status, 'verified');
});

test('restore: interrupted part-way, the archive lost: the gate stays closed, no other archive can be restored, nothing is signed, and the same archive resumes it', async () => {
  const { s, archive } = await approvedAndExported();
  s.w.fake.failures.restoreChainAfter = 0;
  await assert.rejects(restore(s, archive));
  s.w.fake.failures.restoreChainAfter = null;
  assert.equal(await gateReason(s.w, 'SHOP-1'), 'RESTORE_INCOMPLETE');
  // Another (genuine) archive of a different history is refused: only THIS archive resumes.
  const other = await approvedAndExported();
  await assert.rejects(s.ledgerFor().beginRestore({ actor: ADMIN, archive: other.archive }), (e) => e.code === 'CONFLICT');
  const before = s.w.fake.chn.length;
  await s.h.reconcileSchedule({}, s.ctx);
  assert.equal(s.w.fake.chn.length, before, 'the reconciler signs nothing during an incomplete restore');
  assert.equal(await gateReason(s.w, 'SHOP-1'), 'RESTORE_INCOMPLETE');
  // The same archive, found again, completes it.
  const r = await restore(s, archive);
  assert.equal(r.outcome, 'restored_verified');
  await s.settle();
  assert.equal(await gateReason(s.w, 'SHOP-1'), 'ALLOW_APPROVED');
});

test('restore: decisions restored without their record are signed by the reconciler after the restore, and the record then verifies', async () => {
  // Build the pending archive the way an export would (rows not yet anchored are included).
  const s2 = await stack();
  for (const id of [10001, 10002]) await s2.h.onIssueEvent(s2.event('created', id), s2.ctx);
  await s2.settle();
  await decision(s2.w, REV1, 'SHOP-1', APPROVE);
  s2.w.fake.failures.chainInsert = true;
  await decision(s2.w, REV1, 'SHOP-1', { decision: 'REJECTED', rationale: 'Not proportionate after the change in scope.' }).catch(() => undefined);
  s2.w.fake.failures.chainInsert = false;
  const pending = JSON.parse(JSON.stringify(await s2.ledgerFor().exportArchive({ actor: ADMIN })));
  assert.ok(pending.decisions.length > pending.records.length);
  s2.w.fake.wipe();
  const r = await restore(s2, pending);
  assert.equal(r.outcome, 'restored_with_pending');
  await s2.h.reconcileSchedule({}, s2.ctx);
  assert.equal(s2.w.fake.chn.length, pending.decisions.length);
  assert.equal((await s2.ledgerFor().verify()).status, 'verified');
});

test('Settings: with record signing not configured there is an administrator notice, never an all-clear', async () => {
  const w = await world({ signingKey: null, recordKey: null });
  const o = await w.desk(ADMIN).settingsOverview(ADMIN);
  const n = o.operations.notices.find((x) => x.code === 'record_signing_missing');
  assert.deepEqual([n?.kind], ['action']);
  assert.ok(o.operations.notices.length > 0);
});
