// Stage A SQL integration: the REAL repositories (src/backend/repositories/sql-repositories.js), the
// real schema migrations and the real screening, review, ledger and gate services, against a real
// TiDB server (the engine Forge SQL runs on). It checks the migration and truncation statements and
// their atomic thresholds on real SQL, not on the in-memory fakes. Not part of `npm test`.
//
// Run (local TiDB, e.g. `docker run -d -p 127.0.0.1:4000:4000 pingcap/tidb:v8.5.1`):
//   npm i --no-save mysql2   (or point A25_MYSQL2_FROM at a package.json whose node_modules has it)
//   A25_TIDB_URL=mysql://root@127.0.0.1:4000/a25_it node --import ./test/sql/register.mjs --test test/sql/migration.sql-integration.mjs
// Synthetic data only; the database named in A25_TIDB_URL is dropped and recreated.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { MIGRATIONS } from '../../src/backend/db/schema.js';
import * as repos from '../../src/backend/repositories/sql-repositories.js';
import { end } from '../sql/forge-sql-shim.mjs';
import { createScreeningService } from '../../src/backend/services/screening.js';
import { createReviewService } from '../../src/backend/services/review.js';
import { createLedgerService } from '../../src/backend/services/ledger.js';
import { createGateService } from '../../src/backend/services/gate.js';
import { createLlmAdapter } from '../../src/backend/adapters/llm.js';
import { createPricing } from '../../src/backend/adapters/pricing.js';
import { settingsFromEnv } from '../../src/backend/lib/config.js';
import { AppError, ErrorCode } from '../../src/backend/lib/errors.js';
import { buildScreeningText, fingerprint, TEXT_VERSION } from '../../src/core/screening-text.js';
import { analyse } from '../../src/core/analyse.js';
import { decisionIdOf, signalSetOf } from '../../src/core/review.js';
import { screeningIdOf } from '../../src/backend/services/screening.js';
import { newRecordKey } from '../world.mjs';

const url = new URL(process.env.A25_TIDB_URL ?? 'mysql://root@127.0.0.1:4000/a25_it');
const dbName = url.pathname.slice(1);
const require = createRequire(process.env.A25_MYSQL2_FROM ?? import.meta.url);
const mysql = require('mysql2/promise');
const admin = await mysql.createConnection({ host: url.hostname, port: Number(url.port || 4000), user: url.username || 'root', password: url.password || '' });
await admin.query(`DROP DATABASE IF EXISTS \`${dbName}\``);
await admin.query(`CREATE DATABASE \`${dbName}\``);
const [[ver]] = await admin.query('SELECT VERSION() AS v');
await admin.end();
after(() => end());

const db = await mysql.createConnection({ uri: url.href });
for (const [, ddl] of MIGRATIONS) await db.query(ddl);
after(() => db.end());

const silent = { info() {}, warn() {}, error() {} };
let now = 1_800_000_000_000;
const clock = () => now;
const SITE = 'site-sql-it';
const env = { A25_AI_ENABLED: 'true', A25_AI_SPEND_CAP_USD: '5', A25_AI_DAILY_BUDGET: '300', A25_RECORD_SIGNING_KEY: newRecordKey() };
const settings = settingsFromEnv(env);
const adf = (...paras) => ({ type: 'doc', content: paras.map((p) => (typeof p === 'string' ? { type: 'paragraph', content: [{ type: 'text', text: p }] } : p)) });
const taskList = (x) => ({ type: 'taskList', attrs: { localId: 'tl' }, content: [{ type: 'taskItem', attrs: { localId: 't', state: 'TODO' }, content: [{ type: 'text', text: x }] }] });
const issues = {};
const jira = {
  async getIssueForScreening(idOrKey) {
    const id = Object.keys(issues).find((k) => k === String(idOrKey) || issues[k].key === String(idOrKey));
    const i = issues[id];
    if (!i) throw new AppError(ErrorCode.NOT_FOUND);
    return { id: String(id), key: i.key, projectKey: i.projectKey, summary: i.summary, description: i.description };
  },
};
const ai = { calls: 0 };
const chat = async () => {
  ai.calls++;
  return { choices: [{ message: { tool_calls: [{ function: { name: 'report_privacy_signals', arguments: JSON.stringify(ai.raw ?? { categories: [], criteria: [], recipients: [], transfers: [], open_questions: [], change_type: 'new_processing' }) } }] } }], usage: { prompt_tokens: 900, completion_tokens: 100 } };
};
const queue = [];
const ledger = createLedgerService({ repos, log: silent, clock, settings, siteId: SITE, rescreen: async () => undefined });
const review = createReviewService({ repos, jira, log: silent, clock, settings, siteId: SITE, ledger });
const screening = createScreeningService({
  repos, jira, llm: createLlmAdapter({ chat, model: 'claude-haiku-5-5', timeoutMs: 1000 }), queue: { push: async (j, opts) => queue.push({ ...j, __opts: opts }) }, log: silent, clock, settings,
  pricing: createPricing(async () => ({ models: [{ model: 'claude-haiku-5-5', pricing: { inputCreditsPerMillionTokens: 5, outputCreditsPerMillionTokens: 5 } }] })),
  onCompleted: (args) => review.onScreeningCompleted(args), restoreState: () => ledger.restoreState(),
});
const gate = createGateService({ repos, jira: { getIssueForScreening: jira.getIssueForScreening }, log: silent, clock, settings, siteId: SITE, ledger });
const drain = async () => {
  while (queue.length) await screening.processJob(queue.shift());
  now += 60_000;
};
const gateReason = async (key) => (await gate.validateDetailed({ issue: { key }, transition: { from: { id: '1' }, to: { id: '3' } } })).reason;
const LEGACY_PV = 't1.r1.0.0.f2.noai';

/** 1.0.0 state, written with the real repositories: t1 screening, SCREENED row, signed approval. */
async function legacy(id, { key, projectKey = 'SHOP', summary, description, seenByT1, approve = true }) {
  issues[id] = { key, projectKey, summary, description };
  const st = buildScreeningText({ summary, description: seenByT1 ?? description });
  const fp = fingerprint(st.text);
  const result = { ...analyse(st, null, 'rules', { configured: false, approvedVendors: [], projectCategories: [] }).result, pipelineVersion: LEGACY_PV, truncated: st.truncated };
  const sid = screeningIdOf(String(id), fp, LEGACY_PV);
  await repos.screenings.insert({ screeningId: sid, issueId: String(id), fp, pipelineVersion: LEGACY_PV, mode: 'rules', model: null, outcome: result.outcome, result, quality: {}, aiStatus: 'not_enabled', createdAt: now });
  await repos.workItems.recordEvent({ issueId: String(id), issueKey: key, projectKey, now, contentChange: true });
  const row = await repos.workItems.claim({ issueId: String(id), token: 'legacy', now, leaseMs: 1000 });
  assert.ok(await repos.workItems.finalize({ issueId: String(id), token: 'legacy', screeningId: sid, fp, outcome: result.outcome, seqAtClaim: row.request_seq, now }));
  if (!approve) return;
  const d = { issueId: String(id), seq: 1, requestId: `legacy-${id}-req`, kind: 'human', decision: 'APPROVED', rationale: 'Proportionate: masking is in place.', conditions: [], questions: [], decidedBy: 'acc-rev-1', decidedAt: now, screeningId: sid, fp, pipelineVersion: LEGACY_PV, outcome: result.outcome, signalSet: signalSetOf(result), detail: null };
  assert.ok(await repos.decisions.insert({ ...d, decisionId: decisionIdOf(d) }));
  assert.equal((await ledger.anchor(await repos.decisions.latest(String(id)))).anchored, true);
}

test(`real SQL (${ver.v}): schema v016 applies and the migration statements run`, async () => {
  const [cols] = await db.query('SHOW COLUMNS FROM text_migration');
  assert.deepEqual(cols.map((c) => c.Field), ['issue_id', 'text_version', 'state', 'fp', 'confirmed_fp', 'attempts', 'ai_failures', 'next_at', 'updated_at']);
  // Upsert (INSERT … ON DUPLICATE KEY UPDATE), update-existing-only, get; confirmed_fp is set once.
  await repos.textMigration.put({ issueId: '1', textVersion: TEXT_VERSION, state: 'probe_retry', attempts: 1, nextAt: 5, now });
  await repos.textMigration.put({ issueId: '1', textVersion: TEXT_VERSION, state: 'confirmed', fp: 'a'.repeat(64), confirmedFp: 'a'.repeat(64), attempts: 0, nextAt: 0, now });
  assert.deepEqual(await repos.textMigration.get({ issueId: '1', textVersion: TEXT_VERSION }), { issue_id: '1', text_version: TEXT_VERSION, state: 'confirmed', fp: 'a'.repeat(64), confirmed_fp: 'a'.repeat(64), attempts: 0, ai_failures: 0, next_at: 0, updated_at: now });
  await repos.textMigration.put({ issueId: '1', textVersion: TEXT_VERSION, state: 'recheck', fp: 'b'.repeat(64), confirmedFp: 'b'.repeat(64), now });
  assert.ok(await repos.textMigration.update({ issueId: '1', textVersion: TEXT_VERSION, state: 'done', fp: 'c'.repeat(64), confirmedFp: 'c'.repeat(64), attempts: 0, aiFailures: 2, nextAt: 0, now }));
  const kept = await repos.textMigration.get({ issueId: '1', textVersion: TEXT_VERSION });
  assert.deepEqual([kept.state, kept.fp, kept.confirmed_fp, kept.ai_failures], ['done', 'c'.repeat(64), 'a'.repeat(64), 2]); // evidence never overwritten
  assert.deepEqual(await repos.textMigration.counts({ textVersion: TEXT_VERSION }), { done: 1 });
  assert.equal(await repos.textMigration.update({ issueId: '2', textVersion: TEXT_VERSION, state: 'done', fp: null, attempts: 0, nextAt: 0, now }), false);
  await repos.textMigration.removeForIssue('1');
  assert.equal(await repos.textMigration.get({ issueId: '1', textVersion: TEXT_VERSION }), null);
});

test('real SQL: the background AI breaker (schema v017) upserts and reads back', async () => {
  assert.deepEqual(await repos.aiBreaker.get('background'), { failures: 0, untilAt: 0 });
  await repos.aiBreaker.set({ scope: 'background', failures: 2, untilAt: now + 1000, now });
  await repos.aiBreaker.set({ scope: 'background', failures: 3, untilAt: now + 2000, now });
  assert.deepEqual(await repos.aiBreaker.get('background'), { failures: 3, untilAt: now + 2000 });
  await db.query('DELETE FROM ai_breaker');
});

test('real SQL: the background spend account is separate and atomic; the total cap still binds', async () => {
  const bg = await Promise.all(Array.from({ length: 10 }, () => repos.spend.reserve({ micros: 1000, capMicros: 3000, scope: 'background' })));
  assert.equal(bg.filter(Boolean).length, 3);
  assert.equal(Number((await repos.spend.get('background')).micros), 3000);
  assert.equal(await repos.spend.get('total'), null); // untouched
  await repos.spend.adjust({ deltaMicros: -500, scope: 'background' });
  assert.equal(Number((await repos.spend.get('background')).micros), 2500);
  await db.query('DELETE FROM ai_spend');
});

test('real SQL: background AI thresholds are atomic under concurrency (daily budget and spending cap)', async () => {
  const day = '2027-01-01';
  const results = await Promise.all(Array.from({ length: 20 }, () => repos.usage.reserveAiCall({ day, budget: 5 })));
  assert.equal(results.filter(Boolean).length, 5);
  const [[u]] = await db.query('SELECT llm_calls FROM usage_daily WHERE day = ?', [day]);
  assert.equal(Number(u.llm_calls), 5);
  // A real-edit threshold on the same counter still has room after the background share is used.
  assert.equal(await repos.usage.reserveAiCall({ day, budget: 10 }), true);
  const spend = await Promise.all(Array.from({ length: 10 }, () => repos.spend.reserve({ micros: 1000, capMicros: 3000 })));
  assert.equal(spend.filter(Boolean).length, 3);
  await db.query("DELETE FROM ai_spend WHERE scope = 'total'");
  await db.query('DELETE FROM usage_daily');
});

test('real SQL: probe candidates — older extraction only, decided first, in-scope projects, due retries only', async () => {
  now += 1000;
  await legacy('20001', { key: 'SHOP-1', summary: 'Undecided', description: adf('Record checkout sessions.'), approve: false });
  now += 1000;
  await legacy('20002', { key: 'SHOP-2', summary: 'Decided later', description: adf('Record checkout sessions and prescription items.') });
  await legacy('20003', { key: 'HR-3', projectKey: 'HR', summary: 'Other project', description: adf('Payroll.'), approve: false });
  const all = await repos.textMigration.probeCandidates({ currentPrefix: `${TEXT_VERSION}.`, textVersion: TEXT_VERSION, projects: [], now, limit: 10 });
  assert.deepEqual(all.map((r) => r.issue_id), ['20002', '20001', '20003']); // decided first, then oldest
  const shop = await repos.textMigration.probeCandidates({ currentPrefix: `${TEXT_VERSION}.`, textVersion: TEXT_VERSION, projects: ['SHOP'], now, limit: 10 });
  assert.deepEqual(shop.map((r) => r.issue_id), ['20002', '20001']);
  await repos.textMigration.put({ issueId: '20001', textVersion: TEXT_VERSION, state: 'probe_retry', attempts: 2, nextAt: now + 60_000, now });
  const notDue = await repos.textMigration.probeCandidates({ currentPrefix: `${TEXT_VERSION}.`, textVersion: TEXT_VERSION, projects: ['SHOP'], now, limit: 10 });
  assert.deepEqual(notDue.map((r) => r.issue_id), ['20002']);
  const due = await repos.textMigration.probeCandidates({ currentPrefix: `${TEXT_VERSION}.`, textVersion: TEXT_VERSION, projects: ['SHOP'], now: now + 60_000, limit: 10 });
  assert.deepEqual(due.map((r) => [r.issue_id, r.attempts]), [['20002', 0], ['20001', 2]]);
  await repos.textMigration.removeForIssue('20001');
});

test('real SQL: end-to-end migration with the real services (confirm, re-check, background share, AI follow-up)', async () => {
  await legacy('20004', { key: 'SHOP-4', summary: 'Order history page', description: adf('Show order history.', taskList('Update the release notes')), seenByT1: adf('Show order history.') });
  await gate.setMode({ actorId: 'acc-admin', mode: 'enforce', expectedSeq: 0, requestId: 'sql-it-enforce-1' });
  assert.equal(await gateReason('SHOP-2'), 'ALLOW_APPROVED'); // unchanged under t2
  assert.equal(await gateReason('SHOP-4'), 'CHANGED_RECHECKING'); // moved under t2: blocked
  // Background share of today's budget is used up (150 of 300): re-checks run rule-based, refreshes wait.
  const today = new Date(now).toISOString().slice(0, 10);
  await db.query('INSERT INTO usage_daily (day, llm_calls) VALUES (?, 150)', [today]);
  const r = await screening.migrateTextExtraction({ probeLimit: 10 });
  assert.ok(r.probed >= 3 && r.recheck >= 1);
  const jobs = queue.filter((j) => j.issueId === '20004');
  assert.deepEqual(jobs.map((j) => [j.migration, j.__opts?.concurrency]), [['recheck', { key: 'a25-text-migration', limit: 1 }]]);
  await screening.migrateTextExtraction({ probeLimit: 10 }); // idempotent: nothing queued twice
  assert.equal(queue.filter((j) => j.issueId === '20004').length, 1);
  // The conditional QUEUED transition on real SQL: only one of two concurrent attempts wins.
  assert.deepEqual((await Promise.all([repos.workItems.queueIfScreened({ issueId: '20003', now }), repos.workItems.queueIfScreened({ issueId: '20003', now })])).sort(), [false, true]);
  await drain();
  assert.equal(ai.calls, 0);
  assert.equal((await repos.textMigration.get({ issueId: '20004', textVersion: TEXT_VERSION })).state, 'ai_pending');
  assert.equal((await repos.textMigration.get({ issueId: '20002', textVersion: TEXT_VERSION })).state, 'confirmed');
  const latest = await repos.decisions.latest('20004');
  assert.deepEqual([latest.decision, latest.detail.reason], ['APPROVAL_INVALIDATED', 'EXTRACTION_UPDATED']);
  assert.equal(await gateReason('SHOP-4'), 'APPROVAL_INVALIDATED');
  assert.equal(await gateReason('SHOP-2'), 'ALLOW_APPROVED');
  // A real edit still gets AI from the remaining share.
  issues['20001'].description = adf('Record checkout sessions with ReplayCloud.');
  await screening.onIssueEvent({ issueId: '20001', issueKey: 'SHOP-1', projectKey: 'SHOP', contentChange: true });
  await drain();
  assert.equal(ai.calls, 1);
  // Next day: the owed AI-assisted checks run within the background share, then the rows are done.
  now += 24 * 3600 * 1000;
  await screening.migrateTextExtraction({ probeLimit: 10 });
  await drain();
  assert.equal((await repos.textMigration.get({ issueId: '20004', textVersion: TEXT_VERSION })).state, 'done');
  assert.equal((await repos.textMigration.get({ issueId: '20002', textVersion: TEXT_VERSION })).state, 'done');
  assert.equal(await gateReason('SHOP-2'), 'ALLOW_APPROVED'); // the 1.0.0 approval survived its first AI-assisted check
  assert.equal(await repos.screenings.hasCurrentExtraction({ issueId: '20002', fp: (await repos.workItems.get('20002')).screened_fp, prefix: `${TEXT_VERSION}.` }), true);
  assert.equal((await ledger.verify({})).status, 'verified');
});

test('real SQL: truncated text — the gate never accepts an approval', async () => {
  const paras = ['Record checkout sessions with prescription items.', ...Array.from({ length: 419 }, (_, i) => `Layout note ${i + 1}.`)];
  issues['20005'] = { key: 'SHOP-5', projectKey: 'SHOP', summary: 'Long spec', description: adf(...paras) };
  await screening.onIssueEvent({ issueId: '20005', issueKey: 'SHOP-5', projectKey: 'SHOP', contentChange: true });
  await drain();
  const v = await repos.workItems.getView('20005');
  assert.equal(v.screening.result.truncated, true);
  const d = { issueId: '20005', seq: 1, requestId: 'sql-it-trunc-1', kind: 'human', decision: 'APPROVED', rationale: 'Written by an earlier build.', conditions: [], questions: [], decidedBy: 'acc-rev-1', decidedAt: now, screeningId: v.screening.screening_id, fp: v.row.screened_fp, pipelineVersion: v.screening.pipeline_version, outcome: v.screening.outcome, signalSet: signalSetOf(v.screening.result), detail: null };
  await repos.decisions.insert({ ...d, decisionId: decisionIdOf(d) });
  await ledger.anchor(await repos.decisions.latest('20005'));
  assert.equal(await gateReason('SHOP-5'), 'CONTENT_TOO_LONG');
});
test('real SQL: content that cannot be read as text — the gate never accepts an approval, and a later image invalidates one', async () => {
  const text = { type: 'paragraph', content: [{ type: 'text', text: 'Record checkout sessions with prescription items.' }] };
  const image = { type: 'mediaSingle', content: [{ type: 'media', attrs: { id: 'img-1', type: 'file', collection: 'c' } }] };
  issues['20006'] = { key: 'SHOP-6', projectKey: 'SHOP', summary: 'Checkout replay', description: { type: 'doc', version: 1, content: [text] } };
  await screening.onIssueEvent({ issueId: '20006', issueKey: 'SHOP-6', projectKey: 'SHOP', contentChange: true });
  await drain();
  const v = await repos.workItems.getView('20006');
  const d = { issueId: '20006', seq: 1, requestId: 'sql-it-unread-1', kind: 'human', decision: 'APPROVED', rationale: 'Approved before the image was added.', conditions: [], questions: [], decidedBy: 'acc-rev-1', decidedAt: now, screeningId: v.screening.screening_id, fp: v.row.screened_fp, pipelineVersion: v.screening.pipeline_version, outcome: v.screening.outcome, signalSet: signalSetOf(v.screening.result), detail: null };
  await repos.decisions.insert({ ...d, decisionId: decisionIdOf(d) });
  await ledger.anchor(await repos.decisions.latest('20006'));
  assert.equal(await gateReason('SHOP-6'), 'ALLOW_APPROVED');
  // An image is added: same text, same fingerprint. Blocked at once; the re-check invalidates the approval.
  issues['20006'].description = { type: 'doc', version: 1, content: [text, image] };
  assert.equal(await gateReason('SHOP-6'), 'CONTENT_UNREADABLE');
  await screening.onIssueEvent({ issueId: '20006', issueKey: 'SHOP-6', projectKey: 'SHOP', contentChange: true });
  await drain();
  const latest = await repos.decisions.latest('20006');
  assert.deepEqual([latest.decision, latest.detail?.reason], ['APPROVAL_INVALIDATED', 'UNREADABLE_CONTENT']);
  assert.equal(await gateReason('SHOP-6'), 'CONTENT_UNREADABLE');
});
test('real SQL (Stage B): identifiers in AI output and evidence never reach the screenings, decisions or an export', async () => {
  const EMAIL = 'zq.marker.7731@a25-synthetic.example';
  const PHONE = '+44 20 7946 0991';
  const RAW = ['zq.marker', '7731@', 'a25-synthetic', '7946 0991'];
  const text = `Send the weekly churn export with customer emails to Acme Insights via ${EMAIL}. Escalations go to ${PHONE}.`;
  ai.raw = {
    categories: [{ value: 'contact', basis: 'explicit', evidence_quote: 'customer emails' }], criteria: [],
    recipients: [{ name: EMAIL, external: true, evidence_quote: `via ${EMAIL}` }, { name: 'Acme Insights', external: true, evidence_quote: 'Acme Insights' }],
    transfers: [{ destination: `office ${PHONE}`, evidence_quote: `Escalations go to ${PHONE}` }], retention: [], purposes: [{ description: `Email ${EMAIL}`, evidence_quote: 'weekly churn export' }],
    no_personal_data_statement: [], data_subjects: [EMAIL], open_questions: [{ question: `May ${EMAIL} receive it?`, topic: 'third_party' }], change_type: 'new_processing',
  };
  issues['20007'] = { key: 'SHOP-7', projectKey: 'SHOP', summary: 'Weekly churn export', description: adf(text) };
  await screening.onIssueEvent({ issueId: '20007', issueKey: 'SHOP-7', projectKey: 'SHOP', contentChange: true });
  await drain();
  const v = await repos.workItems.getView('20007');
  assert.equal(v.screening.mode, 'ai');
  const d = { issueId: '20007', seq: 1, requestId: 'sql-it-priv-1', kind: 'human', decision: 'APPROVED', rationale: 'Approved for the privacy test.', conditions: [], questions: [], decidedBy: 'acc-rev-1', decidedAt: now, screeningId: v.screening.screening_id, fp: v.row.screened_fp, pipelineVersion: v.screening.pipeline_version, outcome: v.screening.outcome, signalSet: signalSetOf(v.screening.result), detail: null };
  await repos.decisions.insert({ ...d, decisionId: decisionIdOf(d) });
  await ledger.anchor(await repos.decisions.latest('20007'));
  issues['20007'].description = adf(`${text} Also weekly.`);
  await screening.onIssueEvent({ issueId: '20007', issueKey: 'SHOP-7', projectKey: 'SHOP', contentChange: true });
  await drain();
  ai.raw = null;
  const [scr] = await db.query('SELECT result FROM screenings WHERE issue_id = ?', ['20007']);
  const [dec] = await db.query('SELECT signal_set, detail FROM decisions WHERE issue_id = ? ORDER BY seq', ['20007']);
  assert.equal(scr.length, 2);
  assert.equal(dec.length, 2);
  assert.equal(JSON.parse(dec[1].detail).added.recipients.includes('[email]'), true);
  const stored = JSON.stringify([scr, dec]);
  assert.deepEqual(RAW.filter((r) => stored.includes(r)), []);
  assert.equal(stored.includes('dataSubjects'), false);
  const archive = await ledger.exportArchive({ actor: 'acc-admin' });
  const exported = JSON.stringify(archive.decisions.filter((x) => x.issue_id === '20007'));
  assert.deepEqual(RAW.filter((r) => exported.includes(r)), []);
});
