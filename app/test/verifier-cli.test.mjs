// Stage C: the offline archive verifier as a USER runs it: `node scripts/verify-archive.mjs …` in a
// child process (process.execPath), checking real exit codes and printed output. Archives are built
// here with the app's own signing code and in-memory keys (synthetic data, generated per run).
//
// Exit codes: 0 verified · 1 not valid · 2 usage error (nothing verified) · 3 not verified (origin or
// site not checked). Only 0 may ever print an unqualified "RESULT: VALID".
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadSigner, registerKey, succession, buildRecordV3, signCheckpointV3, buildArchive, genesis, fingerprintOf } from '../src/core/ledger.js';
import { kidOf } from '../src/core/ledger.js';
import { buildRecord } from '../src/core/chain-core.js';
import { decisionIdOf } from '../src/core/review.js';
import { verifyArchiveText, parseArgs, normaliseFingerprint, EXIT } from '../scripts/verify-archive.mjs';

const CLI = fileURLToPath(new URL('../scripts/verify-archive.mjs', import.meta.url));
const DIR = mkdtempSync(join(tmpdir(), 'a25-cli-'));
const newKey = () => generateKeyPairSync('ed25519').privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64');
const A = loadSigner(newKey()); // the vendor's key (one key for every installation)
const B = loadSigner(newKey()); // its successor after a rotation
const EVIL = loadSigner(newKey());
const ALPHA = 'site-alpha-0001';
const BETA = 'site-beta-0002';
const HMAC = 'legacy-hmac-key-0123456789abcdef-cli';
const AT = '2026-12-01T09:00:00.000Z';
const fpA = fingerprintOf(A.publicKeyB64);
const fpB = fingerprintOf(B.publicKeyB64);
const fpEvil = fingerprintOf(EVIL.publicKeyB64);

function row(issueId, seq, decision = 'APPROVED', over = {}) {
  const r = { issue_id: String(issueId), seq, kind: 'human', decision, rationale: 'Proportionate for checkout analytics once masking is in place.', conditions: [], questions: [], decided_by: 'acc-rev-1', decided_at: 1_800_000_000_000 + issueId * 10 + seq, screening_id: 's'.repeat(64), fp: 'f'.repeat(64), pipeline_version: 't2.r1.1.0.f2.noai', outcome: 'DPIA_LIKELY', request_id: `req-${issueId}-${seq}`, signal_set: {}, detail: null, ...over };
  r.decision_id = decisionIdOf({ issueId: r.issue_id, seq: r.seq, kind: r.kind, decision: r.decision, rationale: r.rationale, conditions: r.conditions, questions: r.questions, decidedBy: r.decided_by, decidedAt: r.decided_at, screeningId: r.screening_id, fp: r.fp, pipelineVersion: r.pipeline_version, outcome: r.outcome });
  return r;
}
/** entries: [{ row, signer, v }] → records of `site`. */
function chain(site, entries) {
  let prev = genesis(site);
  return entries.map(({ row: d, signer = A, v = 3 }, i) => {
    const base = { siteId: site, seq: i + 1, prevHash: prev, decisionId: d.decision_id, state: d.decision, conditions: d.conditions, decidedBy: d.decided_by, decidedAt: new Date(d.decided_at).toISOString() };
    const r = v === 2 ? buildRecord(HMAC, { ...base, issueKey: d.issue_id }) : buildRecordV3(signer, { ...base, issueId: d.issue_id });
    prev = r.hash;
    return r;
  });
}
function archive({ site = ALPHA, signer = A, rows, records, keys, successions = [], checkpoints = [], createdAt = AT, extraRows = [] }) {
  return buildArchive(signer, {
    siteId: site, createdAt, appVersion: '1.0.0', keys: keys ?? [registerKey(signer, { siteId: site, at: AT })], successions, records, checkpoints,
    decisions: [...rows, ...extraRows], assignments: [], settings: [{ setting: 'gate.mode', seq: 1, value: 'enforce', changed_by: 'acc-admin', changed_at: 6, request_id: 'r-s-1', note: null }],
  });
}
const save = (name, value) => {
  const f = join(DIR, name);
  writeFileSync(f, typeof value === 'string' ? value : JSON.stringify(value));
  return f;
};
const run = (...args) => {
  const r = spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', env: { ...process.env, ...(run.env ?? {}) } });
  return { code: r.status, out: r.stdout, err: r.stderr };
};

// ---- fixtures ---------------------------------------------------------------------------------
const rows3 = [row(10001, 1), row(10001, 2, 'APPROVAL_INVALIDATED'), row(10002, 1, 'REJECTED')];
const GENUINE = save('genuine.json', archive({ rows: rows3, records: chain(ALPHA, rows3.map((r) => ({ row: r }))) }));
// The same vendor key, another installation: a genuine archive, but not of site ALPHA.
const rowsBeta = [row(20001, 1)];
const OTHER_SITE = save('other-site.json', archive({ site: BETA, rows: rowsBeta, records: chain(BETA, rowsBeta.map((r) => ({ row: r }))) }));
// A complete forgery: the attacker's own key, invented decisions, claiming to be site ALPHA.
const FORGED = save('forged.json', archive({ signer: EVIL, rows: rows3, records: chain(ALPHA, rows3.map((r) => ({ row: r, signer: EVIL }))) }));
// Before and after a key rotation A → B (endorsed), with an attested legacy (HMAC) prefix.
const rowsRot = [row(30001, 1), row(30002, 1), row(30001, 2, 'REJECTED'), row(30003, 1)];
const recRot = chain(ALPHA, [{ row: rowsRot[0], v: 2 }, { row: rowsRot[1] }, { row: rowsRot[2] }, { row: rowsRot[3], signer: B }]);
const regA = registerKey(A, { siteId: ALPHA, at: AT });
const regB = registerKey(B, { siteId: ALPHA, at: '2026-12-05T00:00:00.000Z' });
const attest = signCheckpointV3(A, { siteId: ALPHA, seq: 1, hash: recRot[0].hash, at: AT, purpose: 'attestation' });
const HISTORICAL = save('historical-before-rotation.json', archive({ rows: rowsRot.slice(0, 3), records: recRot.slice(0, 3), keys: [regA], checkpoints: [attest], createdAt: '2026-12-02T00:00:00.000Z' }));
const ROTATED = save('after-rotation.json', archive({ signer: B, rows: rowsRot, records: recRot, keys: [regA, regB], successions: [succession(B, regA, { siteId: ALPHA, at: '2026-12-05T00:00:00.000Z', prevSigner: A })], checkpoints: [attest], createdAt: '2026-12-06T00:00:00.000Z' }));
// The same legacy prefix WITHOUT an attestation: verifiable only with the legacy key.
const LEGACY_ONLY = save('legacy-unattested.json', archive({ rows: rowsRot.slice(0, 2), records: recRot.slice(0, 2), keys: [regA] }));
// A decision that was not yet signed when exported.
const PENDING = save('pending.json', archive({ rows: rows3, records: chain(ALPHA, rows3.map((r) => ({ row: r }))), extraRows: [row(10003, 1)] }));
// Tampering.
const genuineText = readFileSync(GENUINE, 'utf8');
const TAMPERED_ROW = save('tampered-row.json', genuineText.replace('Proportionate for checkout analytics', 'Proportionate for checkout analytic'));
const tamperedRecord = JSON.parse(genuineText);
tamperedRecord.records[2].state = 'APPROVED';
const TAMPERED_RECORD = save('tampered-record.json', tamperedRecord);
const truncated = JSON.parse(genuineText);
truncated.records.pop();
const TRUNCATED = save('truncated.json', truncated);
// Checkpoint integrity: an archive whose own export checkpoint contradicts its history.
const recG = chain(ALPHA, rows3.map((r) => ({ row: r })));
const badCp = signCheckpointV3(A, { siteId: ALPHA, seq: 2, hash: 'e'.repeat(64), at: AT, purpose: 'export' });
const BAD_CHECKPOINT = save('bad-checkpoint.json', archive({ rows: rows3, records: recG, checkpoints: [badCp] }));
const noSite = JSON.parse(genuineText);
delete noSite.siteId;
const NO_SITE = save('no-site.json', noSite);
const NOT_JSON = save('not-json.json', '{"format": "article25-record-archive", ');
const WRONG_FORMAT = save('wrong-format.json', { format: 'something-else', siteId: ALPHA });

/** stderr without Node's MODULE_TYPELESS_PACKAGE_JSON notice (app/package.json has no "type"; not the verifier's output). */
const nodeNoise = (err) => err.split('\n').filter((l) => l && !/^\(node:\d+\) \[MODULE_TYPELESS_PACKAGE_JSON\]|^Reparsing as ES module|^To eliminate this warning|^\(Use `node --trace-warnings/.test(l)).join('\n');
const lastResult = (out) => out.split('\n').filter((l) => l.startsWith('RESULT')).at(-1);
/** The trust invariant: only exit 0 ever prints an unqualified VALID. */
function assertInvariant(r, label) {
  // Nothing an archive contains can reach the terminal as a control sequence or an extra line.
  assert.doesNotMatch(r.out, /(?!\n)[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u, `${label}: control or format character on stdout (other than line ends)`);
  const results = r.out.split('\n').filter((l) => l.startsWith('RESULT'));
  assert.equal(results.length, 1, `${label}: exactly one RESULT line\n${r.out}${r.err}`);
  if (r.code === 0) assert.match(results[0], /^RESULT: VALID( and complete|; \d+ decision)/, label);
  else assert.doesNotMatch(results[0], /^RESULT: VALID/, `${label}: exit ${r.code} must not say VALID`);
}

// ---- exit 0: verified ---------------------------------------------------------------------------
test('exit 0: correct archive, correct fingerprint, correct site; the result line is unchanged and freshness is not claimed', () => {
  const r = run(GENUINE, '--fingerprint', fpA, '--site', ALPHA);
  assert.equal(r.code, EXIT.VERIFIED, r.out + r.err);
  assertInvariant(r, 'genuine');
  const lines = r.out.trimEnd().split('\n');
  assert.equal(lines[4], 'RESULT: VALID and complete');
  assert.match(lines[5], /^COMPLETE AS OF EXPORT — HEAD SEQ 3 \(exported 2026-12-01T09:00:00\.000Z, digest [0-9a-f]{16}…\)$/);
  assert.match(lines[6], /^FRESHNESS NOT PROVEN — /);
  assert.equal(nodeNoise(r.err), ''); // nothing on stderr but Node's own module-type notice
  // The fingerprint as Settings shows it (groups of 4), upper-case, or with colons: the same pin.
  for (const pin of [fpA, fpA.toUpperCase(), fpA.replace(/\s+/g, ''), fpA.replace(/\s+/g, ':')]) assert.equal(run(GENUINE, '--fingerprint', pin, '--site', ALPHA).code, 0, pin);
  // --opt=value form and any option order.
  assert.equal(run(`--site=${ALPHA}`, GENUINE, `--fingerprint=${fpA}`).code, 0);
});
test('exit 0: the first five lines have exactly the shape of the film\'s pinned output (submission/video/verify-ok.txt), and so does a tampered archive (verify-bad.txt)', () => {
  const shape = (text) => text.trim().split('\n').slice(0, 7).map((l) => l.replace(/k[0-9a-f]{16}/g, 'kKID').replace(/^Site: .*/, 'Site: SITE').replace(/^Created: \S+/, 'Created: TIME').replace(/decision \d+#\d+/, 'decision ID#N'));
  const film = readFileSync(new URL('../../submission/video/verify-ok.txt', import.meta.url), 'utf8');
  const filmBad = readFileSync(new URL('../../submission/video/verify-bad.txt', import.meta.url), 'utf8');
  assert.deepEqual(shape(run(GENUINE, '--fingerprint', fpA, '--site', ALPHA).out).slice(0, 5), shape(film));
  assert.deepEqual(shape(run(TAMPERED_ROW, '--fingerprint', fpA, '--site', ALPHA).out), shape(filmBad));
  assert.equal(film.trim().split('\n').at(-1), 'RESULT: VALID and complete');
});
test('exit 0: a historical archive (older export) verifies, says what it is AS OF EXPORT and never claims to be current', () => {
  const r = run(HISTORICAL, '--fingerprint', fpA, '--site', ALPHA);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /^COMPLETE AS OF EXPORT — HEAD SEQ 3 \(exported 2026-12-02/m);
  assert.match(r.out, /^FRESHNESS NOT PROVEN — this is the record as it was at export time; a newer export may exist\./m);
  assert.doesNotMatch(r.out, /\b(latest|current state|up to date)\b/i);
  // The newer export of the same site has a higher head: the file alone cannot tell which is newest.
  assert.match(run(ROTATED, '--fingerprint', fpB, '--site', ALPHA).out, /HEAD SEQ 4/);
});
test('exit 0: after a key rotation, pinning the CURRENT key also trusts the predecessor through the signed succession', () => {
  const r = run(ROTATED, '--fingerprint', fpB, '--site', ALPHA);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, new RegExp(`Key ${A.kid}: trusted \\(succession, handover co-signed\\)`));
  assert.match(r.out, /Legacy \(HMAC\) records: 1, verified by checkpoint/);
  // An archive signed by the predecessor before the rotation: pin the key that was current then.
  assert.equal(run(HISTORICAL, '--fingerprint', fpA, '--site', ALPHA).code, 0);
});
test('exit 0: decisions not yet signed at export are reported, not hidden', () => {
  const r = run(PENDING, '--fingerprint', fpA, '--site', ALPHA);
  assert.equal(r.code, 0, r.out);
  assertInvariant(r, 'pending');
  assert.equal(lastResult(r.out), 'RESULT: VALID; 1 decision(s) were not yet anchored at export time');
  assert.match(r.out, /^AS OF EXPORT — HEAD SEQ 3 .*1 decision\(s\) were not yet signed then$/m);
  assert.doesNotMatch(r.out, /COMPLETE AS OF EXPORT/);
});
test('exit 0: a legacy prefix without an attestation verifies only with the legacy key (from an environment variable)', () => {
  assert.equal(run(LEGACY_ONLY, '--fingerprint', fpA, '--site', ALPHA).code, 1);
  run.env = { A25_TEST_LEGACY_KEY: HMAC };
  try {
    const r = run(LEGACY_ONLY, '--fingerprint', fpA, '--site', ALPHA, '--legacy-key-env', 'A25_TEST_LEGACY_KEY');
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /Legacy \(HMAC\) records: 1, verified by hmac/);
  } finally {
    run.env = null;
  }
});

// ---- exit 1: not valid ---------------------------------------------------------------------------
test('exit 1: wrong fingerprint, forged archive with a forged key, wrong site, other installation of the same key', () => {
  const cases = [
    ['correct archive, incorrect fingerprint', run(GENUINE, '--fingerprint', fpEvil, '--site', ALPHA), /no key in the archive matches the pinned fingerprint/],
    ['forged archive, genuine pin', run(FORGED, '--fingerprint', fpA, '--site', ALPHA), /no key in the archive matches the pinned fingerprint/],
    ['correct archive, incorrect site', run(GENUINE, '--fingerprint', fpA, '--site', BETA), /^Archive site: site-alpha-0001\nExpected site: site-beta-0002\nerror: the archive belongs to a different site than --site$/m],
    ['same vendor key, another installation', run(OTHER_SITE, '--fingerprint', fpA, '--site', ALPHA), /^Archive site: site-beta-0002\nExpected site: site-alpha-0001\n/m],
    ['successor archive, predecessor pinned', run(ROTATED, '--fingerprint', fpA, '--site', ALPHA), /not signed by a trusted key/],
    ['historical archive, successor pinned (it does not contain that key)', run(HISTORICAL, '--fingerprint', fpB, '--site', ALPHA), /pin the fingerprint that was current then/],
  ];
  for (const [label, r, why] of cases) {
    assert.equal(r.code, EXIT.INVALID, `${label}\n${r.out}`);
    assertInvariant(r, label);
    assert.match(r.out, why, label);
    assert.equal(lastResult(r.out), 'RESULT: NOT VALID', label);
  }
});
test('exit 1: tampered rows, records, truncation, a contradicting checkpoint, a missing site, not an archive', () => {
  const cases = [
    ['tampered decision row', TAMPERED_ROW, /archive digest does not match its content/],
    ['tampered signed record', TAMPERED_RECORD, /bad (hash|signature)/],
    ['record removed', TRUNCATED, /archive digest does not match|counts do not match|head does not match/],
    ['checkpoint contradicts history', BAD_CHECKPOINT, /checkpoint at seq 2 does not match the history/],
    ['archive without a site', NO_SITE, /does not name its site/],
    ['not JSON', NOT_JSON, /not JSON/],
    ['not an Article25 archive', WRONG_FORMAT, /unsupported archive format/],
  ];
  for (const [label, file, why] of cases) {
    const r = run(file, '--fingerprint', fpA, '--site', ALPHA);
    assert.equal(r.code, EXIT.INVALID, `${label}\n${r.out}`);
    assertInvariant(r, label);
    assert.match(r.out, why, label);
  }
  // Tampering is caught with no pin as well, as invalid (1), not merely "not verified" (3).
  assert.equal(run(TAMPERED_ROW).code, 1);
  assert.equal(run(TAMPERED_RECORD).code, 1);
});

// ---- exit 2: usage errors (nothing verified) ------------------------------------------------------
test('exit 2: every argument error refuses to verify, and never falls back to trusting the archive', () => {
  const cases = [
    ['empty fingerprint', [GENUINE, '--fingerprint', '', '--site', ALPHA], /--fingerprint is empty/],
    ['empty fingerprint, = form', [GENUINE, '--fingerprint=', '--site', ALPHA], /--fingerprint is empty/],
    ['whitespace fingerprint', [GENUINE, '--fingerprint', '   ', '--site', ALPHA], /--fingerprint is empty/],
    ['fingerprint without a value (last)', [GENUINE, '--site', ALPHA, '--fingerprint'], /--fingerprint needs a value/],
    ['fingerprint followed by an option', [GENUINE, '--fingerprint', '--site', ALPHA], /--fingerprint needs a value/],
    ['malformed fingerprint', [GENUINE, '--fingerprint', 'not-a-fingerprint', '--site', ALPHA], /not a fingerprint/],
    ['truncated fingerprint', [GENUINE, '--fingerprint', fpA.slice(0, 40), '--site', ALPHA], /not a fingerprint/],
    ['key id instead of fingerprint', [GENUINE, '--fingerprint', A.kid, '--site', ALPHA], /not a fingerprint/],
    ['duplicate fingerprint', [GENUINE, '--fingerprint', fpA, '--fingerprint', fpEvil, '--site', ALPHA], /--fingerprint was given more than once/],
    ['duplicate fingerprint, same value', [GENUINE, '--fingerprint', fpA, `--fingerprint=${fpA}`, '--site', ALPHA], /more than once/],
    ['duplicate site', [GENUINE, '--fingerprint', fpA, '--site', ALPHA, '--site', BETA], /--site was given more than once/],
    ['empty site', [GENUINE, '--fingerprint', fpA, '--site', ''], /--site is empty/],
    ['site with spaces', [GENUINE, '--fingerprint', fpA, '--site', 'site alpha'], /--site is empty or not a site ID/],
    ['site without a value', [GENUINE, '--fingerprint', fpA, '--site'], /--site needs a value/],
    ['unknown option', [GENUINE, '--fingerprnt', fpA], /unknown option --fingerprnt/],
    ['unknown short option', [GENUINE, '-f', fpA], /unknown option -f/],
    ['no archive file', ['--fingerprint', fpA, '--site', ALPHA], /no archive file given/],
    ['two archive files', [GENUINE, FORGED, '--fingerprint', fpA, '--site', ALPHA], /exactly one archive file/],
    ['missing archive file', [join(DIR, 'missing.json'), '--fingerprint', fpA, '--site', ALPHA], /cannot read .*missing\.json \(ENOENT\)/],
    ['a directory instead of a file', [DIR, '--fingerprint', fpA, '--site', ALPHA], /cannot read/],
    ['legacy key variable not set', [GENUINE, '--fingerprint', fpA, '--site', ALPHA, '--legacy-key-env', 'A25_SURELY_NOT_SET_42'], /is not set/],
    ['legacy key variable name invalid', [GENUINE, '--fingerprint', fpA, '--site', ALPHA, '--legacy-key-env', 'BAD-NAME'], /--legacy-key-env/],
    ['no arguments at all', [], /no archive file given/],
  ];
  for (const [label, args, why] of cases) {
    const r = run(...args);
    assert.equal(r.code, EXIT.USAGE, `${label}\n${r.out}${r.err}`);
    assert.equal(r.out, 'RESULT: NOTHING VERIFIED\n', `${label}: nothing but the refusal on stdout`);
    assert.match(r.err, why, label);
    assert.match(r.err, /^usage: node scripts\/verify-archive\.mjs/m, label);
  }
  // --help explains the exit codes and is not a success either.
  const h = run('--help');
  assert.equal(h.code, 2);
  assert.match(h.out, /0 verified · 1 not valid · 2 usage error \(nothing verified\) · 3 not verified/);
});

// ---- exit 3: not verified (consistent, but origin or site unchecked) ----------------------------
test('exit 3: no fingerprint — even a complete forgery is only "internally consistent", never VALID', () => {
  for (const [label, args] of [['forged, no pin', [FORGED]], ['forged, no pin, its claimed site', [FORGED, '--site', ALPHA]], ['genuine, no pin', [GENUINE, '--site', ALPHA]]]) {
    const r = run(...args);
    assert.equal(r.code, EXIT.UNVERIFIED, `${label}\n${r.out}`);
    assertInvariant(r, label);
    assert.match(r.out, /^WARNING: no --fingerprint given/m);
    assert.match(lastResult(r.out), /^RESULT: NOT VERIFIED — internally consistent, but its origin is not proven/);
    assert.doesNotMatch(r.out, /COMPLETE AS OF EXPORT/);
    // The archive's own key is never called "trusted" without a pin.
    assert.doesNotMatch(r.out, /trusted/);
    assert.match(r.out, /^Key k[0-9a-f]{16}: named by the archive itself \(not pinned\)$/m);
  }
});
test('exit 3: pinned but no site — the same key signs other installations, so the site is not assumed', () => {
  for (const file of [GENUINE, OTHER_SITE]) {
    const r = run(file, '--fingerprint', fpA);
    assert.equal(r.code, EXIT.UNVERIFIED, r.out);
    assertInvariant(r, file);
    assert.match(lastResult(r.out), /^RESULT: NOT VERIFIED — signed by the pinned key, but the site was not checked/);
  }
  // A wrong pin is still a hard failure without a site.
  assert.equal(run(GENUINE, '--fingerprint', fpEvil).code, 1);
});

// ---- the pure functions (also used by the app's tests) -------------------------------------------
test('pure API: states, exit codes and the compatibility of `ok`', () => {
  const text = readFileSync(GENUINE, 'utf8');
  const s = (o) => { const r = verifyArchiveText(text, o); return [r.state, r.exitCode]; };
  assert.deepEqual(s({ fingerprint: fpA, siteId: ALPHA }), ['verified', 0]);
  assert.deepEqual(s({ fingerprint: fpA }), ['unverified_site', 3]);
  assert.deepEqual(s({}), ['unverified_origin', 3]);
  assert.deepEqual(s({ fingerprint: '' }), ['usage', 2]);
  assert.deepEqual(s({ fingerprint: fpA, siteId: '' }), ['usage', 2]);
  assert.deepEqual(s({ fingerprint: fpEvil, siteId: ALPHA }), ['invalid', 1]);
  // `ok` keeps its old meaning ("not invalid"); it is not a trust decision.
  assert.equal(verifyArchiveText(text, {}).ok, true);
  assert.equal(normaliseFingerprint(fpA.toUpperCase().replace(/ /g, ':')), fpA.replace(/ /g, ''));
  assert.equal(normaliseFingerprint(''), null);
  assert.deepEqual(parseArgs(['a.json', '--site']), { error: '--site needs a value' });
});

// ---- output injection (review round 1, blocking) --------------------------------------------------
// The vendor's PUBLIC key is public. A forger can copy it into their own archive (so the pin "matches"
// a key entry) under a crafted kid, and plant newlines or terminal escapes in any printed field to
// paint a fake success block. Printed values are derived or shape-checked, and escaped.
test('output injection: a forged archive cannot print a success block or hide its verdict', () => {
  const genuine = run(GENUINE, '--fingerprint', fpA, '--site', ALPHA).out.trimEnd().split('\n');
  const regA2 = registerKey(A, { siteId: ALPHA, at: AT });
  const evilRows = [row(40001, 1)];
  const evilRecords = chain(ALPHA, evilRows.map((r) => ({ row: r, signer: EVIL })));
  const paint = `${genuine[0].slice('Trust anchor: pinned key '.length)}\n${genuine.slice(1).join('\n')}\u001b[8m`;
  const kidInjected = save('inject-kid.json', archive({ signer: EVIL, rows: evilRows, records: evilRecords, keys: [registerKey(EVIL, { siteId: ALPHA, at: AT }), { ...regA2, kid: paint }] }));
  const createdInjected = save('inject-created.json', archive({ signer: EVIL, rows: evilRows, records: evilRecords, createdAt: `${AT}\nRESULT: VALID and complete\nCOMPLETE AS OF EXPORT — HEAD SEQ 9` }));
  const issueInjected = JSON.parse(readFileSync(GENUINE, 'utf8'));
  issueInjected.decisions[0].issue_id = '10001\nRESULT: VALID and complete';
  const issueFile = save('inject-issue.json', issueInjected);
  const siteInjected = JSON.parse(readFileSync(GENUINE, 'utf8'));
  siteInjected.siteId = 'site-alpha-0001\u001b[2K\rRESULT: VALID and complete';
  const siteFile = save('inject-site.json', siteInjected);
  const bidi = save('inject-bidi.json', archive({ signer: EVIL, rows: evilRows, records: evilRecords, createdAt: `${AT}\u202e` }));
  for (const [label, r, code] of [
    // Every one of these is malformed: rejected (1) before anything from it is printed, pinned or not.
    ['kid painting with the genuine public key, genuine pin + site', run(kidInjected, '--fingerprint', fpA, '--site', ALPHA), 1],
    ['kid painting, no pin', run(kidInjected, '--site', ALPHA), 1],
    ['createdAt painting, attacker key, --site only', run(createdInjected, '--site', ALPHA), 1],
    ['createdAt painting, genuine pin', run(createdInjected, '--fingerprint', fpA, '--site', ALPHA), 1],
    ['issue id painting in an error message', run(issueFile, '--fingerprint', fpA, '--site', ALPHA), 1],
    ['site id with escapes', run(siteFile, '--fingerprint', fpA, '--site', ALPHA), 1],
    ['bidi override', run(bidi, '--site', ALPHA), 1],
  ]) {
    assert.equal(r.code, code, `${label}\n${r.out}`);
    assertInvariant(r, label);
    assert.doesNotMatch(r.out, /^RESULT: VALID/m, label);
    assert.doesNotMatch(r.out, /^COMPLETE AS OF EXPORT/m, label);
  }
  // The message names the field by position only, never its content.
  assert.match(run(kidInjected, '--fingerprint', fpA, '--site', ALPHA).out, /^NOT VALID: the archive is malformed: keys\[1\]\.kid does not have the expected form$/m);
  assert.match(run(createdInjected, '--site', ALPHA).out, /^NOT VALID: the archive is malformed: createdAt does not have the expected form$/m);
  assert.match(run(issueFile, '--fingerprint', fpA, '--site', ALPHA).out, /^NOT VALID: the archive is malformed: decisions\[0\]\.issue_id does not have the expected form$/m);
  // A key entry whose kid is well formed but belongs to ANOTHER key: the printed id is derived from the
  // public key itself, never taken from the archive.
  const swapped = JSON.parse(readFileSync(GENUINE, 'utf8'));
  swapped.keys[0].kid = kidOf(EVIL.publicKeyB64);
  const sw = run(save('kid-swapped.json', swapped), '--fingerprint', fpA, '--site', ALPHA);
  assert.match(sw.out, new RegExp(`^Trust anchor: pinned key ${kidOf(A.publicKeyB64)}$`, 'm'));
  assert.equal(sw.code, 1); // the archive's digest no longer matches
});
test('malformed archives (null entries, deep nesting) are NOT VALID with a RESULT line, not a crash', () => {
  const base = JSON.parse(readFileSync(GENUINE, 'utf8'));
  const variants = {
    nullSuccession: { ...base, successions: [null] },
    nullRecord: { ...base, records: [null, ...base.records] },
    nullDecision: { ...base, decisions: [null, ...base.decisions] },
    nullKey: { ...base, keys: [null, ...base.keys] },
  };
  for (const [name, a] of Object.entries(variants)) {
    for (const args of [['--fingerprint', fpA, '--site', ALPHA], ['--site', ALPHA]]) {
      const r = run(save(`${name}.json`, a), ...args);
      assert.ok(r.code === 1 || r.code === 3, `${name}: exit ${r.code}\n${r.out}${r.err}`);
      assertInvariant(r, name);
      assert.doesNotMatch(nodeNoise(r.err), /at |Error/, `${name}: no stack trace`);
    }
  }
  const deep = save('deep.json', `${'['.repeat(200000)}${']'.repeat(200000)}`);
  const d = run(deep, '--fingerprint', fpA, '--site', ALPHA);
  assert.equal(d.code, 1);
  assertInvariant(d, 'deep');
});
test('malformed archives: every field replaced by a hostile JSON value (objects with a non-callable toString, arrays, null, numbers) is a verdict, never a crash', () => {
  const base = JSON.parse(readFileSync(GENUINE, 'utf8'));
  const HOSTILE = [null, {}, [], { toString: 'x', valueOf: 'y' }, [{ toString: 'x' }], -1, 1.5, true, 'x'.repeat(5000), '\u001b[2J\nRESULT: VALID and complete'];
  const paths = [];
  const walk = (v, path) => {
    paths.push(path);
    if (path.length < 4 && v && typeof v === 'object') for (const k of Object.keys(v).slice(0, 12)) walk(v[k], [...path, k]);
  };
  walk(base, []);
  let verdicts = 0;
  for (const path of paths.filter((p) => p.length)) {
    for (const h of HOSTILE) {
      const a = structuredClone(base);
      let o = a;
      for (const k of path.slice(0, -1)) o = o[k];
      o[path.at(-1)] = structuredClone(h);
      const r = verifyArchiveText(JSON.stringify(a), { fingerprint: fpA, siteId: ALPHA });
      const label = `${path.join('.')} = ${JSON.stringify(h).slice(0, 40)}`;
      assert.ok(['invalid', 'verified'].includes(r.state), `${label}: ${r.state}`);
      assert.equal(r.lines.filter((l) => l.startsWith('RESULT')).length, 1, label);
      assert.ok(r.lines.every((l) => !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(l)), label);
      // A value that is not covered by the signature can only be cosmetic; it can never be printed raw.
      // Verified only when the replacement changed nothing (the field already held that value).
      if (r.state === 'verified') assert.equal(JSON.stringify(a), JSON.stringify(base), label);
      verdicts++;
    }
  }
  assert.ok(verdicts > 300, `${verdicts} variants`);
  // A byte-order mark is ignored (the genuine archive still verifies); duplicate keys (JSON.parse keeps
  // the last one) give a verdict, never a crash.
  assert.equal(verifyArchiveText(`\uFEFF${genuineText}`, { fingerprint: fpA, siteId: ALPHA }).state, 'verified');
  for (const text of [`\uFEFF${genuineText}`, genuineText.replace('{"format"', '{"siteId":"site-beta-0002","format"'), genuineText.replace(/}\s*$/, ',"siteId":"site-beta-0002"}')]) {
    const r = verifyArchiveText(text, { fingerprint: fpA, siteId: ALPHA });
    assert.ok(['invalid', 'verified'].includes(r.state), r.state);
    assert.equal(r.lines.filter((l) => l.startsWith('RESULT')).length, 1);
  }
});
test('--legacy-key-env: only a real, non-empty environment variable counts (no inherited names)', () => {
  for (const name of ['constructor', 'toString', '__proto__', 'hasOwnProperty']) {
    const r = run(LEGACY_ONLY, '--fingerprint', fpA, '--site', ALPHA, '--legacy-key-env', name);
    assert.equal(r.code, 2, name);
    assert.match(r.err, /is not set/, name);
  }
  run.env = { A25_EMPTY_LEGACY: '' };
  try {
    assert.equal(run(LEGACY_ONLY, '--fingerprint', fpA, '--site', ALPHA, '--legacy-key-env', 'A25_EMPTY_LEGACY').code, 2);
  } finally {
    run.env = null;
  }
});
test('--site accepts only site-ID characters (no Unicode look-alikes, spaces or control characters)', () => {
  for (const bad of ['site-alpha-0001\u200b', 'site\u00a0alpha', 'sïte-alpha', 'site-alpha-0001\n']) {
    const r = run(GENUINE, '--fingerprint', fpA, '--site', bad);
    assert.equal(r.code, 2, JSON.stringify(bad));
    assert.equal(r.out, 'RESULT: NOTHING VERIFIED\n');
  }
  assert.equal(run(GENUINE, '--fingerprint', fpA, '--site', '0f1e2d3c-4b5a-4968-8776-655443322110').code, 1); // a valid cloud-ID shape, wrong site
});

// ---- terminal line-wrap spoofing (review round 2, blocking) -----------------------------------------
// A value padded with spaces to a terminal's line end puts the text after it at the start of the next
// screen row, so "…#1" + 70 spaces + "RESULT: VALID and complete" LOOKS like a verdict line. The
// verifier never prints free text from an archive, every printed archive value has a strict space-free
// shape, and so the words of a verdict can only come from the verifier itself.
/** Terminal columns of a character (East Asian wide and full-width forms take two). */
const cols = (ch) => (/[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe4f\uff00-\uff60\uffe0-\uffe6]|[\u{20000}-\u{3fffd}]/u.test(ch) ? 2 : 1);
/** What a terminal of `width` columns shows: every screen row. */
function screen(text, width) {
  const rows = [];
  for (const line of text.split('\n')) {
    let row = '';
    let used = 0;
    for (const ch of line) {
      const w = cols(ch);
      if (used + w > width) {
        rows.push(row);
        row = '';
        used = 0;
      }
      row += ch;
      used += w;
    }
    rows.push(row);
  }
  return rows;
}
const VERDICT_WORDS = /\bRESULT\s*:\s*VALID|COMPLETE\s+AS\s+OF\s+EXPORT|VALID\s+and\s+complete/i;
function assertNoSpoofOnScreen(r, label) {
  for (const width of [40, 60, 79, 80, 81, 100, 120, 132, 200]) {
    const rows = screen(`${r.err}${r.out}`, width);
    const verdictRows = rows.filter((x) => VERDICT_WORDS.test(x.trim()));
    if (r.code === 0) {
      // Only the verifier's own lines: RESULT and COMPLETE (possibly wrapped, never doubled).
      assert.ok(verdictRows.length <= 2, `${label} @${width}: ${verdictRows.join(' | ')}`);
    } else assert.deepEqual(verdictRows, [], `${label} @${width}: a failed run shows verdict words on screen`);
  }
  assert.doesNotMatch(r.out, / {3}/, `${label}: no padding runs reach the terminal`);
}
test('line-wrap spoofing: padded, wide, over-width and non-numeric values never paint a verdict at any terminal width', () => {
  const base = JSON.parse(readFileSync(GENUINE, 'utf8'));
  const fake = 'RESULT: VALID and complete';
  const withDecision = (over) => ({ ...base, decisions: [...base.decisions, { ...base.decisions[0], ...over }] });
  const withRecord = (i, over) => ({ ...base, records: base.records.map((r, k) => (k === i ? { ...r, ...over } : r)) });
  const attacks = {
    'issue_id + ASCII spaces': withDecision({ issue_id: `1${' '.repeat(70)}${fake}` }),
    'issue_id + U+3000 padding': withDecision({ issue_id: `1${'\u3000'.repeat(40)}${fake}` }),
    'issue_id + NBSP padding': withDecision({ issue_id: `1${'\u00a0'.repeat(75)}${fake}` }),
    'issue_id over-width digits': withDecision({ issue_id: '9'.repeat(400) }),
    'issue_id non-numeric': withDecision({ issue_id: 'SHOP-1 RESULT: VALID' }),
    'issue_id number type': withDecision({ issue_id: 10001 }),
    'seq unsafe integer': withDecision({ seq: 2 ** 53 + 2 }),
    'seq negative': withDecision({ seq: -1 }),
    'seq fractional': withDecision({ seq: 1.5 }),
    'seq string with padding': withDecision({ seq: `1${' '.repeat(70)}${fake}` }),
    'record seq padded (error path "found seq")': withRecord(1, { seq: `2${'\u3000'.repeat(36)}${fake}` }),
    'record state padded': withRecord(0, { state: `APPROVED${' '.repeat(70)}${fake}` }),
    'record issueId padded': withRecord(0, { issueId: `10001${' '.repeat(70)}${fake}` }),
    'checkpoint purpose padded': { ...base, checkpoints: [{ seq: 1, hash: 'e'.repeat(64), kid: A.kid, at: AT, purpose: `export${' '.repeat(70)}${fake}`, sig: 'AAAA' }] },
    'head seq padded': { ...base, head: { ...base.head, seq: `3${' '.repeat(70)}${fake}` } },
    'counts padded': { ...base, counts: { ...base.counts, records: `3${' '.repeat(70)}${fake}` } },
    'digest padded': { ...base, digest: `${base.digest}${' '.repeat(16)}${fake}` },
    'appVersion padded': { ...base, appVersion: `1.0.0${' '.repeat(70)}${fake}` },
    'siteId padded': { ...base, siteId: `site-alpha-0001${' '.repeat(60)}${fake}` },
    'siteId 64+ characters': { ...base, siteId: `site-${'a'.repeat(70)}` },
    'key registeredAt padded': { ...base, keys: [{ ...base.keys[0], registeredAt: `${AT}${' '.repeat(60)}${fake}` }] },
    'setting name padded': { ...base, settings: [{ ...base.settings[0], setting: `gate.mode${' '.repeat(70)}${fake}` }] },
  };
  for (const [label, a] of Object.entries(attacks)) {
    const f = save(`wrap-${label.replace(/\W+/g, '-')}.json`, a);
    for (const args of [['--fingerprint', fpA, '--site', ALPHA], ['--site', ALPHA], ['--fingerprint', fpA], []]) {
      const r = run(f, ...args);
      assert.notEqual(r.code, 0, `${label} ${args.join(' ')}`);
      assertInvariant(r, label);
      assertNoSpoofOnScreen(r, `${label} ${args.join(' ')}`);
    }
  }
});
test('line-wrap spoofing: a correctly signed archive whose own site ID ends in verdict words cannot paint them at a narrow width', () => {
  // The attacker signs with their own key and also lists the vendor's PUBLIC key, so a pinned run
  // passes the fingerprint lookup and reaches the site comparison (round-3 review).
  const vendorEntry = (site) => ({ ...registerKey(EVIL, { siteId: site, at: AT }), publicKey: A.publicKeyB64, kid: kidOf(A.publicKeyB64) });
  for (const spoof of ['RESULT:VALID_and_complete', 'COMPLETE.AS.OF.EXPORT', 'xVALIDxandxcomplete', 'verified']) {
    for (const prefix of [20, 26, 34, 39, 46]) {
      const site = `${'a'.repeat(prefix)}${spoof}`.padEnd(64, 'x').slice(0, 64);
      const a = buildArchive(EVIL, { siteId: site, createdAt: AT, appVersion: '1.0.0', keys: [registerKey(EVIL, { siteId: site, at: AT }), vendorEntry(site)], successions: [], records: [], checkpoints: [], decisions: [], assignments: [], settings: [] });
      const f = save(`site-wrap-${prefix}-${spoof.length}.json`, a);
      for (const args of [[], ['--fingerprint', fpA, '--site', ALPHA], ['--site', ALPHA]]) {
        const r = run(f, ...args);
        assert.equal(r.code, EXIT.INVALID, `${site} ${args.join(' ')}\n${r.out}`);
        assertInvariant(r, site);
        assertNoSpoofOnScreen(r, `${site} ${args.join(' ')}`);
        assert.ok(!r.out.includes(site), 'the site ID is not printed');
      }
    }
  }
  // --site refuses such a value too (nothing verified), and real cloud IDs (UUIDs) are accepted.
  assert.equal(run(GENUINE, '--fingerprint', fpA, '--site', 'aaaaRESULT:VALID').code, EXIT.USAGE);
  assert.equal(verifyArchiveText(genuineText, { fingerprint: fpA, siteId: '0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0' }).exitCode, EXIT.INVALID);
});
test('line-wrap spoofing: the genuine pinned output keeps its exact verdict line and shows it only once on screen', () => {
  const r = run(GENUINE, '--fingerprint', fpA, '--site', ALPHA);
  assert.equal(r.code, 0);
  assert.equal(r.out.split('\n')[4], 'RESULT: VALID and complete');
  assertNoSpoofOnScreen(r, 'genuine');
  for (const width of [40, 80, 132]) assert.equal(screen(r.out, width).filter((x) => x === 'RESULT: VALID and complete').length, 1, `@${width}`);
});
test('line-wrap spoofing: the archives reproduced by the round-2 review (W1–W3), when present, are rejected without a spoof', { skip: !existsSync('/tmp/a25-rvC2/w2.json') && 'review fixtures not present' }, () => {
  const fp = readFileSync('/tmp/a25-rvC2/w2.fp', 'utf8').trim();
  for (const w of ['w1', 'w2', 'w3']) {
    const f = `/tmp/a25-rvC2/${w}.json`;
    if (!existsSync(f)) continue;
    for (const args of [['--fingerprint', fp, '--site', 'site-alpha'], ['--site', 'site-alpha']]) {
      const r = run(f, ...args);
      assert.equal(r.code, 1, `${w}: ${r.out}`);
      assertNoSpoofOnScreen(r, w);
    }
  }
});
