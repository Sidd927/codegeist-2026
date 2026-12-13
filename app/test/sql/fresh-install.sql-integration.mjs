// Stage D: a fresh install against REAL SQL (TiDB, through the Forge SQL shim): Jira events arrive
// before any table exists; the REAL repositories fail with "doesn't exist"; the handlers (runtime.js)
// keep the events, the migration applies the real schema, and the events are recorded and screened.
// Also: the daily AI budget place is given back in SQL, and every reconciler step runs on real tables.
// Queues are the Forge stand-in of test/forge-queue.mjs (NOT live Forge).
//
// Run (local TiDB v8.5.1; the database named in A25_TIDB_URL is dropped and recreated, left EMPTY):
//   A25_MYSQL2_FROM=/tmp/a25-sqltools/package.json A25_TIDB_URL=mysql://root@127.0.0.1:4000/a25_it_fresh \
//     node --import ./test/sql/register.mjs --test test/sql/fresh-install.sql-integration.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import sql, { end } from './forge-sql-shim.mjs';
import { MIGRATIONS } from '../../src/backend/db/schema.js';
import * as repos from '../../src/backend/repositories/sql-repositories.js';
import { createHandlers, pushRescreens } from '../../src/backend/handlers/runtime.js';
import { createScreeningService } from '../../src/backend/services/screening.js';
import { createReviewService } from '../../src/backend/services/review.js';
import { createLedgerService } from '../../src/backend/services/ledger.js';
import { createLlmAdapter } from '../../src/backend/adapters/llm.js';
import { settingsFromEnv } from '../../src/backend/lib/config.js';
import { isSchemaMissing } from '../../src/backend/lib/errors.js';
import { forgeQueue } from '../forge-queue.mjs';
import { newRecordKey } from '../world.mjs';

const url = new URL(process.env.A25_TIDB_URL ?? 'mysql://root@127.0.0.1:4000/a25_it_fresh');
const dbName = url.pathname.slice(1);
const require = createRequire(process.env.A25_MYSQL2_FROM ?? import.meta.url);
const mysql = require('mysql2/promise');
const admin = await mysql.createConnection({ host: url.hostname, port: Number(url.port || 4000), user: url.username || 'root', password: url.password || '' });
await admin.query(`DROP DATABASE IF EXISTS \`${dbName}\``);
await admin.query(`CREATE DATABASE \`${dbName}\``);
await admin.end();
after(() => end());

const adf = (t) => ({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: t }] }] });
const issues = {
  10001: { key: 'SHOP-1', projectKey: 'SHOP', summary: 'Add session replay to checkout with ReplayCloud', description: adf('Record checkout sessions and segment shoppers who abandon carts containing prescription items.') },
  10002: { key: 'HR-7', projectKey: 'HR', summary: 'Export payroll records to the new HR vendor', description: adf('Send employee bank details to PayrollCo every month.') },
};
let now = Date.UTC(2027, 0, 10, 9, 0, 0);
const clock = () => now;
const advance = (ms) => (now += ms);
const silent = { info() {}, warn() {}, error() {} };
const entries = [];
const log = { info: (f) => entries.push(f), warn: (f) => entries.push(f), error: (f) => entries.push(f) };
const jira = {
  async getIssueForScreening(id) {
    const i = issues[id];
    if (!i) throw Object.assign(new Error('not found'), { code: 'NOT_FOUND' });
    return { id: String(id), key: i.key, projectKey: i.projectKey, summary: i.summary, description: i.description };
  },
};
const settings = settingsFromEnv({ A25_RECORD_SIGNING_KEY: newRecordKey() });
const SITE = 'site-fresh-install';
const sq = forgeQueue(clock);
const mq = forgeQueue(clock);
const ledgerFor = () => createLedgerService({ repos, log: silent, clock, settings, siteId: SITE, rescreenMany: (ids, opts) => pushRescreens(mq, ids, opts) });
const reviewFor = (ledger = ledgerFor()) => createReviewService({ repos, jira: { ...jira, groupsOf: async () => [] }, log: silent, clock, settings, siteId: SITE, ledger });
const screening = createScreeningService({
  repos, jira, llm: createLlmAdapter({ chat: null, model: 'claude-haiku-5-5', timeoutMs: 1000 }),
  queue: { push: (body, opts) => sq.push({ body, ...(opts?.concurrency ? { concurrency: opts.concurrency } : {}) }) },
  log: silent, clock, settings, pricing: null, onCompleted: (a) => reviewFor().onScreeningCompleted(a), restoreState: () => ledgerFor().restoreState(),
});
let migrationRuns = 0;
const h = createHandlers({
  screeningFor: () => screening, ledgerFor, reviewFor: (_e, _s, l) => reviewFor(l), repos, screeningQueue: sq, maintenanceQueue: mq, jiraFor: () => jira, log, clock,
  retry: (seconds) => ({ retryAfter: seconds }),
  // The real DDL, applied through the same shim the repositories use.
  applyMigrations: async () => {
    migrationRuns++;
    for (const [, ddl] of MIGRATIONS) await sql.prepare(ddl).bindParams().execute();
    return MIGRATIONS.map(([n]) => n);
  },
});
const ctx = { environmentType: 'DEVELOPMENT', cloudId: SITE };
const event = (type, id, extra = {}) => ({ eventType: `avi:jira:${type}:issue`, issue: { id: String(id), key: issues[id].key, fields: { project: { key: issues[id].projectKey } } }, timestamp: now, ...extra });
const edited = { changelog: { items: [{ fieldId: 'description', field: 'description' }] } };
async function settle(minutes = 60) {
  for (let m = 0; m < minutes; m++) {
    await mq.deliver(h.maintenanceConsumer, ctx);
    await sq.deliver(h.screeningConsumer, ctx);
    if (!sq.pending.length && !mq.pending.length) return;
    advance(60_000);
  }
}

test('fresh install on real SQL: the real repositories report a missing schema the handlers recognise', async () => {
  await assert.rejects(repos.workItems.recordEvent({ issueId: '1', issueKey: 'X-1', projectKey: 'X', now, contentChange: true }), (e) => isSchemaMissing(e));
});

test('fresh install on real SQL: events before the schema are kept, the real schema is applied, and every event ends in one screening', async () => {
  await h.onIssueEvent(event('created', 10001), ctx);
  await h.onIssueEvent(event('updated', 10001, edited), ctx);
  await h.onIssueEvent(event('created', 10002), ctx);
  assert.equal(sq.pending.filter((e) => e.body.type === 'event').length, 3);
  assert.ok(entries.some((e) => e.evt === 'trigger.deferred'));
  await settle();
  assert.ok(migrationRuns >= 1);
  for (const id of ['10001', '10002']) {
    const row = await repos.workItems.get(id);
    assert.equal(row.state, 'SCREENED', id);
    assert.ok(row.screening_id);
  }
  const [{ rows }] = [await sql.prepare('SELECT COUNT(*) AS n FROM screenings').bindParams().execute()];
  assert.equal(Number(rows[0].n), 2, 'one screening per work item');
  assert.equal(sq.dropped.length + mq.dropped.length, 0);
});

test('fresh install on real SQL: a migration request for an existing schema is harmless (idempotent DDL)', async () => {
  await h.requestMigration();
  await settle();
  assert.equal((await repos.workItems.get('10001')).state, 'SCREENED');
});

test('real SQL: a reserved daily AI place can be given back, never below zero', async () => {
  const day = '2027-01-10';
  assert.equal(await repos.usage.reserveAiCall({ day, budget: 2 }), true);
  assert.equal(await repos.usage.reserveAiCall({ day, budget: 2 }), true);
  assert.equal(await repos.usage.reserveAiCall({ day, budget: 2 }), false);
  await repos.usage.releaseAiCall({ day });
  assert.equal(Number((await repos.usage.get(day)).llm_calls), 1);
  await repos.usage.releaseAiCall({ day });
  await repos.usage.releaseAiCall({ day });
  assert.equal(Number((await repos.usage.get(day)).llm_calls), 0);
  assert.equal(await repos.usage.reserveAiCall({ day, budget: 2 }), true);
});

test('real SQL: every reconciler step runs on the real tables (no step fails)', async () => {
  entries.length = 0;
  const r = await h.reconcileSchedule({}, ctx);
  assert.deepEqual(r.failed, [], JSON.stringify(entries.filter((e) => e.evt === 'reconcile.step_failed')));
});
