// Stage C: a decision record of MORE THAN 5,000 signed records, on real SQL (TiDB, the engine Forge
// SQL runs on), through the REAL repositories and ledger service, with Forge SQL's documented
// 1 MiB request / 4 MiB response limits enforced by the shim (test/sql/forge-sql-shim.mjs).
//
// The history mixes everything verification must handle: a legacy v2 (HMAC) prefix, v3 Ed25519
// records signed by a PREVIOUS key, an endorsed key rotation, and v3 records signed by the current
// key. Records and decisions carry conditions, so a single unpaged SELECT would exceed 4 MiB.
// Checks: key setup attests the real head, whole-ledger verification, export (including a decision
// anchored during the export), the offline CLI on the exported file (real child process, real exit
// codes), and restore into an empty store with its post-verification.
//
// Run (local TiDB, e.g. `docker run -d -p 127.0.0.1:4000:4000 pingcap/tidb:v8.5.1`):
//   A25_TIDB_URL=mysql://root@127.0.0.1:4000/a25_it_large node --import ./test/sql/register.mjs --test test/sql/large-chain.sql-integration.mjs
// (A25_MYSQL2_FROM may point at a package.json whose node_modules has mysql2.) Synthetic data only;
// the database named in A25_TIDB_URL is dropped and recreated.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MIGRATIONS } from '../../src/backend/db/schema.js';
import * as repos from '../../src/backend/repositories/sql-repositories.js';
import { PAGE } from '../../src/backend/repositories/sql-repositories.js';
import sql, { end, stats, LIMITS } from '../sql/forge-sql-shim.mjs';
import { createLedgerService } from '../../src/backend/services/ledger.js';
import { settingsFromEnv } from '../../src/backend/lib/config.js';
import { loadSigner, registerKey, buildRecordV3, genesis, fingerprintOf, verifyArchive } from '../../src/core/ledger.js';
import { buildRecord } from '../../src/core/chain-core.js';
import { decisionIdOf } from '../../src/core/review.js';
import { newRecordKey } from '../world.mjs';

const url = new URL(process.env.A25_TIDB_URL ?? 'mysql://root@127.0.0.1:4000/a25_it_large');
const dbName = url.pathname.slice(1);
const require = createRequire(process.env.A25_MYSQL2_FROM ?? import.meta.url);
const mysql = require('mysql2/promise');
const admin = await mysql.createConnection({ host: url.hostname, port: Number(url.port || 4000), user: url.username || 'root', password: url.password || '' });
await admin.query(`DROP DATABASE IF EXISTS \`${dbName}\``);
await admin.query(`CREATE DATABASE \`${dbName}\``);
await admin.end();
after(() => end());
const db = await mysql.createConnection({ uri: url.href });
for (const [, ddl] of MIGRATIONS) await db.query(ddl);
after(() => db.end());

const N = 5300; // > 5,000: the old cap
const LEGACY = 4; // v2 (HMAC) records at the start
const ROTATE_AT = 2650; // records after this are signed by the current key
const SITE = 'site-large-chain';
const HMAC = 'legacy-hmac-key-0123456789abcdef-large';
const KEY_A = newRecordKey(); // previous key (synthetic, generated per run)
const KEY_B = newRecordKey(); // current key
const A = loadSigner(KEY_A);
const B = loadSigner(KEY_B);
const AT = '2026-12-01T00:00:00.000Z';
let now = 1_800_000_000_000;
const clock = () => now;
const silent = { info() {}, warn() {}, error() {} };
const settings = settingsFromEnv({ A25_RECORD_SIGNING_KEY: KEY_B, A25_RECORD_SIGNING_KEY_PREVIOUS: KEY_A, A25_SIGNING_KEY: HMAC });
const ledgerOver = (r = repos) => createLedgerService({ repos: r, log: silent, clock, settings, siteId: SITE, rescreen: async () => undefined });
const CONDITIONS = ['Mask card numbers and email addresses in every exported report before it leaves the analytics workspace. '.repeat(3).slice(0, 300), 'Delete raw session recordings after thirty days and keep only aggregated funnel metrics; review the vendor DPA every year. '.repeat(3).slice(0, 300)];

// Three decisions per work item, so the page boundaries (200, 1,000, 5,000) fall INSIDE a work item:
// a keyset that skipped the rest of a work item's decisions after a page boundary would lose rows.
function decisionRow(i) {
  const d = {
    issue_id: String(100000 + Math.ceil(i / 3)), seq: ((i - 1) % 3) + 1, request_id: `large-${i}`, kind: 'human', decision: 'APPROVED_WITH_CONDITIONS',
    rationale: `Synthetic decision ${i}: proportionate for checkout analytics once card data and email addresses are masked, retention is limited and the vendor agreement covers the transfer. `.repeat(4).slice(0, 600),
    conditions: CONDITIONS, questions: [], decided_by: 'acc-large-reviewer', decided_at: 1_790_000_000_000 + i, screening_id: 'a'.repeat(64), fp: 'b'.repeat(64),
    pipeline_version: 't2.r1.1.0.f2.noai', outcome: 'REVIEW_REQUIRED', signal_set: { outcome: 'REVIEW_REQUIRED', categories: ['contact', 'financial'], criteria: [], recipients: ['acme insights'], transfers: [] }, detail: null,
  };
  d.decision_id = decisionIdOf({ issueId: d.issue_id, seq: d.seq, kind: d.kind, decision: d.decision, rationale: d.rationale, conditions: d.conditions, questions: d.questions, decidedBy: d.decided_by, decidedAt: d.decided_at, screeningId: d.screening_id, fp: d.fp, pipelineVersion: d.pipeline_version, outcome: d.outcome });
  return d;
}
const rows = [];
const records = [];
{
  let prev = genesis(SITE);
  for (let i = 1; i <= N; i++) {
    const d = decisionRow(i);
    const base = { siteId: SITE, seq: i, prevHash: prev, decisionId: d.decision_id, state: d.decision, conditions: d.conditions, decidedBy: d.decided_by, decidedAt: new Date(d.decided_at).toISOString() };
    const r = i <= LEGACY ? buildRecord(HMAC, { ...base, issueKey: d.issue_id }) : buildRecordV3(i <= ROTATE_AT ? A : B, { ...base, issueId: d.issue_id });
    rows.push(d);
    records.push(r);
    prev = r.hash;
  }
}
const batches = async (write, list) => {
  for (let i = 0; i < list.length; i += 50) await write(list.slice(i, i + 50));
};
await batches(repos.restoreWrites.decisions, rows);
await batches(repos.restoreWrites.chainRecords, records);
await repos.recordKeys.insert(registerKey(A, { siteId: SITE, at: AT })); // A was the current key when it signed
const RECORD_BYTES = Buffer.byteLength(JSON.stringify(records.at(-1)));
const ROW_BYTES = Buffer.byteLength(JSON.stringify(rows.at(-1)));

test('large chain: the fixture really is beyond the old cap and beyond one Forge SQL response', async () => {
  const [[c]] = await db.query('SELECT COUNT(*) AS n FROM chain');
  assert.equal(Number(c.n), N);
  assert.ok(N > 5000);
  assert.ok(N * RECORD_BYTES > LIMITS.responseBytes, `${N} × ${RECORD_BYTES} bytes`);
  // An unpaged full read is refused, as Forge SQL would refuse it.
  await assert.rejects(sql.prepare('SELECT seq, record FROM chain ORDER BY seq ASC').bindParams().execute(), (e) => e.code === 'RESPONSE_TOO_LARGE');
  await assert.rejects(sql.prepare('SELECT * FROM decisions ORDER BY issue_id ASC, seq ASC').bindParams().execute(), (e) => e.code === 'RESPONSE_TOO_LARGE');
});

test('large chain: every full read returns the whole history, page by page, each page under 4 MiB', async () => {
  stats.maxResponseBytes = 0;
  stats.selects.length = 0;
  const all = await repos.chain.all();
  assert.equal(all.length, N);
  assert.deepEqual([all[0].seq, all.at(-1).seq, all.at(-1).hash], [1, N, records.at(-1).hash]);
  assert.equal((await repos.exportReads.chain()).length, N);
  const decisions = await repos.exportReads.decisions();
  assert.equal(decisions.length, N);
  // (issue_id, seq) order is the order of the unpaged query; every (work item, seq) exactly once.
  const key = (d) => `${d.issue_id}#${d.seq}`;
  assert.deepEqual(decisions.map(key), rows.map(key).sort((a, b) => a.localeCompare(b, 'en', { numeric: false })));
  assert.equal(new Set(decisions.map(key)).size, N);
  // Read in several pages (byte-budgeted), not one query.
  const pages = (prefix) => stats.selects.filter((t) => t.startsWith(prefix)).length;
  assert.ok(pages('SELECT * FROM decisions WHERE') >= 2, `decision pages: ${pages('SELECT * FROM decisions')}`);
  assert.ok(pages('SELECT seq, record FROM chain WHERE') >= 3, `chain pages: ${pages('SELECT seq, record FROM chain')}`);
  assert.ok(PAGE.responseBytes < LIMITS.responseBytes && PAGE.storedBytes * 2 <= PAGE.responseBytes);
  const present = await repos.restoreReads.present();
  assert.deepEqual([present.decisions.size, present.chain.size], [N, N]);
  assert.ok(stats.maxResponseBytes < LIMITS.responseBytes / 2, `largest page ${stats.maxResponseBytes} bytes (row ${ROW_BYTES}, record ${RECORD_BYTES})`);
});

test('large chain: key setup records the rotation and attests the REAL head; the whole ledger verifies', async () => {
  const ledger = ledgerOver();
  await ledger.ensureKeys();
  const cps = await repos.checkpoints.all();
  const att = cps.filter((c) => c.purpose === 'attestation');
  assert.deepEqual(att.map((c) => [c.seq, c.kid]), [[N, B.kid]]); // not 5,000
  const t = await ledger.trust();
  assert.equal(t.keys.get(A.kid)?.how, 'anchor'); // A is in the environment as the previous key
  assert.ok(t.successions.some((s) => s.fromKid === A.kid && s.toKid === B.kid && s.fromSig));
  const v = await ledger.verify({ record: true, actor: 'acc-admin' });
  assert.deepEqual([v.status, v.chainLength, v.head, v.decisionsChecked, v.errors], ['verified', N, N, N, []]);
});

let archive;
let lateRow;
test('large chain: export includes every record; a decision anchored during the export is left for the next one', async () => {
  // A decision written and anchored AFTER the export read the chain (seq N + 1, beyond the old cap).
  lateRow = decisionRow(N + 1);
  const late = { ...repos, exportReads: { ...repos.exportReads, chain: async () => {
    const snapshot = await repos.exportReads.chain();
    await repos.restoreWrites.decisions([lateRow]);
    now += 1;
    const a = await ledgerOver().anchor(lateRow);
    assert.equal(a.anchored, true);
    return snapshot;
  } } };
  archive = await ledgerOver(late).exportArchive({ actor: 'acc-admin' });
  assert.deepEqual([archive.records.length, archive.head.seq, archive.counts.decisions], [N, N, N]);
  assert.equal(archive.decisions.some((d) => d.decision_id === lateRow.decision_id), false); // not "pending": it has a record
  const r = verifyArchive(archive, { siteId: SITE, anchors: [{ publicKey: B.publicKeyB64 }], decisionIdOf });
  assert.deepEqual([r.status, r.pending, r.legacy.verifiedBy, r.errors], ['complete', 0, 'checkpoint', []]);
});

test('large chain: the offline CLI verifies the exported file (child process, real exit codes)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'a25-large-'));
  const file = join(dir, 'archive.json');
  writeFileSync(file, JSON.stringify(archive));
  const cli = fileURLToPath(new URL('../../scripts/verify-archive.mjs', import.meta.url));
  const run = (...args) => spawnSync(process.execPath, [cli, file, ...args], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  const ok = run('--fingerprint', fingerprintOf(B.publicKeyB64), '--site', SITE);
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  assert.match(ok.stdout, /^RESULT: VALID and complete$/m);
  assert.match(ok.stdout, new RegExp(`^COMPLETE AS OF EXPORT — HEAD SEQ ${N} `, 'm'));
  assert.match(ok.stdout, /Legacy \(HMAC\) records: 4, verified by checkpoint/);
  assert.match(ok.stdout, new RegExp(`Key ${A.kid}: trusted \\(succession, handover co-signed\\)`));
  // Pinning the PREVIOUS key does not make the newer key trusted (trust only runs backwards).
  const prev = run('--fingerprint', fingerprintOf(A.publicKeyB64), '--site', SITE);
  assert.equal(prev.status, 1, prev.stdout);
  assert.match(prev.stdout, /not signed by a trusted key/);
  assert.equal(run('--fingerprint', fingerprintOf(B.publicKeyB64)).status, 3); // site not checked
  assert.equal(run('--fingerprint', fingerprintOf(B.publicKeyB64), '--site', 'another-site').status, 1);
});

test('large chain: restore into an empty store reproduces the history exactly (no false mismatch)', async () => {
  for (const t of ['decisions', 'chain', 'checkpoints', 'record_keys', 'key_successions', 'assignments', 'settings_events', 'recovery_sessions', 'ledger_events']) await db.query(`DELETE FROM ${t}`);
  const ledger = ledgerOver();
  const archiveRoundTrip = JSON.parse(JSON.stringify(archive));
  const begin = await ledger.beginRestore({ actor: 'acc-admin', archive: archiveRoundTrip });
  assert.equal(begin.report.status, 'complete', begin.report.errors.join('; '));
  const result = await ledger.confirmRestore({ actor: 'acc-admin', token: begin.token, archive: archiveRoundTrip });
  assert.deepEqual([result.outcome, result.counts.records, result.counts.decisions], ['restored_verified', N, N]);
  const [[c]] = await db.query('SELECT COUNT(*) AS n, MAX(seq) AS head FROM chain');
  assert.deepEqual([Number(c.n), Number(c.head)], [N, N]);
  const v = await ledgerOver().verify();
  assert.deepEqual([v.status, v.chainLength, v.head], ['verified', N, N]);
});
