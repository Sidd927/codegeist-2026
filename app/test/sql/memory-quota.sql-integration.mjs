// Stage C (review round 2, blocking): every full read stays within Forge SQL's 16 MiB per-query
// MEMORY limit, not only its 4 MiB response limit, for the largest rows Article25 accepts.
// The shim (test/sql/forge-sql-shim.mjs) sets tidb_mem_quota_query = 16 MiB and max_execution_time
// = 5 s on every connection, and refuses requests > 1 MiB and responses > 4 MiB. Run it twice: with
// the text protocol, and with server-side prepared statements (A25_SQL_PREPARED=1).
//
// The history (5,300 records, a legacy v2 prefix) holds long CONTIGUOUS runs of maximal rows, the
// shape that made the round-2 size scan fail (cancelled from ~300–400 such rows per query):
//   control characters (10 conditions × 300 ×U+0001, rationale 2,000 ×U+0001: ~18.5 KB records),
//   CJK (10 × 300 漢), ASCII maxima, ten 200-character conditions, and typical rows in between,
//   plus single maximal rows scattered through typical ones (uneven distribution).
//
// Run (local TiDB v8.5.1):
//   A25_TIDB_URL=mysql://root@127.0.0.1:4000/a25_it_mem node --import ./test/sql/register.mjs --test test/sql/memory-quota.sql-integration.mjs
//   A25_SQL_PREPARED=1 A25_TIDB_URL=mysql://root@127.0.0.1:4000/a25_it_mem_ps node --import ./test/sql/register.mjs --test test/sql/memory-quota.sql-integration.mjs
// Synthetic data only; the database named in A25_TIDB_URL is dropped and recreated.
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
import { RowTooLargeError } from '../../src/backend/repositories/sql-repositories.js';
import shimSql, { end, stats, LIMITS, PREPARED, withQueryMemoryQuota, faults } from '../sql/forge-sql-shim.mjs';
import { createLedgerService } from '../../src/backend/services/ledger.js';
import { settingsFromEnv } from '../../src/backend/lib/config.js';
import { loadSigner, buildRecordV3, genesis, fingerprintOf, verifyArchive } from '../../src/core/ledger.js';
import { buildRecord } from '../../src/core/chain-core.js';
import { decisionIdOf } from '../../src/core/review.js';
import { newRecordKey } from '../world.mjs';

const url = new URL(process.env.A25_TIDB_URL ?? 'mysql://root@127.0.0.1:4000/a25_it_mem');
const dbName = url.pathname.slice(1);
const require = createRequire(process.env.A25_MYSQL2_FROM ?? import.meta.url);
const mysql = require('mysql2/promise');
const admin = await mysql.createConnection({ host: url.hostname, port: Number(url.port || 4000), user: url.username || 'root', password: url.password || '' });
await admin.query(`DROP DATABASE IF EXISTS \`${dbName}\``);
await admin.query(`CREATE DATABASE \`${dbName}\``);
await admin.end();
after(() => end());
const db = await mysql.createConnection({ uri: url.href }); // fixture writes only (no quota)
for (const [, ddl] of MIGRATIONS) await db.query(ddl);
after(() => db.end());

const N = 5300;
const LEGACY = 4;
const SITE = 'site-memory-quota';
const HMAC = 'legacy-hmac-key-memory-quota-0123456789';
const KEY = newRecordKey();
const S = loadSigner(KEY);
let now = 1_800_000_000_000;
const clock = () => now;
const settings = settingsFromEnv({ A25_RECORD_SIGNING_KEY: KEY, A25_SIGNING_KEY: HMAC });
const ledger = () => createLedgerService({ repos, log: { info() {}, warn() {}, error() {} }, clock, settings, siteId: SITE, rescreen: async () => undefined });
const fill = (ch, n) => ch.repeat(n);
// Shapes, by seq.
const SHAPES = [
  { name: 'control', from: 2001, to: 2400, cond: () => Array.from({ length: 10 }, () => fill('\u0001', 300)), rationale: () => fill('\u0001', 2000) },
  { name: 'cjk', from: 2401, to: 2800, cond: () => Array.from({ length: 10 }, () => fill('漢', 300)), rationale: () => fill('漢', 2000) },
  { name: 'ascii-max', from: 2801, to: 3200, cond: () => Array.from({ length: 10 }, (_, i) => `${i}${fill('a', 299)}`), rationale: () => fill('r', 2000) },
  { name: 'ten-200', from: 3201, to: 3600, cond: () => Array.from({ length: 10 }, (_, i) => `${i}${fill('m', 199)}`), rationale: () => fill('r', 1200) },
];
const shapeOf = (i) => SHAPES.find((x) => i >= x.from && i <= x.to) ?? (i % 97 === 0 ? SHAPES[0] : i % 89 === 0 ? SHAPES[1] : null);
const typical = { cond: () => ['Mask card numbers in exports', 'Delete raw recordings after 30 days'], rationale: () => 'Proportionate for checkout analytics once masking is in place.' };
const rows = [];
const records = [];
{
  let prev = genesis(SITE);
  for (let i = 1; i <= N; i++) {
    const sh = shapeOf(i) ?? typical;
    const d = {
      issue_id: String(700000 + Math.ceil(i / 2)), seq: ((i - 1) % 2) + 1, request_id: `mem-${i}`, kind: 'human', decision: 'APPROVED_WITH_CONDITIONS',
      rationale: sh.rationale(), conditions: sh.cond(), questions: [], decided_by: 'acc-mem-reviewer', decided_at: 1_790_000_000_000 + i,
      screening_id: 'a'.repeat(64), fp: 'b'.repeat(64), pipeline_version: 't2.r1.1.0.f2.noai', outcome: 'REVIEW_REQUIRED',
      signal_set: { outcome: 'REVIEW_REQUIRED', categories: ['contact'], criteria: [], recipients: [], transfers: [] }, detail: null,
    };
    d.decision_id = decisionIdOf({ issueId: d.issue_id, seq: d.seq, kind: d.kind, decision: d.decision, rationale: d.rationale, conditions: d.conditions, questions: d.questions, decidedBy: d.decided_by, decidedAt: d.decided_at, screeningId: d.screening_id, fp: d.fp, pipelineVersion: d.pipeline_version, outcome: d.outcome });
    const base = { siteId: SITE, seq: i, prevHash: prev, decisionId: d.decision_id, state: d.decision, conditions: d.conditions, decidedBy: d.decided_by, decidedAt: new Date(d.decided_at).toISOString() };
    const r = i <= LEGACY ? buildRecord(HMAC, { ...base, issueKey: d.issue_id }) : buildRecordV3(S, { ...base, issueId: d.issue_id });
    rows.push(d);
    records.push(r);
    prev = r.hash;
  }
}
// Fixture writes bypass the shim (and its quota): they are setup, not the code under test.
const COLS = '(issue_id, seq, decision_id, request_id, kind, decision, rationale, conditions, questions, decided_by, decided_at, screening_id, fp, pipeline_version, outcome, signal_set, detail)';
for (let i = 0; i < N; i += 100) {
  await db.query(`INSERT INTO decisions ${COLS} VALUES ?`, [rows.slice(i, i + 100).map((d) => [d.issue_id, d.seq, d.decision_id, d.request_id, d.kind, d.decision, d.rationale, JSON.stringify(d.conditions), '[]', d.decided_by, d.decided_at, d.screening_id, d.fp, d.pipeline_version, d.outcome, JSON.stringify(d.signal_set), null])]);
  await db.query('INSERT INTO chain (seq, decision_id, record, record_hash, created_at) VALUES ?', [records.slice(i, i + 100).map((r) => [r.seq, r.decisionId, JSON.stringify(r), r.hash, 0])]);
}

test(`memory (${PREPARED ? 'prepared statements' : 'text protocol'}): the fixture really breaks the quota for row-reading queries, and the quota is on`, async () => {
  const quota = await mysql.createConnection({ uri: url.href });
  try {
    await quota.query('SET SESSION tidb_mem_quota_query = 16777216');
    // The round-2 size scan over the control-character run, a size scan of decisions, and a
    // 5,000-row read of decisions (the old cap): all cancelled. (A plain keyset read of the same chain
    // rows can pass, because TiDB streams it; query memory depends on the plan, not on the row count,
    // which is why pages are chosen by stored bytes, never by a row count.)
    await assert.rejects(quota.query('SELECT seq, LENGTH(record) AS n FROM chain WHERE seq > 2000 ORDER BY seq ASC LIMIT 3000'), /memory/i);
    await assert.rejects(quota.query('SELECT issue_id, seq, LENGTH(rationale) + LENGTH(conditions) AS n FROM decisions WHERE issue_id >= ? ORDER BY issue_id ASC, seq ASC LIMIT 3000', [String(700000 + 1000)]), /memory/i);
    await assert.rejects(quota.query('SELECT * FROM decisions ORDER BY issue_id ASC, seq ASC LIMIT 5000'), /memory/i);
  } finally {
    await quota.end();
  }
  const [[q]] = await db.query("SELECT @@global.tidb_mem_quota_query AS g");
  assert.ok(Number(q.g) > 16 * 1024 * 1024, 'the global default is larger; the shim sets the Forge quota per session');
  assert.equal(LIMITS.queryMemoryBytes, 16 * 1024 * 1024);
  // Every statement the repositories run goes through a session with the Forge quota.
  const { rows: [s] } = await shimSql.prepare('SELECT @@session.tidb_mem_quota_query AS q, @@session.max_execution_time AS t').bindParams().execute();
  assert.deepEqual([Number(s.q), Number(s.t)], [16 * 1024 * 1024, 5000]);
});

test('memory: chain.all and exportReads.decisions read every row, in order, once, within all limits', async (t) => {
  stats.maxResponseBytes = 0;
  stats.selects.length = 0;
  stats.refused = 0;
  const t0 = Date.now();
  const chain = await repos.chain.all();
  const chainMs = Date.now() - t0;
  const chainSelects = stats.selects.length;
  assert.equal(chain.length, N);
  for (let i = 0; i < N; i++) assert.equal(chain[i].seq, i + 1, `chain position ${i}`);
  assert.equal(chain.at(-1).hash, records.at(-1).hash);
  const decisions = await repos.exportReads.decisions();
  assert.equal(decisions.length, N);
  const key = (d) => `${d.issue_id}#${d.seq}`;
  assert.deepEqual(decisions.map(key), rows.map(key).sort());
  assert.equal(new Set(decisions.map(key)).size, N);
  // Text survives exactly.
  assert.equal(decisions.find((d) => d.issue_id === String(700000 + 1001)).rationale, rows[2000].rationale);
  assert.ok(stats.maxResponseBytes < LIMITS.responseBytes, `largest response ${stats.maxResponseBytes}`);
  // Query count stays proportionate: about one size step and one read per ~1,000 typical rows, more
  // for the maximal runs. (Recorded, so a regression to row-by-row reading is visible.)
  const reads = stats.selects.length;
  t.diagnostic(`chain.all: ${chainSelects} SELECTs, ${chainMs} ms; both reads: ${reads} SELECTs, ${Date.now() - t0} ms; largest response ${stats.maxResponseBytes} bytes`);
  assert.ok(reads < 400, `${reads} SELECTs for 2 × ${N} rows`);
  assert.equal(stats.refused, 0, 'no statement was cancelled by the memory quota');
});

test('memory: headroom: the same full reads also pass with a quarter of the quota (4 MiB per query)', async () => {
  // TiDB's memory use for one query varies from run to run (a 1,000-row size scan was cancelled in 9
  // of 10 runs), so the reads must not sit near the limit. Measured with EXPLAIN ANALYZE on this
  // fixture: keys-only window ~13 KB, bucket aggregate ~50 KB (chain) and ~290 KB (decisions), a page
  // ~1 MB; grouping by the bare key instead costs ~13 MB.
  stats.refused = 0;
  await withQueryMemoryQuota(4 * 1024 * 1024, async () => {
    assert.equal((await repos.chain.all()).length, N);
    assert.equal((await repos.exportReads.decisions()).length, N);
  });
  // Not one statement refused (the smaller-window retry is a fallback, not the normal path).
  assert.equal(stats.refused, 0);
});
test('memory: fallbacks: with the quota cut to 256 KiB (normal pages are refused), every row still comes back once, in order', async () => {
  // Stands in for an engine that counts more memory than measured here: refused pages are retried
  // as single buckets, refused buckets row by row, refused size queries over smaller windows.
  stats.refused = 0;
  await withQueryMemoryQuota(256 * 1024, async () => {
    const chain = await repos.chain.all();
    assert.deepEqual(chain.map((r) => r.seq), Array.from({ length: N }, (_, i) => i + 1));
    const key = (d) => `${d.issue_id}#${d.seq}`;
    assert.deepEqual((await repos.exportReads.decisions()).map(key), rows.map(key).sort());
  });
  assert.ok(stats.refused > 0, 'the fallbacks were exercised');
});
test('memory: a range read stops at a captured head, and concurrent appends cause no gaps or duplicates', async () => {
  const head = (await repos.chain.head()).seq;
  const writer = mysql.createConnection({ uri: url.href });
  const appended = (async () => {
    const c = await writer;
    let prev = records.at(-1).hash;
    for (let k = 1; k <= 30; k++) {
      const seq = N + k;
      const r = buildRecordV3(S, { siteId: SITE, seq, prevHash: prev, decisionId: String(seq).padStart(64, '0'), issueId: '1', state: 'APPROVED', conditions: [], decidedBy: 'x', decidedAt: new Date(0).toISOString() });
      prev = r.hash;
      await c.query('INSERT INTO chain (seq, decision_id, record, record_hash, created_at) VALUES (?, ?, ?, ?, 0)', [seq, r.decisionId, JSON.stringify(r), r.hash]);
    }
    await c.end();
  })();
  let read;
  try {
    read = await repos.chain.all({ upToSeq: Number(head) });
  } finally {
    await appended; // never leave the writer connection open (it would keep the run alive)
  }
  assert.equal(read.length, Number(head));
  read.forEach((r, i) => assert.equal(r.seq, i + 1));
  const after = await repos.chain.all({ afterSeq: Number(head) });
  assert.deepEqual(after.map((r) => r.seq), Array.from({ length: 30 }, (_, k) => N + k + 1));
  await db.query('DELETE FROM chain WHERE seq > ?', [N]);
});

test('memory: a single row too large for one response is reported by its key, never skipped', async () => {
  // Seq N + 1 shares its bucket (seq DIV 16) with earlier rows: the bucket is read row by row.
  // Seq 5312 starts a bucket of its own: the one-row page fails. Both name the exact row.
  const big = (seq) => JSON.stringify({ v: 3, siteId: SITE, seq, conditions: [fill('x', 5 * 1024 * 1024)] });
  for (const seq of [N + 1, 5312]) {
    assert.equal(Math.floor(5312 / 16) * 16, 5312);
    await db.query('INSERT INTO chain (seq, decision_id, record, record_hash, created_at) VALUES (?, ?, ?, ?, 0)', [seq, seq.toString(16).padStart(64, 'f'), big(seq), 'e'.repeat(64)]);
    try {
      await assert.rejects(repos.chain.all(), (e) => e instanceof RowTooLargeError && e.code === 'ROW_TOO_LARGE' && e.table === 'chain' && e.key[0] === seq);
    } finally {
      await db.query('DELETE FROM chain WHERE seq > ?', [N]);
    }
  }
  assert.equal((await repos.chain.all()).length, N);
  // A decision (two-column key; conditions is MEDIUMTEXT): issue 700001 already has seq 1 and 2 in the same bucket.
  const d = rows[0];
  await db.query(`INSERT INTO decisions ${COLS} VALUES (?)`, [[d.issue_id, 3, 'd'.repeat(64), 'mem-big', d.kind, d.decision, 'r', JSON.stringify([fill('x', 5 * 1024 * 1024)]), '[]', d.decided_by, d.decided_at, d.screening_id, d.fp, d.pipeline_version, d.outcome, JSON.stringify(d.signal_set), null]]);
  try {
    await assert.rejects(repos.exportReads.decisions(), (e) => e instanceof RowTooLargeError && e.table === 'decisions' && e.key[0] === d.issue_id && e.key[1] === 3);
  } finally {
    await db.query("DELETE FROM decisions WHERE request_id = 'mem-big'");
  }
  assert.equal((await repos.exportReads.decisions()).length, N);
  // A failure that is not a refusal (a dropped connection) is reported as itself, never as a row too large.
  await db.query('INSERT INTO chain (seq, decision_id, record, record_hash, created_at) VALUES (?, ?, ?, ?, 0)', [N + 1, 'f'.repeat(64), big(N + 1), 'e'.repeat(64)]);
  faults.inject = (text) => (/FROM chain WHERE seq = \?/.test(text) ? Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' }) : null);
  try {
    await assert.rejects(repos.chain.all(), (e) => !(e instanceof RowTooLargeError) && e.code === 'ECONNRESET');
  } finally {
    faults.inject = null;
    await db.query('DELETE FROM chain WHERE seq > ?', [N]);
  }
});
let archive;
test('memory: ensureKeys attests the legacy prefix once (a cheap legacy check afterwards), verify, export', async () => {
  stats.selects.length = 0;
  await ledger().ensureKeys();
  const att = (await repos.checkpoints.all()).filter((c) => c.purpose === 'attestation');
  assert.deepEqual(att.map((c) => c.seq), [N]);
  const fullReads = () => stats.selects.filter((t) => t.startsWith('SELECT seq, record FROM chain')).length;
  const first = fullReads();
  assert.ok(first > 0);
  await ledger().ensureKeys(); // a new invocation: the attestation already covers every legacy record
  assert.equal(fullReads(), first, 'no second whole-chain read');
  // The legacy check over the whole maximal history: one aggregate row under the quota; it sees a v2
  // field in either position and never a v2-looking string inside a value.
  assert.equal(await repos.chain.lastLegacySeq({ afterSeq: 0 }), LEGACY);
  assert.equal(await repos.chain.lastLegacySeq({ afterSeq: LEGACY }), null);
  for (const [seq, text] of [[N + 1, JSON.stringify({ seq: N + 1, x: 1, v: 2 })], [N + 2, JSON.stringify({ v: 3, conditions: ['"v":2,', '"v":2}'] })]]) {
    await db.query('INSERT INTO chain (seq, decision_id, record, record_hash, created_at) VALUES (?, ?, ?, ?, 0)', [seq, String(seq).padStart(64, 'c'), text, 'e'.repeat(64)]);
  }
  try {
    assert.equal(await repos.chain.lastLegacySeq({ afterSeq: N }), N + 1);
    assert.equal(await repos.chain.lastLegacySeq({ afterSeq: N + 1 }), null);
  } finally {
    await db.query('DELETE FROM chain WHERE seq > ?', [N]);
  }
  const v = await ledger().verify({ record: true, actor: 'acc-admin' });
  assert.deepEqual([v.status, v.chainLength, v.head, v.decisionsChecked], ['verified', N, N, N]);
  archive = await ledger().exportArchive({ actor: 'acc-admin' });
  assert.deepEqual([archive.records.length, archive.decisions.length], [N, N]);
  const r = verifyArchive(archive, { siteId: SITE, anchors: [{ publicKey: S.publicKeyB64 }], decisionIdOf });
  assert.deepEqual([r.status, r.legacy.verifiedBy], ['complete', 'checkpoint']);
});

test('memory: the offline CLI verifies the export; restore into an empty store and its post-verification pass', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'a25-mem-'));
  const file = join(dir, 'archive.json');
  writeFileSync(file, JSON.stringify(archive));
  const cli = fileURLToPath(new URL('../../scripts/verify-archive.mjs', import.meta.url));
  const ok = spawnSync(process.execPath, [cli, file, '--fingerprint', fingerprintOf(S.publicKeyB64), '--site', SITE], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  assert.match(ok.stdout, /^RESULT: VALID and complete$/m);
  for (const t of ['decisions', 'chain', 'checkpoints', 'record_keys', 'key_successions', 'assignments', 'settings_events', 'recovery_sessions', 'ledger_events']) await db.query(`DELETE FROM ${t}`);
  const L = ledger();
  const text = JSON.stringify(archive);
  const begin = await L.beginRestore({ actor: 'acc-admin', archive: JSON.parse(text) });
  assert.equal(begin.report.status, 'complete');
  const res = await L.confirmRestore({ actor: 'acc-admin', token: begin.token, archive: JSON.parse(text) });
  assert.deepEqual([res.outcome, res.counts.records, res.counts.decisions], ['restored_verified', N, N]);
  assert.equal((await ledger().verify()).status, 'verified');
});
