#!/usr/bin/env node
// Offline verifier for Article25 decision archives (signed exports from Settings → Decision record).
//
//   node scripts/verify-archive.mjs <archive.json> --fingerprint "<fingerprint>" --site <site ID>
//
// WHAT IT IS. It runs without Jira, Forge, network access, credentials or any secret. It is NOT an
// independently implemented verifier: it runs Article25's own verification code (src/core/ledger.js,
// src/core/review.js) on Node's built-in crypto. A bug in that shared code would affect the app and
// this script alike. What it removes is the need to trust the running app, its database or its
// operators: only the archive file, this code and a fingerprint you saved yourself are involved.
//
// WHAT A RESULT MEANS. Five separate facts; only the first four can be checked from the file:
//   1. Integrity      every signature, hash link, checkpoint, count and decision row verifies.
//   2. Origin         the archive is signed by the key whose fingerprint you pinned (--fingerprint),
//                     or by an older key that key vouches for through a signed succession. Keys
//                     inside the archive are never trusted just because they are there.
//   3. Site           the archive belongs to the installation you name (--site). One signing key
//                     can sign the archives of several installations, so a matching fingerprint
//                     alone does not identify the site; every record and signature names its site.
//   4. Completeness   every signed record and decision row up to the head, AS OF EXPORT.
//   5. Freshness      NOT provable from the file: a genuine older export verifies just as well.
//                     Compare its head seq and digest with Article25 Settings or a newer export.
//
// EXIT CODES (only 0 means "verified"):
//   0  verified: integrity, pinned origin and the expected site all check out
//   1  not valid: tampered, forged, inconsistent, not an archive, wrong pin or wrong site
//   2  usage error: nothing was verified (bad or missing option, empty or malformed value,
//      duplicate option, missing or unreadable file)
//   3  not verified: internally consistent, but origin (no --fingerprint) or site (no --site) was
//      not checked. Never treat 3 as success.
//
// Legacy (pre-M5, HMAC) records are verified through their hash links up to an Ed25519-signed
// attestation checkpoint; the legacy HMAC key is optional (--legacy-key-env VAR reads it from env).
import { readFileSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { verifyArchive, fingerprintOf, kidOf, ARCHIVE_FORMAT, ARCHIVE_VERSION } from '../src/core/ledger.js';
import { decisionIdOf } from '../src/core/review.js';

export const EXIT = Object.freeze({ VERIFIED: 0, INVALID: 1, USAGE: 2, UNVERIFIED: 3 });
export const USAGE = 'usage: node scripts/verify-archive.mjs <archive.json> --fingerprint "<fingerprint>" --site <site ID> [--legacy-key-env VAR]';

/** The fingerprint as 64 lower-case hex digits (spaces and colons ignored), or null if malformed. */
export function normaliseFingerprint(f) {
  if (typeof f !== 'string') return null;
  const n = f.replace(/[\s:]+/g, '').toLowerCase();
  return /^[0-9a-f]{64}$/.test(n) ? n : null;
}
// A site ID is an Atlassian cloud ID (a UUID, 36 characters); test sites use short names. Nothing else
// is accepted, so a site ID carries no spaces, control characters or escapes, and is short enough that
// the line naming it ("Archive site: " + 64 characters) never wraps on an 80-column terminal. On a
// narrower terminal its tail starts a screen row of its own, so it may not contain verdict words
// either (a UUID never does): "x…xRESULT:VALID_and_complete" would otherwise read as a result.
const VERDICTISH = /result|valid|verif|complete/i;
const validSite = (s) => typeof s === 'string' && /^[A-Za-z0-9._:-]{1,64}$/.test(s) && !VERDICTISH.test(s);
// ---- output safety ----------------------------------------------------------------------------------
// Everything printed from the archive is attacker-controlled until verified. Values are printed only
// in their expected shape, and every printed line has control, format and line-separator characters
// escaped, so an archive cannot start a line, move the cursor, hide text (ANSI) or reorder it (bidi).
// Only the verifier itself writes a line that starts with "RESULT".
// Escaped: control, format, line/paragraph separators and every space other than U+0020 (U+3000,
// NBSP, …); runs of plain spaces are collapsed, so nothing can be padded to a terminal's line end.
const UNSAFE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]|(?! )\p{Zs}/gu;
const safe = (v, max = 300) => {
  const t = String(v).replace(UNSAFE, (c) => `\\u{${c.codePointAt(0).toString(16)}}`).replace(/ {3,}/g, (m) => ` [${m.length} spaces] `);
  return t.length > max ? `${t.slice(0, max)}…` : t;
};
// ---- archive shape ---------------------------------------------------------------------------------
// Checked BEFORE anything is verified or printed: every field the verifier prints, or puts into an
// error message, must have the shape Article25 writes. Free text from the archive (rationales,
// conditions, notes) is never printed. A field of the wrong shape makes the archive NOT VALID with a
// fixed message that names the field by its position only.
const HEX64 = /^[0-9a-f]{64}$/;
const KID = /^k[0-9a-f]{16}$/;
const ISSUE_ID = /^[0-9]{1,20}$/;
const LEGACY_ISSUE = /^(?:[0-9]{1,20}|[A-Z][A-Z0-9_]{0,99}-[0-9]{1,20})$/;
const B64 = /^[A-Za-z0-9+/]{1,400}={0,2}$/;
const STATES = new Set(['APPROVED', 'APPROVED_WITH_CONDITIONS', 'REJECTED', 'NEEDS_MORE_INFORMATION', 'APPROVAL_INVALIDATED', 'APPROVAL_RECONFIRMED']);
const posInt = (v) => Number.isSafeInteger(v) && v >= 1;
const nonNegInt = (v) => Number.isSafeInteger(v) && v >= 0;
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isIso = (v) => typeof v === 'string' && ISO.test(v);
// Text of a string or number field; anything else (an object, possibly with a hostile toString) is ''.
const str = (v) => (typeof v === 'string' || typeof v === 'number' ? String(v) : '');
/** The first shape problem as a fixed, safe message, or null. */
export function archiveShapeProblem(a) {
  const list = (name, check) => {
    if (!Array.isArray(a[name])) return `${name} is not a list`;
    for (let i = 0; i < a[name].length; i++) {
      const e = a[name][i];
      if (!isObj(e)) return `${name}[${i}] is not an object`;
      const field = check(e);
      if (field) return `${name}[${i}].${field} does not have the expected form`;
    }
    return null;
  };
  if (!isIso(a.createdAt)) return 'createdAt does not have the expected form';
  if (typeof a.appVersion !== 'string' || !/^[0-9A-Za-z.+-]{1,40}$/.test(a.appVersion)) return 'appVersion does not have the expected form';
  if (!isObj(a.head) || !nonNegInt(a.head.seq) || !HEX64.test(str(a.head.hash))) return 'head does not have the expected form';
  if (!isObj(a.counts) || !['records', 'decisions', 'assignments', 'settings'].every((k) => nonNegInt(a.counts[k]))) return 'counts does not have the expected form';
  if (!HEX64.test(str(a.digest))) return 'digest does not have the expected form';
  if (!isObj(a.signature) || !KID.test(str(a.signature.kid)) || typeof a.signature.sig !== 'string' || !B64.test(a.signature.sig)) return 'signature does not have the expected form';
  return list('keys', (k) => (!KID.test(str(k.kid)) ? 'kid' : k.alg !== 'Ed25519' ? 'alg' : typeof k.publicKey !== 'string' || !B64.test(k.publicKey) ? 'publicKey' : !isIso(k.registeredAt) ? 'registeredAt' : typeof k.selfSig !== 'string' || !B64.test(k.selfSig) ? 'selfSig' : null))
    ?? list('successions', (x) => (!KID.test(str(x.fromKid)) ? 'fromKid' : !KID.test(str(x.toKid)) ? 'toKid' : !isIso(x.at) ? 'at' : typeof x.toSig !== 'string' || !B64.test(x.toSig) ? 'toSig' : x.fromSig !== null && x.fromSig !== undefined && (typeof x.fromSig !== 'string' || !B64.test(x.fromSig)) ? 'fromSig' : null))
    ?? list('checkpoints', (c) => (!nonNegInt(c.seq) ? 'seq' : !HEX64.test(str(c.hash)) ? 'hash' : !KID.test(str(c.kid)) ? 'kid' : !isIso(c.at) ? 'at' : !['attestation', 'export'].includes(c.purpose) ? 'purpose' : typeof c.sig !== 'string' || !B64.test(c.sig) ? 'sig' : null))
    ?? list('records', (r) => (!posInt(r.seq) ? 'seq' : ![2, 3].includes(r.v) ? 'v' : !HEX64.test(str(r.decisionId)) ? 'decisionId' : !HEX64.test(str(r.hash)) ? 'hash' : !HEX64.test(str(r.prevHash)) ? 'prevHash' : !STATES.has(r.state) ? 'state'
      : r.v === 3 ? (!ISSUE_ID.test(str(r.issueId)) ? 'issueId' : !KID.test(str(r.kid)) ? 'kid' : null) : (!LEGACY_ISSUE.test(str(r.issueKey)) ? 'issueKey' : null)))
    ?? list('decisions', (d) => (!ISSUE_ID.test(str(d.issue_id)) ? 'issue_id' : !posInt(d.seq) ? 'seq' : !HEX64.test(str(d.decision_id)) ? 'decision_id' : !STATES.has(d.decision) ? 'decision' : !['human', 'system'].includes(d.kind) ? 'kind' : null))
    ?? list('assignments', (x) => (!ISSUE_ID.test(str(x.issue_id)) ? 'issue_id' : !posInt(x.seq) ? 'seq' : null))
    ?? list('settings', (x) => (typeof x.setting !== 'string' || !/^[a-z0-9_.]{1,40}$/.test(x.setting) ? 'setting' : !posInt(x.seq) ? 'seq' : null));
}
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;
const when = (v) => (typeof v === 'string' && ISO.test(v) ? v : 'unknown (no valid timestamp)');
const int = (v) => (Number.isSafeInteger(v) && v >= 0 ? String(v) : '?');
const keyId = (publicKey) => kidOf(publicKey); // derived from the key itself, never the archive's claimed kid
const usage = (message) => ({ ok: false, state: 'usage', exitCode: EXIT.USAGE, lines: [`USAGE ERROR: ${message}`, USAGE, 'RESULT: NOTHING VERIFIED'], report: null });
const invalid = (lines, report = null) => ({ ok: false, state: 'invalid', exitCode: EXIT.INVALID, lines: [...lines, 'RESULT: NOT VALID'], report });

/**
 * Pure entry point (the CLI and the tests use it). `fingerprint` and `siteId`: undefined/null = not
 * given; an empty or malformed value is a usage error, never "not given".
 * Returns { state, exitCode, lines, report, ok }. `state` is 'verified' | 'invalid' | 'usage' |
 * 'unverified_origin' | 'unverified_site'. Decide trust on `exitCode === 0` (or `state`), never on
 * `ok`: `ok` only says the archive is not invalid (kept for compatibility).
 */
export function verifyArchiveText(text, opts = {}) {
  let r;
  try {
    r = verifyArchiveTextUnsafe(text, opts);
  } catch {
    // Any archive the checks above did not anticipate: NOT VALID with a fixed message, never a crash.
    r = invalid(['error: the archive has a structure this verifier cannot check']);
  }
  // Last line of defence: no printed line can contain a control, format or line-separator character.
  return { ...r, lines: r.lines.map((l) => safe(l, 2000)) };
}
function verifyArchiveTextUnsafe(text, { fingerprint = null, siteId = null, hmacKey = null } = {}) {
  const pinGiven = fingerprint !== null && fingerprint !== undefined;
  const siteGiven = siteId !== null && siteId !== undefined;
  const pin = pinGiven ? normaliseFingerprint(fingerprint) : null;
  if (pinGiven && pin === null) return usage(String(fingerprint).trim() === '' ? '--fingerprint is empty. Pass the fingerprint saved from Settings (a missing pin never falls back to trusting the archive).' : '--fingerprint is not a fingerprint: expected 64 hexadecimal digits (spaces and colons are ignored).');
  if (siteGiven && !validSite(siteId)) return usage('--site is empty or not a site ID.');
  let archive;
  try {
    archive = JSON.parse(String(text).replace(/^\uFEFF/, '')); // a byte-order mark (some editors add one) is not content
  } catch {
    return invalid(['NOT VALID: the file is not JSON']);
  }
  if (!archive || typeof archive !== 'object' || Array.isArray(archive)) return invalid(['NOT VALID: the file is not an Article25 archive']);
  if (archive.format !== ARCHIVE_FORMAT || archive.formatVersion !== ARCHIVE_VERSION) return invalid([`NOT VALID: unsupported archive format or version (expected ${ARCHIVE_FORMAT} version ${ARCHIVE_VERSION})`]);
  if (!validSite(archive.siteId)) return invalid(['NOT VALID: the archive does not name its site']);
  const shape = archiveShapeProblem(archive);
  if (shape) return invalid([`NOT VALID: the archive is malformed: ${shape}`]);
  const lines = [];
  const keys = Array.isArray(archive.keys) ? archive.keys : [];
  let anchors;
  if (pin) {
    const k = keys.find((x) => typeof x?.publicKey === 'string' && normaliseFingerprint(fingerprintOf(x.publicKey)) === pin);
    if (!k) {
      return invalid([
        'NOT VALID: no key in the archive matches the pinned fingerprint.',
        'If this archive was exported before a key rotation, pin the fingerprint that was current then (Settings lists every key of the record).',
      ]);
    }
    anchors = [{ publicKey: k.publicKey }];
    lines.push(`Trust anchor: pinned key ${keyId(k.publicKey)}`);
  } else {
    const k = keys.find((x) => x?.kid === archive.signature?.kid);
    anchors = k && typeof k.publicKey === 'string' ? [{ publicKey: k.publicKey }] : [];
    lines.push('WARNING: no --fingerprint given. Trusting the key named in the archive itself.');
    if (anchors.length) lines.push(`Archive key ${keyId(k.publicKey)} fingerprint: ${fingerprintOf(k.publicKey)} (compare with your records)`);
  }
  // The expected site, when given, is what every signature is checked against: a record, key entry
  // or archive signature made for another site never verifies.
  if (siteGiven && archive.siteId !== siteId) {
    return invalid([...lines, `Archive site: ${archive.siteId}`, `Expected site: ${siteId}`, 'error: the archive belongs to a different site than --site']);
  }
  const site = siteGiven ? siteId : archive.siteId;
  let report;
  try {
    report = verifyArchive(archive, { siteId: site, anchors, hmacKey, decisionIdOf });
  } catch {
    // Structurally broken (e.g. null entries, absurd nesting): not an archive this code can check.
    return invalid([...lines, `Site: ${site}`, 'NOT VALID: the archive is malformed (its structure cannot be checked)']);
  }
  lines.push(`Site: ${site}`);
  lines.push(`Created: ${when(report.createdAt)} · head seq ${int(report.head?.seq)} · ${int(report.counts?.records)} records · ${int(report.counts?.decisions)} decisions`);
  if (report.legacy?.count) lines.push(`Legacy (HMAC) records: ${int(report.legacy.count)}, verified by ${safe(report.legacy.verifiedBy, 20)}`);
  // Without a pin the "anchor" is only the key the archive names for itself: never called trusted.
  for (const k of report.keys ?? []) lines.push(`Key ${safe(k.kid, 40)}: ${k.trusted && !pin && k.how === 'anchor' ? 'named by the archive itself (not pinned)' : k.trusted ? `${pin ? 'trusted' : 'consistent'} (${safe(k.how, 20)}${k.how === 'succession' ? (k.endorsedByPredecessor ? ', handover co-signed' : ', NOT co-signed by the previous key') : ''})` : 'not trusted'}`);
  for (const w of report.warnings) lines.push(`warning: ${safe(w)}`);
  for (const e of report.errors) lines.push(`error: ${safe(e)}`);
  if (report.status === 'invalid') return invalid(lines, report);

  const head = int(report.head?.seq);
  const asOf = report.status === 'complete'
    ? `COMPLETE AS OF EXPORT — HEAD SEQ ${head} (exported ${when(report.createdAt)}, digest ${safe(report.digest, 16).slice(0, 16)}…)`
    : `AS OF EXPORT — HEAD SEQ ${head} (exported ${when(report.createdAt)}); ${int(report.pending)} decision(s) were not yet signed then`;
  const fresh = 'FRESHNESS NOT PROVEN — this is the record as it was at export time; a newer export may exist. Compare the head seq and digest with Article25 Settings → Decision record.';
  if (!pin) {
    return {
      ok: true, state: 'unverified_origin', exitCode: EXIT.UNVERIFIED, report,
      lines: [...lines, 'Anyone can build an internally consistent archive with their own key. Pin the fingerprint saved from Settings with --fingerprint.', ...(siteGiven ? [] : ['The site was not checked either (no --site).']), 'RESULT: NOT VERIFIED — internally consistent, but its origin is not proven'],
    };
  }
  if (!siteGiven) {
    return {
      ok: true, state: 'unverified_site', exitCode: EXIT.UNVERIFIED, report,
      lines: [...lines, 'The site was not checked (no --site): the same key signs archives of other Article25 installations. Pass --site with the site ID of the installation you expect (Settings → Decision record shows it).', 'RESULT: NOT VERIFIED — signed by the pinned key, but the site was not checked'],
    };
  }
  // Fully verified. The first lines and the RESULT line are exactly those of earlier versions.
  const result = report.status === 'complete' ? 'RESULT: VALID and complete' : `RESULT: VALID; ${report.pending} decision(s) were not yet anchored at export time`;
  return { ok: true, state: 'verified', exitCode: EXIT.VERIFIED, report, lines: [...lines, result, asOf, fresh] };
}

const OPTIONS = new Set(['--fingerprint', '--site', '--legacy-key-env']);
/**
 * Strict argument parsing. Every option needs a value (`--opt value` or `--opt=value`); an option may
 * appear only once; anything unknown is an error. Returns { file, opts } or { error }.
 */
export function parseArgs(argv) {
  const opts = {};
  const files = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--help' || a === '-h') return { error: 'help requested', help: true };
    if (a.startsWith('-')) {
      const eq = a.indexOf('=');
      const name = eq > 0 ? a.slice(0, eq) : a;
      if (!OPTIONS.has(name)) return { error: `unknown option ${safe(name, 60)}` };
      if (Object.hasOwn(opts, name)) return { error: `${name} was given more than once` };
      let value;
      if (eq > 0) value = a.slice(eq + 1);
      else {
        if (i + 1 >= argv.length || /^--[a-z]/.test(argv[i + 1])) return { error: `${name} needs a value` };
        value = argv[++i];
      }
      opts[name] = value;
    } else files.push(a);
  }
  if (files.length !== 1) return { error: files.length ? 'give exactly one archive file' : 'no archive file given' };
  return { file: files[0], opts };
}

/** Runs the CLI; returns { code, stdout, stderr } (no process access, so it is testable). */
export function main(argv, env = process.env, read = (f) => readFileSync(f, 'utf8')) {
  const p = parseArgs(argv);
  const fail = (message) => {
    const u = usage(message);
    return { code: u.exitCode, stdout: `${u.lines.at(-1)}\n`, stderr: `${u.lines.slice(0, -1).join('\n')}\n` };
  };
  if (p.help) return { code: EXIT.USAGE, stdout: `${USAGE}\nExit codes: 0 verified · 1 not valid · 2 usage error (nothing verified) · 3 not verified (origin or site not checked)\nRESULT: NOTHING VERIFIED\n`, stderr: '' };
  if (p.error) return fail(p.error);
  const envVar = p.opts['--legacy-key-env'];
  const legacyKey = envVar !== undefined && /^[A-Za-z_][A-Za-z0-9_]*$/.test(envVar) && Object.hasOwn(env, envVar) && typeof env[envVar] === 'string' && env[envVar] !== '' ? env[envVar] : null;
  if (envVar !== undefined && legacyKey === null) return fail(`--legacy-key-env: environment variable ${safe(envVar || '(empty)', 80)} is not set`);
  let text;
  try {
    text = read(p.file);
  } catch (e) {
    return fail(`cannot read ${safe(p.file, 200)} (${safe(e?.code ?? 'error', 40)})`);
  }
  const out = verifyArchiveText(text, { fingerprint: p.opts['--fingerprint'] ?? null, siteId: p.opts['--site'] ?? null, hmacKey: legacyKey });
  if (out.state === 'usage') return { code: out.exitCode, stdout: `${out.lines.at(-1)}\n`, stderr: `${out.lines.slice(0, -1).join('\n')}\n` };
  return { code: out.exitCode, stdout: `${out.lines.join('\n')}\n`, stderr: '' };
}

const isMain = (() => {
  try {
    return Boolean(process.argv[1]) && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();
if (isMain) {
  const r = main(process.argv.slice(2));
  if (r.stderr) process.stderr.write(r.stderr);
  if (r.stdout) process.stdout.write(r.stdout);
  process.exitCode = r.code; // not process.exit(): lets piped output flush completely
}
