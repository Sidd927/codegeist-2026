// Stage B privacy hardening: structured identifiers are redacted before anything derived from work-item
// text or AI output is stored, shown or copied into a decision, and fields nothing needs are not kept.
// SYNTHETIC identifiers only (reserved example domain, test card number, UK drama-range phone number),
// chosen to be distinctive so a leak is easy to find.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { identifierRanges, redactIdentifiers, redactedExcerpt, redactExcerpt, sanitizeResult, sanitizeSignalSet, sanitizeDecisionDetail, containsRedaction } from '../src/core/redact.js';
import { excerptOf, MAX_EXCERPT_CHARS } from '../src/core/evidence.js';
import { validateExtraction } from '../src/core/extraction/schema.js';
import { analyse } from '../src/core/analyse.js';
import { buildScreeningText } from '../src/core/screening-text.js';
import { materialChange, signalSetOf, decisionIdOf } from '../src/core/review.js';
import { verifyArchive } from '../src/core/ledger.js';
import { presentResult } from '../src/backend/services/presenter.js';
import { sanitise, errorFacts } from '../src/backend/lib/logger.js';
import { screeningIdOf } from '../src/backend/services/screening.js';
import { world, adf, REV1, ADMIN, APPROVE, nextRid, decision } from './world.mjs';
import { storedScreening } from './legacy.mjs';

const EMAIL = 'zq.marker.7731@a25-synthetic.example';
const EMAIL2 = 'yx.marker.4417@a25-synthetic.example';
const PHONE = '+44 20 7946 0991';
const CARD = '4111 1111 1111 1111';
/** Fragments that must never appear in anything Article25 stores or returns (other than the Jira text itself). */
const RAW = ['zq.marker', 'yx.marker', 'marker.7731', '7731@', 'a25-synthetic', '7946 0991', '7946', '4111 1111', '41111111'];
const leaks = (x) => {
  const s = typeof x === 'string' ? x : JSON.stringify(x);
  return RAW.filter((r) => s.includes(r));
};
const NOINV = { configured: false, approvedVendors: [], projectCategories: [] };
const NONE = { categories: [], criteria: [], recipients: [], transfers: [], retention: [], purposes: [], no_personal_data_statement: [], data_subjects: [], open_questions: [], change_type: 'new_processing' };

// ---- the redaction itself --------------------------------------------------------------------------
test('redaction: email, phone, card, long numbers and IP addresses become markers; one string can hold several', () => {
  const s = `Mail ${EMAIL}, call ${PHONE} or (020) 7946-0018, card ${CARD}, account 12345678901234, ip 192.168.10.20.`;
  assert.equal(redactIdentifiers(s), 'Mail [email], call [phone] or [phone], card [card], account [number], ip [ip].');
  assert.deepEqual(identifierRanges(s).map((r) => r.kind), ['email', 'phone', 'phone', 'card', 'number', 'ip']);
});
test('redaction: whitespace, brackets and punctuation around identifiers are kept; the identifier is not', () => {
  assert.equal(redactIdentifiers(`<${EMAIL}>; (${PHONE}).`), '<[email]>; ([phone]).');
  assert.equal(redactIdentifiers(`\t${EMAIL}\n`), '\t[email]\n');
  assert.equal(redactIdentifiers(`mailto:${EMAIL}?subject=x`), 'mailto:[email]?subject=x');
  assert.equal(redactIdentifiers(`"${EMAIL}",'${EMAIL2}'`), '"[email]",\'[email]\'');
});
test('redaction: disguised identifiers are still found (invisible characters, full-width forms, percent-encoding, other digit scripts)', () => {
  assert.equal(redactIdentifiers('zq.marker\u200B7731@a25-synthetic.example'), '[email]');
  assert.equal(redactIdentifiers('zq.marker.7731\u00AD@a25-synthetic.example'), '[email]');
  assert.equal(redactIdentifiers('zq.marker.7731＠a25-synthetic.example'), '[email]');
  assert.equal(redactIdentifiers('https://x.example/u?e=zq.marker.7731%40a25-synthetic.example'), 'https://x.example/u?e=[email]');
  assert.equal(redactIdentifiers('Tel ０２０７９４６０９９１'), 'Tel [phone]');
  assert.equal(redactIdentifiers('رقم ٠٢٠٧٩٤٦٠٩٩١'), 'رقم [phone]'); // Arabic-Indic digits
  assert.equal(redactIdentifiers('+44\u200B20 7946 0991'), '[phone]');
});
test('redaction (review 1): more disguises are found: entity and small at signs, full-width dots, mathematical digits, tag characters, comma, underscore and spaced-dash separators', () => {
  for (const [input, want] of [
    ['zq.marker.7731&#64;a25-synthetic.example', '[email]'], ['zq.marker.7731&#x40;a25-synthetic.example', '[email]'], ['zq.marker.7731&commat;a25-synthetic.example', '[email]'],
    ['zq.marker.7731﹫a25-synthetic.example', '[email]'], ['zq.marker.7731＠a25-synthetic．example', '[email]'], ['zq.marker.7731@a25-synthetic。example', '[email]'],
    ['zq.marker.7731@a25-syn\u{E0020}thetic.example', '[email]'], ['call 𝟎𝟐𝟎𝟕𝟗𝟒𝟔𝟎𝟗𝟗𝟏', 'call [phone]'],
    ['call 020 - 7946 - 0991', 'call [phone]'], ['call 0207,946,0991', 'call [phone]'], ['call 0207_946_0991', 'call [phone]'],
  ]) assert.equal(redactIdentifiers(input), want, JSON.stringify(input));
});
test('redaction (review 1): separate values written side by side are not merged into one masked number', () => {
  for (const s of ['Since 2019 10000 users', 'ISO 27001 2022', 'on 2026-12-10 10:30', 'Period 2026-01-01–2026-12-31', 'Retain 2026-01-01 / 2026-12-31', 'from 10/12/2026-11/12/2026', 'Version 2.3.10.1 of the SDK', 'Up to 1,000,000 users', 'Delete on 2026-12-10 1000 records remain']) {
    assert.equal(redactIdentifiers(s), s, s);
  }
  assert.equal(redactIdentifiers('server 10.0.0.1 and 999.1.1.1'), 'server [ip] and 999.1.1.1');
  // Documented limit: a number split by a line break is judged in parts (the part with 7+ digits is masked).
  assert.equal(redactIdentifiers('call +44 20\n7946 0991'), 'call +44 20\n[number]');
});
test('redaction (review 2): a group that looks like a year never splits a card or phone number', () => {
  // Deterministic sample: every 16-digit Visa-style number with a year group in each position, and
  // US-style numbers ending or containing a year.
  const luhnComplete = (d15) => {
    for (let c = 0; c <= 9; c++) {
      const d = `${d15}${c}`;
      let sum = 0;
      for (let i = 0; i < 16; i++) {
        let x = Number(d[15 - i]);
        if (i % 2) x = x * 2 > 9 ? x * 2 - 9 : x * 2;
        sum += x;
      }
      if (sum % 10 === 0) return d;
    }
    return null;
  };
  let checked = 0;
  for (let year = 1990; year <= 2030; year++) {
    for (const pos of [1, 2]) {
      const groups = ['4539', '7812', '3456', '120'];
      groups[pos] = String(year);
      const d = luhnComplete(groups.join(''));
      const card = d.match(/.{4}/g).join(' ');
      assert.equal(redactIdentifiers(`card ${card} ok`), 'card [card] ok', card);
      checked++;
    }
    for (const p of [`212 555 ${year}`, `(212) ${year} 555`, `555 ${year} 1234`]) assert.ok(!/\d{3}/.test(redactIdentifiers(`call ${p}`)), p);
  }
  assert.ok(checked > 80);
  // Every group looks like a year: the card is still judged whole first.
  assert.equal(redactIdentifiers('card 2019 2021 2023 2027'), 'card [card]');
});
test('redaction (review 2): marks and other invisible or full-width characters do not hide an identifier; ranges never overlap', () => {
  for (const [input, want] of [
    ['zq.marker\uFE0F.7731@a25-synthetic.example', '[email]'], ['zq.marke\u0301r.7731@a25-synthetic.example', '[email]'], ['zq.marker.7731\u034F@a25-synthetic.example', '[email]'],
    ['zq.marker.7731&#064;a25-synthetic.example', '[email]'], ['zq.marker.7731&#X40;a25-synthetic.example', '[email]'],
    ['call ０２０－７９４６－０９９１', 'call [phone]'], ['call 0207\t946\t0991', 'call [phone]'], ['call 0207\u3000946\u30000991', 'call [phone]'], ['call 0207 -- 946 -- 0991', 'call [phone]'],
    ['call 020794.600', 'call [phone]'], ['card 4,111,111,111,111,111', 'card [number]'], ['firmware 192.168.1.10', 'firmware [ip]'], ['10。0。0。12', '[ip]'],
  ]) assert.equal(redactIdentifiers(input), want, JSON.stringify(input));
  const r = identifierRanges('a@b.com@c.org and x@y.org');
  for (let k = 1; k < r.length; k++) assert.ok(r[k].start >= r[k - 1].end, JSON.stringify(r));
  assert.deepEqual(leaks(redactIdentifiers(`${EMAIL}@${EMAIL2}`)), []);
});
test('redaction (review 3): an address glued to following text is still found; the suffix stays', () => {
  for (const [input, want] of [
    ['Bitte die zq.marker.7731@a25-synthetic.example-Adresse verwenden', 'Bitte die [email]-Adresse verwenden'],
    ['the zq.marker.7731@a25-synthetic.example-based flow', 'the [email]-based flow'],
    ['zq.marker.7731@a25-synthetic.example1', '[email]1'],
    ['zq.marker.7731@mail-01.a25-synthetic.example ok', '[email] ok'],
    ['zq.marker.7731@a25-synthetic.example.', '[email].'],
  ]) assert.equal(redactIdentifiers(input), want, input);
  for (const s of ['node@24.1.0', 'user@localhost', 'a@b..com']) assert.equal(redactIdentifiers(s), s);
});
test('redaction (review 3): dates beside counts, ranges and long versions are kept; card-like grouping still wins', () => {
  for (const s of ['On 2026-12-03 15000 records are deleted', 'ISO 27701 2019 2022', 'from 2019 - 2026', 'between 2019–2026', 'season 2025/2026', '1000–2000 users', '100 - 500 shoppers', 'Chrome version 120.0.6099.109', 'Version: 2.3.10.1']) {
    assert.equal(redactIdentifiers(s), s, s);
  }
  // A plain dash between two numbers is how many phone numbers are written: masked.
  assert.equal(redactIdentifiers('call 2345-6789'), 'call [number]');
  assert.equal(redactIdentifiers('Amex 3782 822463 10005'), 'Amex [card]');
});
test('redaction (review 4): punctuation runs after an address, phone-like ranges, descending years and weak version cues', () => {
  for (const [input, want] of [
    [`mail ${EMAIL}...or call`, 'mail [email]...or call'], [`Kontakt: ${EMAIL}..Bitte`, 'Kontakt: [email]..Bitte'], [`${EMAIL}。。次`, '[email]。。次'], [`${EMAIL}..${EMAIL2}`, '[email]..[email]'],
    ['hotline 0800 – 5512', 'hotline [phone]'], ['hotline 0100 – 2000', 'hotline [phone]'], ['call 2345 – 6789', 'call [number]'], ['range 2026-2019', 'range [number]'],
    ['Ver 192.168.1.10', 'Ver [ip]'], ['v 06.12.34.56.78', 'v [phone]'], ['v 4111.1111.1111.1111', 'v [number]'], [`${EMAIL}.version 10.0.0.12`, '[email] [ip]'],
  ]) {
    assert.equal(redactIdentifiers(input), want, input);
    assert.equal(redactIdentifiers(want), want, want);
  }
  for (const s of ['Version 2.3.10.1 of the SDK', 'node v24.11.1', 'v2.3.10.1', 'a@b..com']) assert.equal(redactIdentifiers(s), s, s);
});
test('redaction (review 5): a word with a digit beside an identifier does not exempt it; codes and brackets behave', () => {
  for (const [input, want] of [
    ['IPv4 203.0.113.7', 'IPv4 [ip]'], ['eth0 192.168.1.10', 'eth0 [ip]'], ['VPN gateway vpn1 203.0.113.7', 'VPN gateway vpn1 [ip]'],
    ['Tel1 020 7946 0991', 'Tel1 [phone]'], ['call 020 7946 0991 9am', 'call [phone] 9am'], ['mobile +44 7700 900123 3rd floor', 'mobile [phone] 3rd floor'],
    ['customer 1234567 2nd request', 'customer [number] 2nd request'], ['card4111 1111 1111 1111', 'card[card]'],
    ['(2026-12-10)', '(2026-12-10)'], ['(2019–2026)', '(2019–2026)'], ['(1,000,000 users)', '(1,000,000 users)'], ['(020) 7946 0991', '[phone]'],
    ['v 192.168.001.010', 'v [ip]'], ['see INC0012345 now', 'see INC0012345 now'],
  ]) {
    assert.equal(redactIdentifiers(input), want, input);
    assert.equal(redactIdentifiers(want), want, want);
  }
});
// ---- Stage B continuation: multi-pass behaviour, codes beside dates, glued phones --------------------
const SETTLE = 'INC0012345 2026-12-10 0151 5550199'; // synthetic: a ticket code, a date and a phone number
const PHONE_RAW = ['5550199', '0151 5550199', '0151 555'];
const noPhone = (x) => PHONE_RAW.filter((r) => (typeof x === 'string' ? x : JSON.stringify(x)).includes(r));
test('Test A (multi-pass): the phone number goes, the code and date stay; a layout that needs a second scan is settled; scanning the result again changes nothing', () => {
  const once = redactIdentifiers(SETTLE);
  assert.equal(once, 'INC0012345 2026-12-10 [phone]');
  assert.deepEqual(noPhone(once), []);
  // What the persistence paths do: scan again, and again on read. The stored form is stable.
  const twice = redactIdentifiers(once);
  const thrice = redactIdentifiers(twice);
  assert.deepEqual([twice, thrice], [once, once]);
  // The same through the stored-result sanitiser, in a field that is stored: its second and third
  // application leave the representation unchanged, and no raw digit survives in any copy.
  const res = { findings: [{ id: 'f1', kind: 'external_sharing', signal: SETTLE, evidence: { start: 0, end: 5, excerpt: SETTLE } }], purposes: [{ description: SETTLE, evidence: { start: 0, end: 5, excerpt: SETTLE } }] };
  const a = sanitizeResult(res);
  assert.deepEqual([sanitizeResult(a), sanitizeResult(sanitizeResult(a))], [a, a]);
  assert.deepEqual(noPhone(a), []);
  assert.equal(a.findings[0].signal, 'INC0012345 2026-12-10 [phone]');
  // Offsets and codes are untouched, so the outcome cannot change.
  assert.deepEqual([a.findings[0].evidence.start, a.findings[0].evidence.end], [0, 5]);
  // A layout where ONE scan is not enough: the first scan masks only the 16-digit run and leaves the
  // 12-digit group of the code visible; the second masks it. The settle loop in redactIdentifiers does
  // that, so the stored form is already final and nothing of the number survives.
  const LAYOUT = 'Ref INC201920191111 0151 4111411141111111x end';
  const first = identifierRanges(LAYOUT);
  const scan1 = first.reduceRight((acc, r) => `${acc.slice(0, r.start)}[${r.kind}]${acc.slice(r.end)}`, LAYOUT);
  assert.equal(scan1, 'Ref INC201920191111 0151 [number]x end'); // after one scan: still visible
  assert.ok(scan1.includes('201920191111'));
  const settled = redactIdentifiers(LAYOUT);
  assert.equal(settled, 'Ref INC[number] [number]x end');
  assert.equal(settled.includes('201920191111'), false);
  assert.equal(redactIdentifiers(settled), settled);
  assert.equal(sanitizeResult(sanitizeResult({ findings: [{ id: 'f', kind: 'retention', signal: LAYOUT, evidence: null }] })).findings[0].signal, settled);
  // No universal claim: this is a tested property of the layouts below, not a proof.
  for (const layout of ['INC0012345 2026-12-10 0151 5550199 9am', '2019 INC0012345 0151 5550199', 'Q4 0151 5550199 2x 2026-12-10', `${EMAIL} INC0012345 ${PHONE}`]) {
    const r1 = redactIdentifiers(layout);
    assert.equal(redactIdentifiers(r1), r1, layout);
    assert.deepEqual([...noPhone(r1), ...leaks(r1)], [], layout);
  }
});
test('Test B (code beside a date or number): privacy-first and documented. A code stays; a long number beside it goes; a code that is part of one long number is masked with it', () => {
  // Kept: nothing identifying in these.
  for (const s of ['INC0012345 2026-12-10', 'REQ1234567 2026-12-10 REQ7654321', 'INC0012345 2026', 'INC0012345 12 34', 'ticket INC0012345, due 2026-12-10']) assert.equal(redactIdentifiers(s), s, s);
  // The number beside the code is masked, the code is not.
  assert.equal(redactIdentifiers('INC0012345 2345678'), 'INC0012345 [number]');
  assert.equal(redactIdentifiers('ticket INC0012345, due 2026-12-10, call 0151 5550199'), 'ticket INC0012345, due 2026-12-10, call [phone]');
  // Conservative on purpose: letters glued to digits that run on, through spaces or a dash, into further
  // digit groups ("x7169377 1687 241h") look like one long number, so they are masked WITH their letters'
  // digits ("x[number]h"). A genuine code written that way loses its digits; a real identifier cannot
  // hide in it. This is the documented false positive; do not weaken it to keep every code-like string.
  assert.equal(redactIdentifiers('x7169377 1687 241h'), 'x[number]h');
  assert.equal(redactIdentifiers('INC60149567 - 260792'), 'INC[number]');
  assert.deepEqual(leaks(redactIdentifiers('x7169377 1687 241h')), []);
});
test('Test C (glued phone): the whole number is masked and labelled a phone, not a card; the neighbouring words are not cut', () => {
  for (const [input, want] of [
    ['Tel1 020 6337 1605 2x', 'Tel1 [phone] 2x'], ['Q4 0151 5550199 2x', 'Q4 [phone] 2x'], ['call 020 7946 0991 9am', 'call [phone] 9am'], ['node2 212 555 0147 1st', 'node2 [number] 1st'],
  ]) {
    const out = redactIdentifiers(input);
    assert.equal(out, want, input);
    assert.ok(!/\d{3}/.test(out.replace(/INC\d+/g, '')), `no 3-digit run survives: ${out}`);
    assert.ok(!out.includes('[card]'), out);
  }
  // A 13+ digit glued run that is not a valid card is a number, never a card: the label follows Luhn.
  assert.equal(redactIdentifiers('acct1 12345678901234 2x'), 'acct1 [number] 2x');
  // A real card number glued to a word is still a card, whole.
  assert.equal(redactIdentifiers('card4111 1111 1111 1111'), 'card[card]');
  // Sampled sweep: glued UK-style numbers never survive and are never labelled a card.
  let seed = 99;
  const next = () => (seed = (seed * 1103515245 + 12345) % 2147483648);
  for (let n = 0; n < 1500; n++) {
    const d = (k) => Array.from({ length: k }, () => next() % 10).join('');
    const phone = `020 ${7000 + (next() % 1000)} ${d(4)}`;
    const out = redactIdentifiers(`Tel1 ${phone} 2x`);
    assert.equal(out, 'Tel1 [phone] 2x', phone);
  }
});
test('redaction (review 3): scanning the output again changes nothing, also for identifiers written back to back (tested on samples, not proven)', () => {
  for (const s of ['10.0.0.1+١123451', `${EMAIL}0207 946 0991`, `10.0.0.1${PHONE}`]) {
    const once = redactIdentifiers(s);
    assert.equal(redactIdentifiers(once), once, s);
    assert.deepEqual(leaks(once), [], s);
  }
  const pieces = [EMAIL, PHONE, CARD, '10.0.0.1', '𝟏', '١', '&#64;', '%40', '\u200B', '+', '-', ' ', '\n', '1', '2019', 'x', 'é', '😀', '。', '－'];
  let seed = 7;
  const next = () => (seed = (seed * 1103515245 + 12345) % 2147483648);
  for (let n = 0; n < 3000; n++) {
    let s = '';
    for (let k = next() % 8; k >= 0; k--) s += pieces[next() % pieces.length];
    const once = redactIdentifiers(s);
    assert.equal(redactIdentifiers(once), once, JSON.stringify(s));
    const r = identifierRanges(s);
    for (let k = 1; k < r.length; k++) assert.ok(r[k].start >= r[k - 1].end, JSON.stringify(s));
  }
});
test('redaction: Unicode text around identifiers is untouched', () => {
  assert.equal(redactIdentifiers(`İstanbul ofisi: ${EMAIL} 👋 東京`), 'İstanbul ofisi: [email] 👋 東京');
  assert.equal(redactIdentifiers('Kundendaten für München'), 'Kundendaten für München');
});
test('redaction: useful, non-identifying values are kept (vendors, dates, versions, packages, counts under 7 digits, decimals)', () => {
  for (const s of ['Stripe, Twilio, ReplayCloud and Google Analytics', 'Keep for 90 days, then delete', 'from 2026-12-10 to 31/12/2027 or 10.12.2026', 'node@24.1.0, @scope/pkg@1.2.3, v8.5.1', 'Up to 250000 shoppers', 'Rate 12.5 and 249999.99', 'SHOP-123 and RFC 5322', 'support@ alone', 'a@b']) {
    assert.equal(redactIdentifiers(s), s, s);
  }
});
test('redaction: values that could confuse a pattern engine are treated as plain text', () => {
  const s = `$& $1 \\d+ (a|b)* [email] .* ${EMAIL} ^$`;
  assert.equal(redactIdentifiers(s), '$& $1 \\d+ (a|b)* [email] .* [email] ^$');
  assert.equal(containsRedaction('[email]'), true);
  assert.equal(containsRedaction('[e-mail]'), false);
});
test('redaction: very short, empty, non-string and very long inputs', () => {
  for (const s of ['', '@', '+', '1', 'a@', '@b.co']) assert.equal(redactIdentifiers(s), s);
  for (const v of [null, undefined, 42, { a: 1 }]) assert.equal(redactIdentifiers(v), v);
  const long = `${'word '.repeat(6000)}${EMAIL} ${'1 '.repeat(5000)}`;
  const t0 = Date.now();
  const out = redactIdentifiers(long);
  assert.ok(Date.now() - t0 < 1000, 'linear time on 40,000 characters');
  assert.deepEqual(leaks(out), []);
  for (const worst of ['a@'.repeat(16000), '1'.repeat(32000), '%40'.repeat(10000), '+('.repeat(16000)]) {
    const t = Date.now();
    identifierRanges(worst);
    assert.ok(Date.now() - t < 1000, `pathological input: ${worst.slice(0, 6)}…`);
  }
});
test('redaction is idempotent', () => {
  const s = `Mail ${EMAIL}, call ${PHONE}, card ${CARD}`;
  assert.equal(redactIdentifiers(redactIdentifiers(s)), redactIdentifiers(s));
  assert.equal(redactExcerpt(redactExcerpt(`to ${EMAIL.slice(0, 20)}…`)), redactExcerpt(`to ${EMAIL.slice(0, 20)}…`));
});

// ---- excerpts: redact BEFORE cutting, and across the edges of the quoted span ---------------------------
test('excerpt: an email entirely inside the excerpt is replaced', () => {
  const t = `Send the export to ${EMAIL} weekly.`;
  assert.equal(excerptOf(t, 0, t.length), 'Send the export to [email] weekly.');
});
test('excerpt: an email crossing the 120-character cut never leaves a fragment', () => {
  for (let at = 100; at <= 125; at++) {
    const t = `${'x'.repeat(at)} ${EMAIL} and more words to make the quoted span longer than the limit allows.`;
    const e = excerptOf(t, 0, t.length);
    assert.ok(e.length <= MAX_EXCERPT_CHARS, `${at}: ${e.length}`);
    assert.deepEqual(leaks(e), [], `${at}: ${e}`);
    assert.ok(/(\[email\]|x )/.test(e.slice(-12)) || e.endsWith('…'), e);
  }
});
test('excerpt: a phone number crossing the cut never leaves a fragment', () => {
  for (let at = 100; at <= 125; at++) {
    const t = `${'y'.repeat(at)} ${PHONE} is the escalation line for the whole support rota this quarter.`;
    const e = excerptOf(t, 0, t.length);
    assert.ok(e.length <= MAX_EXCERPT_CHARS);
    assert.deepEqual(leaks(e), [], `${at}: ${e}`);
    assert.ok(!/\d{2,}…$/.test(e), e);
  }
});
test('excerpt: an identifier crossing the START or END of the quoted span is replaced as a whole', () => {
  const t = `Forward to ${EMAIL} and call ${PHONE} today.`;
  const s = t.indexOf(EMAIL);
  assert.equal(excerptOf(t, s + 5, s + 20), '[email]'); // the quote is the middle of the address
  assert.equal(excerptOf(t, 0, s + 9), 'Forward to [email]'); // the quote ends inside it
  const p = t.indexOf(PHONE);
  assert.equal(excerptOf(t, p + 4, t.length), '[phone] today.');
});
test('excerpt: markers are never cut, and text without identifiers is exactly the 1.0.0 excerpt', () => {
  const t = `${'z'.repeat(114)} ${EMAIL}`;
  const e = redactedExcerpt(t, 0, t.length, 120);
  assert.ok(e === `${'z'.repeat(114)} …` || e.endsWith('[email]'), e);
  const plain = 'a'.repeat(400);
  assert.equal(excerptOf(plain, 0, 400), `${'a'.repeat(119)}…`);
  assert.equal(excerptOf('short text', 0, 10), 'short text');
});
test('excerpt: fragments stored by an earlier build (cut before redaction) are masked when read', () => {
  assert.equal(redactExcerpt('mails the file to zq.marker.7731@a25-synth…'), 'mails the file to [email]…');
  assert.equal(redactExcerpt('escalate via +44 20 79…'), 'escalate via [number]…');
  assert.equal(redactExcerpt('call 020 7946 09…'), 'call [phone]…');
  assert.equal(redactExcerpt('keep for 30 days…'), 'keep for 30 days…');
  assert.equal(redactExcerpt('version 1.2…'), 'version 1.2…');
});

// ---- the extraction boundary (AI and rule-based output) ------------------------------------------------
const TEXT = `Send the weekly churn export with customer emails to Acme Insights via ${EMAIL}. Escalations go to ${PHONE}. The test card ${CARD} must be masked in the logs.`;
const AI_RAW = {
  ...NONE,
  categories: [{ value: 'contact', basis: 'explicit', evidence_quote: 'customer emails' }, { value: 'identifiers', basis: 'explicit', evidence_quote: `via ${EMAIL.slice(0, 16)}` }, { value: 'financial', basis: 'explicit', evidence_quote: `test card ${CARD}` }],
  recipients: [{ name: EMAIL, external: true, evidence_quote: `via ${EMAIL}` }, { name: 'Acme Insights', external: true, evidence_quote: 'Acme Insights' }],
  transfers: [{ destination: `US office (${PHONE})`, evidence_quote: `Escalations go to ${PHONE}` }],
  retention: [{ period: `until card ${CARD} expires`, evidence_quote: `The test card ${CARD}` }],
  purposes: [{ description: `Email churn data to ${EMAIL} weekly`, evidence_quote: 'weekly churn export' }],
  data_subjects: [`${EMAIL} and other customers`, 'shoppers'],
  open_questions: [{ question: `May ${EMAIL} (phone ${PHONE}) receive customer emails?`, topic: 'third_party' }],
};
test('schema: AI free text is redacted at validation; quotes stay verbatim for verification; data_subjects is not kept', () => {
  const v = validateExtraction(AI_RAW);
  assert.equal(v.malformed, false);
  assert.deepEqual(v.signals.recipients.map((r) => r.name), ['[email]', 'Acme Insights']);
  assert.equal(v.signals.transfers[0].destination, 'US office ([phone])');
  assert.equal(v.signals.retention[0].period, 'until card [card] expires');
  assert.equal(v.signals.purposes[0].description, 'Email churn data to [email] weekly');
  assert.equal(v.signals.openQuestions[0].question, 'May [email] (phone [phone]) receive customer emails?');
  assert.equal(v.signals.recipients[0].quote, `via ${EMAIL}`); // verbatim: needed to find it in the text
  assert.equal('dataSubjects' in v.signals, false);
});
test('analysis: AI-assisted and rule-based results hold no identifier anywhere, keep their findings, and do not keep dataSubjects', () => {
  const st = buildScreeningText({ summary: 'Weekly churn export', description: adf(TEXT) });
  const ai = analyse(st, AI_RAW, 'ai', NOINV, 'm');
  assert.equal(ai.ok, true);
  assert.deepEqual(leaks(ai.result), [], JSON.stringify(ai.result).slice(0, 400));
  assert.equal('dataSubjects' in ai.result, false);
  assert.equal(ai.quality.rejected, 0); // every quote still verified against the real text
  const ext = ai.result.findings.filter((f) => f.kind === 'external_sharing').map((f) => f.signal);
  assert.deepEqual(ext.sort(), ['Acme Insights', '[email]']); // the vendor name stays useful
  assert.ok(ai.result.findings.some((f) => f.kind === 'international_transfer' && f.signal === 'US office ([phone])'));
  assert.ok(ai.result.findings.find((f) => f.evidence?.excerpt?.includes('[email]')));
  const rules = analyse(st, null, 'rules', NOINV);
  assert.deepEqual(leaks(rules.result), []);
  assert.equal('dataSubjects' in rules.result, false);
});
test('analysis: the outcome and the rule trace do not change because of redaction', () => {
  const st = buildScreeningText({ summary: 'Weekly churn export', description: adf(TEXT) });
  const plainRaw = JSON.parse(JSON.stringify(AI_RAW).replaceAll(EMAIL, 'Acme Mailer').replaceAll(EMAIL.slice(0, 16), 'Acme Mai').replaceAll(PHONE, 'the hotline').replaceAll(CARD, 'one card'));
  const plainSt = buildScreeningText({ summary: 'Weekly churn export', description: adf(TEXT.replaceAll(EMAIL, 'Acme Mailer').replaceAll(PHONE, 'the hotline').replaceAll(CARD, 'one card')) });
  const a = analyse(st, AI_RAW, 'ai', NOINV, 'm').result;
  const b = analyse(plainSt, plainRaw, 'ai', NOINV, 'm').result;
  assert.deepEqual([a.outcome, a.trace, a.criteria], [b.outcome, b.trace, b.criteria]);
});
test('sanitizeResult: covers every stored free-text field of a result written by an earlier build, and is idempotent', () => {
  const old = {
    outcome: 'REVIEW_REQUIRED', rulesVersion: 'r1.0.0', reasons: [{ ruleId: 'R-VENDOR', outcome: 'REVIEW_REQUIRED', params: { count: 1 } }], trace: [], criteria: [],
    dataSubjects: [EMAIL],
    purposes: [{ description: `send to ${EMAIL}`, evidence: { start: 0, end: 5, excerpt: `to ${EMAIL.slice(0, 22)}…` }, provenance: 'ai' }],
    findings: [
      { id: 'f1', kind: 'external_sharing', signal: EMAIL, evidence: { start: 0, end: 5, excerpt: `via ${EMAIL}` } },
      { id: 'f2', kind: 'international_transfer', signal: `office ${PHONE}`, evidence: null },
      { id: 'f3', kind: 'retention', signal: `until ${CARD}`, evidence: { start: 1, end: 2, excerpt: `card ${CARD}` } },
      { id: 'f4', kind: 'question', signal: 'third_party', question: `Can ${EMAIL} get it?`, evidence: null },
      { id: 'f5', kind: 'personal_data', signal: 'contact', evidence: { start: 3, end: 9, excerpt: 'customer emails' } },
    ],
  };
  const s = sanitizeResult(old);
  assert.deepEqual(leaks(s), []);
  assert.equal('dataSubjects' in s, false);
  assert.deepEqual(s.findings.map((f) => f.signal), ['[email]', 'office [phone]', 'until [card]', 'third_party', 'contact']);
  assert.deepEqual([s.findings[0].evidence.start, s.findings[0].evidence.end, s.reasons], [0, 5, old.reasons]); // offsets and codes untouched
  assert.deepEqual(sanitizeResult(s), s);
  assert.deepEqual(leaks(presentResult({ screening_id: 'x', outcome: old.outcome, mode: 'rules', result: old, quality: {} })), []);
});

// ---- signal sets and materiality ----------------------------------------------------------------------
test('signal sets: recipients and transfers are stored redacted; a redacted value always counts as new (fail safe)', () => {
  const set = signalSetOf({ outcome: 'REVIEW_REQUIRED', findings: [{ kind: 'external_sharing', signal: EMAIL }, { kind: 'external_sharing', signal: 'Stripe' }, { kind: 'international_transfer', signal: `office ${PHONE}` }], criteria: [] });
  assert.deepEqual([set.recipients, set.transfers], [['[email]', 'stripe'], ['office [phone]']]);
  // Approved with "[email]"; re-checked with "[email]": it may be a different address, so it is material.
  assert.equal(materialChange(set, set).material, true);
  assert.deepEqual(materialChange(set, set).added, { recipients: ['[email]'], transfers: ['office [phone]'] });
  // Values without identifiers compare exactly as before.
  const plain = { ...set, recipients: ['stripe'], transfers: [] };
  assert.equal(materialChange(plain, plain).material, false);
  assert.deepEqual(sanitizeSignalSet({ outcome: 'CLEAR', categories: ['contact'], criteria: [], recipients: [EMAIL.toUpperCase()], transfers: [] }).recipients, ['[email]']);
});

// ---- persistence: screening rows, decisions, history, exports ------------------------------------------
function aiWith(raw) {
  const ai = { mode: 'ok', calls: 0 };
  ai.chat = async () => {
    ai.calls++;
    if (ai.mode === 'unavailable') throw new Error('upstream unavailable');
    if (ai.mode === 'malformed') return { choices: [{ message: { content: 'no tool call' } }], usage: { prompt_tokens: 900, completion_tokens: 20 } };
    return { choices: [{ message: { tool_calls: [{ function: { name: 'report_privacy_signals', arguments: JSON.stringify(ai.raw ?? raw) } }] } }], usage: { prompt_tokens: 1200, completion_tokens: 300 } };
  };
  return ai;
}
const storedScreenings = (w) => [...w.fake.scr.values()];
const storedDecisions = (w) => w.fake.dec;
async function exported(w) {
  const desk = w.desk(ADMIN);
  const x = await desk.exportArchive(ADMIN);
  let text = '';
  for (let i = 0; i < x.chunks; i++) text += (await desk.transferChunk({ transferId: x.transferId, idx: i }, ADMIN)).data;
  return JSON.parse(text);
}
async function setup(chat = null) {
  const w = await world({ sod: 'off', chat });
  w.issues[10001].summary = 'Weekly churn export';
  w.issues[10001].description = adf(TEXT);
  await w.screen(10001);
  return w;
}
test('persistence (AI-assisted): screening rows, decision signal sets, invalidation details, history, inbox, record bundles and exports hold no identifier', async () => {
  const ai = aiWith(AI_RAW);
  const w = await setup(ai.chat);
  assert.equal(ai.calls, 1);
  assert.deepEqual(leaks(storedScreenings(w)), []);
  assert.equal(storedScreenings(w)[0].mode, 'ai');
  await decision(w, REV1, 'SHOP-1', APPROVE);
  assert.deepEqual(JSON.parse(storedDecisions(w)[0].signal_set).recipients, ['[email]', 'acme insights']);
  // An edit (new address): re-checked, and the approval is invalidated (the redacted recipient cannot be
  // shown to be the approved one). The system record's detail is redacted too.
  w.issues[10001].description = adf(TEXT.replace(EMAIL, EMAIL2));
  ai.raw = JSON.parse(JSON.stringify(AI_RAW).replaceAll(EMAIL, EMAIL2));
  await w.screen(10001);
  const sys = storedDecisions(w).at(-1);
  assert.deepEqual([sys.kind, sys.decision], ['system', 'APPROVAL_INVALIDATED']);
  assert.deepEqual(JSON.parse(sys.detail).added.recipients, ['[email]']);
  assert.deepEqual(leaks(storedDecisions(w)), []);
  assert.deepEqual(leaks(storedScreenings(w)), []);
  // What reviewers and admins get back (the Jira text itself is shown only to people who can open it).
  const ws = await w.desk(REV1).workspace('SHOP-1', REV1);
  assert.deepEqual(leaks({ screening: ws.screening, review: ws.review }), []);
  assert.deepEqual(leaks(await w.desk(REV1).inbox({}, REV1)), []);
  assert.deepEqual(leaks(await w.desk(REV1).decisionRecord({ issueKey: 'SHOP-1', seq: 1 }, REV1)), []);
  const archive = await exported(w);
  assert.deepEqual(leaks(archive), []);
  assert.equal(verifyArchive(archive, { siteId: w.siteId, anchors: [{ publicKey: archive.keys[0].publicKey }], decisionIdOf }).status, 'complete');
});
test('persistence (rule-based, invalid AI output, AI unavailable): no route stores an identifier', async () => {
  for (const mode of ['rules', 'malformed', 'unavailable']) {
    const ai = aiWith(AI_RAW);
    ai.mode = mode;
    const w = await setup(mode === 'rules' ? null : ai.chat);
    const rows = storedScreenings(w);
    assert.equal(rows.length, 1, mode);
    assert.equal(rows[0].mode, 'rules', mode);
    assert.deepEqual(leaks(rows), [], mode);
    assert.equal('dataSubjects' in rows[0].result, false, mode);
    await decision(w, REV1, 'SHOP-1', APPROVE);
    assert.deepEqual(leaks(storedDecisions(w)), [], mode);
  }
});
/** A screening exactly as an earlier build stored it: unredacted free text, a cut excerpt fragment, dataSubjects. */
function unredactedResult(st) {
  const r = analyse(st, AI_RAW, 'ai', NOINV, 'claude-haiku-5-5').result;
  const raw = JSON.parse(JSON.stringify(r));
  raw.dataSubjects = [`${EMAIL} and other customers`];
  for (const f of raw.findings) {
    if (f.kind === 'external_sharing' && f.signal === '[email]') f.signal = EMAIL;
    if (f.kind === 'question') f.question = `May ${EMAIL} receive customer emails?`;
    if (f.evidence?.excerpt?.includes('[email]')) f.evidence.excerpt = `via ${EMAIL.slice(0, 21)}…`;
  }
  return raw;
}
test('reuse: a stored screening written by an earlier build (same text and version) is reused, but nothing unredacted reaches a decision or a reader', async () => {
  const ai = aiWith(AI_RAW);
  const w = await world({ sod: 'off', chat: ai.chat });
  w.issues[10001].summary = 'Weekly churn export';
  w.issues[10001].description = adf(TEXT);
  const st = buildScreeningText(w.issues[10001]);
  const pv = analyse(st, AI_RAW, 'ai', NOINV, 'claude-haiku-5-5').result.pipelineVersion;
  const old = unredactedResult(st);
  assert.notDeepEqual(leaks(old), []); // the fixture really is unredacted
  await storedScreening(w, 10001, { fp: st.fingerprint, text: st.text, pipelineVersion: pv, result: old });
  w.fake.scr.get(screeningIdOf('10001', st.fingerprint, pv)).mode = 'ai';
  // A re-check of the unchanged text reuses the stored screening (no AI call, no new row).
  await w.screen(10001);
  assert.equal(ai.calls, 0);
  assert.equal(w.fake.scr.size, 1);
  // Readers see it redacted; a new decision on it stores only redacted values.
  const ws = await w.desk(REV1).workspace('SHOP-1', REV1);
  assert.deepEqual(leaks(ws.screening), []);
  assert.equal(ws.screening.result.findings.find((f) => f.kind === 'question').question, 'May [email] receive customer emails?');
  assert.ok(ws.screening.result.findings.some((f) => f.excerpt === 'via [email]…'));
  assert.deepEqual(leaks(await w.desk(REV1).inbox({}, REV1)), []);
  await decision(w, REV1, 'SHOP-1', APPROVE);
  assert.deepEqual(leaks(storedDecisions(w)), []);
  // The stored row itself is not rewritten (historical data is changed only with the owner's approval).
  assert.notDeepEqual(leaks([...w.fake.scr.values()]), []);
});
test('history: decisions stored by an earlier build keep their ids, records, verification and exports; carried-over sets are redacted', async () => {
  const w = await world({ sod: 'off' });
  w.issues[10001].summary = 'Weekly churn export';
  w.issues[10001].description = adf(TEXT);
  await w.screen(10001);
  const v = await w.fake.repos.workItems.getView('10001');
  // An approval exactly as an earlier build wrote it: an unredacted signal set and the decision id it had.
  const d = { issueId: '10001', seq: 1, requestId: nextRid(), kind: 'human', decision: 'APPROVED', rationale: APPROVE.rationale, conditions: [], questions: [], decidedBy: REV1, decidedAt: w.clock(), screeningId: v.screening.screening_id, fp: v.row.screened_fp, pipelineVersion: v.screening.pipeline_version, outcome: v.screening.outcome, signalSet: { outcome: v.screening.outcome, categories: ['contact'], criteria: [], recipients: [EMAIL.toLowerCase()], transfers: [] }, detail: null };
  const id = decisionIdOf(d);
  assert.ok(await w.fake.repos.decisions.insert({ ...d, decisionId: id }));
  await w.ledgerFor().anchor(await w.fake.repos.decisions.latest('10001'));
  const before = JSON.stringify(w.fake.dec[0]);
  assert.equal((await w.desk(ADMIN).verifyLedger(ADMIN)).status, 'verified');
  // Shown redacted, verifiable as stored: the redacted fields are not part of the decision id or the record.
  const bundle = await w.desk(REV1).decisionRecord({ issueKey: 'SHOP-1', seq: 1 }, REV1);
  assert.deepEqual(leaks(bundle), []);
  assert.equal(bundle.decision.decision_id, id);
  assert.equal(decisionIdOf({ issueId: bundle.decision.issue_id, seq: bundle.decision.seq, kind: bundle.decision.kind, decision: bundle.decision.decision, rationale: bundle.decision.rationale, conditions: bundle.decision.conditions, questions: bundle.decision.questions, decidedBy: bundle.decision.decided_by, decidedAt: bundle.decision.decided_at, screeningId: bundle.decision.screening_id, fp: bundle.decision.fp, pipelineVersion: bundle.decision.pipeline_version, outcome: bundle.decision.outcome }), id);
  // Exports carry stored rows as stored (no silent rewrite) and still verify completely.
  const archive = await exported(w);
  assert.equal(verifyArchive(archive, { siteId: w.siteId, anchors: [{ publicKey: archive.keys[0].publicKey }], decisionIdOf }).status, 'complete');
  assert.equal(JSON.stringify(w.fake.dec[0]), before);
  // A non-material edit carries the approval over: the copied signal set is stored redacted.
  w.issues[10001].summary = 'Weekly churn export (v2)';
  await w.screen(10001);
  const sys = w.fake.dec.at(-1);
  assert.equal(sys.kind, 'system');
  assert.deepEqual(leaks(sys), [], sys.signal_set);
  assert.equal(JSON.stringify(w.fake.dec[0]), before);
  assert.equal((await w.desk(ADMIN).verifyLedger(ADMIN)).status, 'verified');
});
test('history: an invalidation record stored by an earlier build with unredacted details is shown redacted, and stays verifiable', async () => {
  const w = await setup();
  const v = await w.fake.repos.workItems.getView('10001');
  const base = { issueId: '10001', fp: v.row.screened_fp, screeningId: v.screening.screening_id, pipelineVersion: v.screening.pipeline_version, outcome: v.screening.outcome, conditions: [], questions: [] };
  const human = { ...base, seq: 1, requestId: nextRid(), kind: 'human', decision: 'APPROVED', rationale: APPROVE.rationale, decidedBy: REV1, decidedAt: w.clock(), signalSet: { outcome: base.outcome, categories: [], criteria: [], recipients: [], transfers: [] }, detail: null };
  const sys = { ...base, seq: 2, requestId: nextRid(), kind: 'system', decision: 'APPROVAL_INVALIDATED', rationale: null, decidedBy: null, decidedAt: w.clock() + 1, signalSet: { outcome: base.outcome, categories: [], criteria: [], recipients: [EMAIL], transfers: [`office ${PHONE}`] }, detail: { basedOnSeq: 1, carried: 'APPROVED', added: { recipients: [EMAIL], transfers: [`office ${PHONE}`] }, escalated: false, from: base.outcome, to: base.outcome } };
  for (const d of [human, sys]) {
    assert.ok(await w.fake.repos.decisions.insert({ ...d, decisionId: decisionIdOf(d) }));
    await w.ledgerFor().anchor(await w.fake.repos.decisions.latest('10001'));
  }
  const ws = await w.desk(REV1).workspace('SHOP-1', REV1);
  assert.deepEqual(ws.review.decisions[0].detail.added, { recipients: ['[email]'], transfers: ['office [phone]'] });
  assert.deepEqual(leaks(ws.review), []);
  assert.deepEqual(leaks(await w.desk(REV1).decisionRecord({ issueKey: 'SHOP-1', seq: 2 }, REV1)), []);
  assert.equal((await w.desk(ADMIN).verifyLedger(ADMIN)).status, 'verified');
});
// Test D: the synthetic layout from the continuation brief, through the REAL services and fake repositories.
const D_TEXT = `Send the weekly churn export to Acme Insights. Ticket INC0012345 2026-12-10 0151 5550199, owner ${EMAIL}.`;
const D_RAW = ['5550199', '0151 5550199', 'zq.marker', '7731@', 'a25-synthetic'];
const dLeaks = (x) => D_RAW.filter((r) => (typeof x === 'string' ? x : JSON.stringify(x)).includes(r));
test('Test D (persisted output): screening result, decision signal_set, detail.added, reviewer views, record bundle and export hold no raw identifier, and a second pass changes nothing', async () => {
  const raw = {
    ...NONE,
    categories: [{ value: 'contact', basis: 'explicit', evidence_quote: 'weekly churn export' }],
    recipients: [{ name: `Acme ${EMAIL} 0151 5550199`, external: true, evidence_quote: 'Acme Insights' }, { name: 'Acme Insights', external: true, evidence_quote: 'Acme Insights' }],
    transfers: [{ destination: 'office 0151 5550199', evidence_quote: 'Ticket INC0012345 2026-12-10 0151 5550199' }],
    purposes: [{ description: `Export to ${EMAIL}`, evidence_quote: 'weekly churn export' }],
    open_questions: [{ question: 'Who may call 0151 5550199 about INC0012345 2026-12-10?', topic: 'third_party' }],
    data_subjects: ['0151 5550199'],
  };
  const ai = aiWith(raw);
  const w = await world({ sod: 'off', chat: ai.chat });
  w.issues[10001].summary = 'Weekly churn export';
  w.issues[10001].description = adf(D_TEXT);
  await w.screen(10001);
  assert.equal(ai.calls, 1);
  // 1. The stored screening: redacted, and sanitising it again changes nothing.
  const [row] = storedScreenings(w);
  assert.equal(row.mode, 'ai');
  assert.deepEqual(dLeaks(row), []);
  assert.deepEqual(sanitizeResult(row.result), row.result);
  assert.deepEqual(sanitizeResult(sanitizeResult(row.result)), row.result);
  assert.equal(row.result.findings.some((f) => f.kind === 'international_transfer' && f.signal === 'office [phone]'), true);
  assert.equal(row.result.findings.some((f) => (f.evidence?.excerpt ?? '').includes('INC0012345 2026-12-10 [phone]')), true); // the code and date stay readable
  // 2. A human decision: signal_set holds no raw value and is stable under a second pass.
  await decision(w, REV1, 'SHOP-1', APPROVE);
  const human = storedDecisions(w)[0];
  const set1 = JSON.parse(human.signal_set);
  assert.deepEqual(dLeaks(human), []);
  assert.deepEqual(sanitizeSignalSet(set1), set1);
  assert.equal(set1.recipients.includes('acme insights'), true);
  // 3. An edit that changes the text: the system record's detail.added is redacted and stable.
  w.issues[10001].description = adf(D_TEXT.replace(EMAIL, EMAIL2));
  ai.raw = JSON.parse(JSON.stringify(raw).replaceAll(EMAIL, EMAIL2));
  await w.screen(10001);
  const sys = storedDecisions(w).at(-1);
  assert.deepEqual([sys.kind, sys.decision], ['system', 'APPROVAL_INVALIDATED']);
  const detail = JSON.parse(sys.detail);
  assert.deepEqual(dLeaks(sys), []);
  assert.deepEqual(sanitizeDecisionDetail(detail), detail);
  assert.deepEqual(sanitizeSignalSet(JSON.parse(sys.signal_set)), JSON.parse(sys.signal_set));
  assert.equal(detail.added.recipients.some((r) => r.includes('[email]')), true);
  // 4. Everything a reviewer or admin receives, and the export.
  const ws = await w.desk(REV1).workspace('SHOP-1', REV1);
  assert.deepEqual(dLeaks({ screening: ws.screening, review: ws.review }), []);
  assert.deepEqual(dLeaks(await w.desk(REV1).inbox({}, REV1)), []);
  assert.deepEqual(dLeaks(await w.desk(REV1).decisionRecord({ issueKey: 'SHOP-1', seq: 2 }, REV1)), []);
  const archive = await exported(w);
  assert.deepEqual(dLeaks(archive), []);
  assert.equal(verifyArchive(archive, { siteId: w.siteId, anchors: [{ publicKey: archive.keys[0].publicKey }], decisionIdOf }).status, 'complete');
  // 5. Scanning every stored string once more finds nothing left to mask.
  const strings = [];
  const walk = (v) => (typeof v === 'string' ? strings.push(v) : v && typeof v === 'object' ? Object.values(v).forEach(walk) : undefined);
  walk(storedScreenings(w).map((r) => r.result));
  walk(storedDecisions(w).map((d) => [JSON.parse(d.signal_set), d.detail ? JSON.parse(d.detail) : null]));
  for (const str of strings) assert.equal(redactIdentifiers(str), str, str);
});
test('reviewer-entered text is stored exactly as written (it is part of the signed decision), and the form says so', async () => {
  const w = await setup();
  const rationale = 'Reviewed with the vendor on their call; details in the DPA register.';
  await decision(w, REV1, 'SHOP-1', { decision: 'APPROVED', rationale });
  assert.equal(w.fake.dec[0].rationale, rationale);
  const { copy } = await import('../frontend/src/shared/copy/en.js');
  assert.match(copy.desk?.decision?.rationaleHint ?? copy.review?.decision?.rationaleHint ?? JSON.stringify(copy).match(/"rationaleHint":"([^"]*)"/)[1], /not redacted|exported|personal data/i);
});

// ---- logs --------------------------------------------------------------------------------------------
test('logs: identifiers cannot pass the allow-listed log fields, and error messages lose identifier tokens', () => {
  const f = sanitise({ evt: 'x', code: EMAIL, reason: PHONE, outcome: CARD, issueId: 'SHOP-1', shape: `a.${EMAIL}`, mode: 'ai', note: EMAIL });
  assert.deepEqual(f, { evt: 'x', mode: 'ai' });
  const e = Object.assign(new Error(`Lookup failed for ${EMAIL} at ${PHONE} with card ${CARD}`), { name: 'Error' });
  const facts = sanitise({ evt: 'y', ...errorFacts(e) });
  assert.deepEqual(leaks(facts), []);
  assert.equal(facts.errKind, 'Lookup_failed_for_at_with');
  assert.equal('errno' in facts, false); // a 4-digit group of the phone number is not an error number
  const sqlErr = Object.assign(new Error("Error 1062: Duplicate entry '7946' for key"), { name: 'ForgeSQLError' });
  assert.equal(sanitise({ evt: 'z', ...errorFacts(sqlErr) }).errno, 1062);
  assert.equal(sanitise({ evt: 'z', ...errorFacts(Object.assign(new Error('x'), { errno: 1213 })) }).errno, 1213);
});
test('materiality (review 2): a same-text re-check of an older approval whose recipient is an address is invalidated (fail safe) and says why', async () => {
  const w = await setup();
  const v = await w.fake.repos.workItems.getView('10001');
  // An approval by an earlier build, whose signal set kept the address.
  const d = { issueId: '10001', seq: 1, requestId: nextRid(), kind: 'human', decision: 'APPROVED', rationale: APPROVE.rationale, conditions: [], questions: [], decidedBy: REV1, decidedAt: w.clock(), screeningId: v.screening.screening_id, fp: v.row.screened_fp, pipelineVersion: 't1.r1.0.0.f2.noai', outcome: v.screening.outcome, signalSet: { outcome: v.screening.outcome, categories: [], criteria: [], recipients: [EMAIL], transfers: [] }, detail: null };
  assert.ok(await w.fake.repos.decisions.insert({ ...d, decisionId: decisionIdOf(d) }));
  await w.ledgerFor().anchor(await w.fake.repos.decisions.latest('10001'));
  // The re-check of the same text, now with a redacted recipient.
  const result = { ...v.screening.result, findings: [...v.screening.result.findings, { id: 'fx', kind: 'external_sharing', signal: '[email]', evidence: null }] };
  await w.reviewFor(null).onScreeningCompleted({ issueId: '10001', screening: { screeningId: v.screening.screening_id, fp: v.row.screened_fp, outcome: v.screening.outcome, result, pipelineVersion: v.screening.pipeline_version } });
  const sys = await w.fake.repos.decisions.latest('10001');
  assert.deepEqual([sys.decision, sys.detail.reason, sys.detail.redactedCompare, sys.detail.added.recipients], ['APPROVAL_INVALIDATED', 'UPDATED_CHECK', true, ['[email]']]);
  const ws = await w.desk(REV1).workspace('SHOP-1', REV1);
  assert.equal(ws.review.decisions[0].detail.redactedCompare, true);
  assert.deepEqual(leaks(w.fake.dec.at(-1)), []); // the new system record (the first row is the earlier build's, unchanged)
});
