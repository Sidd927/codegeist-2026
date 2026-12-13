// Stage C (review round 1): full reads and restore writes stay inside Forge SQL's 4 MiB response and
// 1 MiB request limits even when stored text is as wire-expensive as the app accepts: reviewer text at
// its maximum lengths made of quotes, backslashes, control characters and multi-byte characters, which
// JSON escaping turns into up to 7 bytes per character. Row-count pages and row-count batches broke
// here (a page of 500 such records is ~9 MB; a batch of 50 such decisions is ~1.5 MB).
//
// The archive is restored through the REAL ledger service (byte-budgeted restore batches), then the
// whole record is read back, verified, exported and checked with the offline CLI.
//
// Run (local TiDB): A25_TIDB_URL=mysql://root@127.0.0.1:4000/a25_it_worst node --import ./test/sql/register.mjs --test test/sql/paging-worstcase.sql-integration.mjs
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
import { end, stats, LIMITS } from '../sql/forge-sql-shim.mjs';
import { createLedgerService, restoreBatches } from '../../src/backend/services/ledger.js';
import { settingsFromEnv } from '../../src/backend/lib/config.js';
import { loadSigner, registerKey, buildRecordV3, buildArchive, genesis, fingerprintOf } from '../../src/core/ledger.js';
import { decisionIdOf, LIMITS as INPUT } from '../../src/core/review.js';
import { newRecordKey } from '../world.mjs';

const url = new URL(process.env.A25_TIDB_URL ?? 'mysql://root@127.0.0.1:4000/a25_it_worst');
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

const N = 720;
const LIGHT = 400;
const SITE = 'site-worst-case';
const KEY = newRecordKey();
const S = loadSigner(KEY);
const AT = '2026-12-01T00:00:00.000Z';
const settings = settingsFromEnv({ A25_RECORD_SIGNING_KEY: KEY });
const ledger = () => createLedgerService({ repos, log: { info() {}, warn() {}, error() {} }, clock: () => 1_800_000_000_000, settings, siteId: SITE, rescreen: async () => undefined });
// Wire-expensive text at the input limits: 2,000-character rationale, 10 conditions of 300 characters.
const heavy = (n, i) => Array.from({ length: n }, (_, k) => ['"', '\\', '\u0001', '\u001f', '漢', '😀', '\u2028'][(k + i) % 7]).join('');
const rows = [];
const records = [];
{
  let prev = genesis(SITE);
  for (let i = 1; i <= N; i++) {
    const d = {
      // Rows 1–400 (LIGHT): a rationale of raw control characters only, no conditions: stored 1 byte per
      // character, 6 on the wire, the worst ratio, which breaks pages sized by stored bytes alone.
      // Rows 401–720 (HEAVY): the same rationale plus 10 escape-heavy conditions: the largest rows on the
      // wire, which break restore batches of a fixed 50 rows (Forge's 1 MiB request limit).
      issue_id: String(500000 + i), seq: 1, request_id: `worst-${i}`, kind: 'human', decision: i <= LIGHT ? 'APPROVED' : 'APPROVED_WITH_CONDITIONS',
      rationale: '\u0001'.repeat(INPUT.rationaleMax), conditions: i <= LIGHT ? [] : Array.from({ length: INPUT.itemsMax }, (_, c) => `${c}${heavy(INPUT.itemMax - 1, i + c)}`), questions: [],
      decided_by: 'acc-worst-reviewer', decided_at: 1_790_000_000_000 + i, screening_id: 'a'.repeat(64), fp: 'b'.repeat(64), pipeline_version: 't2.r1.1.0.f2.noai', outcome: 'REVIEW_REQUIRED',
      signal_set: { outcome: 'REVIEW_REQUIRED', categories: ['contact'], criteria: [], recipients: [], transfers: [] }, detail: null,
    };
    d.decision_id = decisionIdOf({ issueId: d.issue_id, seq: d.seq, kind: d.kind, decision: d.decision, rationale: d.rationale, conditions: d.conditions, questions: d.questions, decidedBy: d.decided_by, decidedAt: d.decided_at, screeningId: d.screening_id, fp: d.fp, pipelineVersion: d.pipeline_version, outcome: d.outcome });
    const r = buildRecordV3(S, { siteId: SITE, seq: i, prevHash: prev, decisionId: d.decision_id, issueId: d.issue_id, state: d.decision, conditions: d.conditions, decidedBy: d.decided_by, decidedAt: new Date(d.decided_at).toISOString() });
    rows.push(d);
    records.push(r);
    prev = r.hash;
  }
}
const archive = buildArchive(S, { siteId: SITE, createdAt: AT, appVersion: '1.0.0', keys: [registerKey(S, { siteId: SITE, at: AT })], successions: [], records, checkpoints: [], decisions: rows, assignments: [], settings: [] });

test('worst case: the fixture would break row-count pages and row-count batches', () => {
  const recordWire = Buffer.byteLength(JSON.stringify(JSON.stringify(records.at(-1)))); // a heavy one
  const rowWire = Buffer.byteLength(JSON.stringify(rows.at(-1))) * 1.25;
  assert.ok(500 * recordWire > LIMITS.responseBytes, `a 500-record page would be ${500 * recordWire} bytes`);
  assert.ok(50 * rowWire > LIMITS.requestBytes, `a 50-row batch would be ${50 * rowWire} bytes`);
  // The byte-aware batches stay under the request limit.
  for (const b of restoreBatches(rows)) assert.ok(b.length >= 1 && b.reduce((n, r) => n + Buffer.byteLength(JSON.stringify(r)) * 1.25, 0) < LIMITS.requestBytes);
});

test('worst case: restore (byte-budgeted batches), full reads, verification, export and the CLI all succeed within the limits', async () => {
  stats.maxResponseBytes = 0;
  const L = ledger();
  const text = JSON.stringify(archive);
  const begin = await L.beginRestore({ actor: 'acc-admin', archive: JSON.parse(text) });
  assert.equal(begin.report.status, 'complete', begin.report.errors.join('; '));
  const res = await L.confirmRestore({ actor: 'acc-admin', token: begin.token, archive: JSON.parse(text) });
  assert.deepEqual([res.outcome, res.counts.records, res.counts.decisions], ['restored_verified', N, N]);
  // Stored text survives exactly (no truncation, no re-encoding).
  const back = await repos.exportReads.decisions();
  assert.equal(back.length, N);
  assert.deepEqual(back.find((d) => d.issue_id === '500500').conditions, rows[499].conditions);
  assert.equal(back.find((d) => d.issue_id === '500500').rationale, rows[499].rationale);
  assert.equal(back.find((d) => d.issue_id === '500001').rationale, rows[0].rationale);
  const v = await ledger().verify();
  assert.deepEqual([v.status, v.chainLength], ['verified', N]);
  const exported = await ledger().exportArchive({ actor: 'acc-admin' });
  assert.equal(exported.records.length, N);
  assert.ok(stats.maxResponseBytes < LIMITS.responseBytes, `largest response ${stats.maxResponseBytes} bytes`);
  const dir = mkdtempSync(join(tmpdir(), 'a25-worst-'));
  const file = join(dir, 'archive.json');
  writeFileSync(file, JSON.stringify(exported));
  const cli = fileURLToPath(new URL('../../scripts/verify-archive.mjs', import.meta.url));
  const r = spawnSync(process.execPath, [cli, file, '--fingerprint', fingerprintOf(S.publicKeyB64), '--site', SITE], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /^RESULT: VALID and complete$/m);
});
