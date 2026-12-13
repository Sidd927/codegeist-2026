// Deterministic redaction of STRUCTURED identifiers (Stage B privacy hardening). Pure: no Forge
// imports, no I/O, no AI. One implementation for every stored string Article25 derives from work-item
// text or AI output (evidence excerpts, recipient names, transfer destinations, retention periods,
// purpose descriptions, open questions, decision signal sets).
//
// What it detects, by scanning code points (no backtracking regular expressions over the text; time
// grows with the text length and the number of at signs in it, bounded per at sign; about 150 ms at
// worst on a 32,000-character pathological input, a few milliseconds on ordinary text):
//   [email]   local@domain.tld, also with ＠ or ﹫, a percent-encoded (%40) or HTML-entity (&#64;,
//             &#064;, &#x40;, &commat;) at sign, and full-width or ideographic dots in the domain. An
//             address glued to following text ("jane@firma.de-Adresse", "jane@example.com...next") is
//             found without the suffix.
//   [ip]      dotted IPv4 addresses (each part 0–255)
//   [card]    13 to 19 digits (optionally separated by single spaces or dashes) passing the Luhn check
//   [phone]   7 to 15 digits with a phone cue: a leading +, a parenthesised group, or a leading 0
//   [number]  any other run of 7 or more digits (account, order or reference numbers; counts written
//             with spaces or dots, such as "1 000 000", are masked too: privacy first)
// Digits are any Unicode decimal digits (including full-width and mathematical ones). Invisible
// characters (format characters such as zero-width spaces, soft hyphens and tag characters, other
// default-ignorable code points such as variation selectors, and combining marks) inside an identifier
// do not hide it. Separators inside a number: spaces and tabs, dots, dashes, slashes, parentheses,
// underscores (also their full-width forms), and commas directly between digits; up to 4 in a row.
// A card number with card-like grouping is judged as a whole first.
//
// KEPT on purpose (not identifiers, and useful evidence): dates (2026-12-10, 10/12/2026, 10.12.2026)
// and date ranges; ascending year ranges (2019-2026); ascending number ranges joined by an en dash or
// a spaced dash whose halves have the same length and, from 4 digits on, end in 0 (100 - 500,
// 1000–2000), never one written like a phone number (leading 0, + or parenthesis); a year standing
// beside dates, years or 5+ digit numbers ("Since 2019 10000 users"; so a long number written as
// "12345 2019 67890" is judged in parts); short decimals (12.5, 249999.99); comma-grouped counts of up
// to 12 digits (1,000,000); dotted version numbers right after the word "v" or "version" (parts of
// at most 4 digits, none with a leading zero, at most 12 digits in all; also an IPv4-shaped one,
// "version 2.3.10.1"); and 7–12 digits glued to letters (codes such as "INC0012345"; only the glued
// group: "eth0 192.168.1.10" is still an IP address).
//
// What it does NOT detect: names (including @mention display names), postal addresses, free-form
// descriptions of people, identifiers written out in words ("jane at example dot com"), IPv6
// addresses, numbers split across a line break, or national identifiers without 7 digits. Regular
// expressions cannot recognise names reliably, and Article25 makes no extra AI call to try.
export const MARKERS = Object.freeze({ email: '[email]', ip: '[ip]', card: '[card]', phone: '[phone]', number: '[number]' });
const MARKER_RE = /\[(?:email|ip|card|phone|number)\]/;
/** Does a stored value contain a redaction marker (its identifier is gone, so it compares as unknown)? */
export const containsRedaction = (s) => typeof s === 'string' && MARKER_RE.test(s);

// Invisible inside an identifier: format characters, default-ignorable code points (variation
// selectors, combining grapheme joiner…) and combining marks.
const CF = /^[\p{Cf}\p{Default_Ignorable_Code_Point}\p{M}]$/u;
const DIGIT = /^\p{Nd}$/u;
const LETTER_OR_DIGIT = /^[\p{L}\p{N}]$/u;
const LOCAL = /^[\p{L}\p{N}._%+'-]$/u;
const DOMAIN_CHAR = /^[\p{L}\p{N}-]$/u;
const DOTS = new Set(['.', '\uFF0E', '\u3002', '\uFF61']);
const TLD = /^(?:\p{L}{2,}|xn--[a-z0-9-]+)$/iu;
const NUMBER_SEPARATORS = new Set([' ', '\t', '\u00A0', '\u2009', '\u202F', '\u3000', '.', '-', '_', '\u2010', '\u2011', '\u2012', '\u2013', '\u2014', '\u2015', '\u2212', '\uFE63', '\uFF0D', '\uFF0E', '(', ')', '\uFF08', '\uFF09', '/', '\uFF0F']);
const CARD_SEPARATORS = new Set([' ', '\u00A0', '-']);
const isCf = (c) => c !== undefined && CF.test(c);
const isDigit = (c) => c !== undefined && DIGIT.test(c);

/** Code points of `s` with the UTF-16 offset of each (and one past the end). */
function codePoints(s) {
  const cps = [];
  const off = [];
  for (let i = 0; i < s.length; ) {
    const cp = s.codePointAt(i);
    const ch = String.fromCodePoint(cp);
    cps.push(ch);
    off.push(i);
    i += ch.length;
  }
  off.push(s.length);
  return { cps, off };
}
const asciiDigit = (d) => {
  const n = d.normalize('NFKC');
  return /^[0-9]$/.test(n) ? n : null;
};
function luhn(digits) {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let d = digits.charCodeAt(digits.length - 1 - i) - 48;
    if (i % 2 === 1) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
  }
  return sum % 10 === 0;
}

const ENTITY = /^&(?:#(?:x0*40|0*64);?|commat;)/i;
/** Length (in code points) of an at sign starting at k, or 0: @ ＠ ﹫, %40, &#64; &#064; &#x40; &commat;. */
function atSignAt(cps, k) {
  const c = cps[k];
  if (c === '@' || c === '\uFF20' || c === '\uFE6B') return 1;
  if (c === '%' && cps[k + 1] === '4' && cps[k + 2] === '0') return 3;
  if (c === '&') {
    const m = ENTITY.exec(cps.slice(k, k + 12).join(''));
    if (m) return Array.from(m[0]).length;
  }
  return 0;
}
function emailRanges(cps, out) {
  let floor = 0; // ranges never overlap: a local part cannot reach back into the previous address
  for (let k = 0; k < cps.length; k++) {
    const atLen = atSignAt(cps, k);
    if (!atLen) continue;
    let a = k;
    // Bounds count visible characters only (invisible ones cannot stretch an address past them); the
    // step cap keeps the scan bounded on pathological input.
    for (let n = 0, steps = 0; a > floor && n < 256 && steps < 4096 && (LOCAL.test(cps[a - 1]) || isCf(cps[a - 1])); steps++) if (!isCf(cps[--a])) n++;
    while (a < k && (cps[a] === '.' || cps[a] === "'" || isCf(cps[a]))) a++;
    let hasLocal = false;
    for (let x = a; x < k && !hasLocal; x++) hasLocal = LETTER_OR_DIGIT.test(cps[x]);
    if (!hasLocal) continue;
    let b = k + atLen;
    for (let n = 0, steps = 0; b < cps.length && n < 255 && steps < 4096 && (DOMAIN_CHAR.test(cps[b]) || DOTS.has(cps[b]) || isCf(cps[b])); steps++) if (!isCf(cps[b++])) n++;
    while (b > k + atLen && (DOTS.has(cps[b - 1]) || cps[b - 1] === '-' || isCf(cps[b - 1]))) b--;
    // The address ends after the LAST label (not the first) that can end a domain: all letters (2 or
    // more), a punycode label, or 2+ letters followed by glued-on text ("jane@firma.de-Adresse",
    // "jane@example.com1"), which is then left outside the address. No such label: not an address.
    let end = -1;
    let labelStart = k + atLen;
    let labelIndex = 0;
    for (let x = k + atLen; x <= b; x++) {
      if (x < b && !DOTS.has(cps[x])) continue;
      const label = cps.slice(labelStart, x).filter((c) => !isCf(c)).join('');
      if (!label) break; // an empty label ("…com..next"): the address, if any, ended before it
      if (labelIndex >= 1) {
        if (TLD.test(label)) end = x;
        else {
          const m = /^\p{L}{2,}(?=[-\p{N}])/u.exec(label);
          if (m) {
            let y = labelStart;
            for (let n = 0; n < Array.from(m[0]).length; y++) if (!isCf(cps[y])) n++;
            end = y;
          }
        }
      }
      labelIndex++;
      labelStart = x + 1;
    }
    if (end < 0) continue;
    b = end;
    out.push({ start: a, end: b, kind: 'email' });
    floor = b;
    k = b - 1;
  }
}

const DATE = [/^\d{4}[-./]\d{1,2}[-./]\d{1,2}$/, /^\d{1,2}[-./]\d{1,2}[-./]\d{2,4}$/];
const YEAR = /^(?:19|20)\d{2}$/;
const IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
const DECIMAL = /^(?:0|[1-9]\d{0,5})\.\d{1,3}$/; // a measurement or an amount (12.5, 249999.99), not 0207.9460018 or 020794.600
const THOUSANDS = /^[1-9]\d{0,2}(?:,\d{3}){1,3}(?:\.\d{1,3})?$/; // 1,000,000 or 1,500,000.00 (at most 12 digits: not a card)
const DATE_RANGE_SPLIT = /\s*[\u2013\u2014/]\s*|\s+[-\u2212]\s+/;
const CARD_GROUPS = /^(?:1[3-9]|4,4,4,[1-7]|4,4,4,4,[1-3]|4,6,[45])$/;
// Ranges: two years (2019-2026, 2019 – 2026, 2025/2026), or two equally long ascending numbers joined
// by an en or em dash or a spaced dash (1000–2000, 100 - 500). A plain dash between numbers is not a
// range ("2345-6789" is how many phone numbers are written).
const YEAR_RANGE = /^((?:19|20)\d{2})\s*[-\u2013\u2014\u2212/]\s*((?:19|20)\d{2})$/;
const NUMBER_RANGE = /^(\d{1,6})(?:\s*[\u2013\u2014]\s*|\s+[-\u2212]\s+)(\d{1,6})$/;
const VERSION_CUE = /^(?:v|version)\s*:?\s*$/i; // the whole word before the number (cueText)
const isDate = (x) => DATE.some((re) => re.test(x));
/** The word just before a number (with any spaces or colon after it), for the version cue. Only a
 *  whole word counts: one glued into an address or other token ("x@example.com.version 10.0.0.12")
 *  is not a cue, and neither is one whose start is out of sight. */
const cueText = (s, at) => {
  const w = s.slice(Math.max(0, at - 32), at);
  const m = /(?:^|\s)(\S*\s*)$/.exec(w);
  if (!m || (m.index === 0 && !/^\s/.test(w) && at - 32 > 0)) return '';
  return m[1];
};
const DASH_DATE_RANGE = [/^\d{1,2}([./])\d{1,2}\1\d{2,4}-\d{1,2}\1\d{1,2}\1\d{2,4}$/, /^\d{4}-\d{1,2}-\d{1,2}-\d{4}-\d{1,2}-\d{1,2}$/];

/** ASCII form of a token (invisible characters removed, digits mapped with no ASCII form → 0, other
 *  characters folded with NFKC, so full-width separators compare like ASCII ones). */
const asciiOf = (cps) => cps.filter((c) => !isCf(c)).map((c) => (isDigit(c) ? asciiDigit(c) ?? '0' : DOTS.has(c) ? '.' : c.normalize('NFKC'))).join('');

function classify(cps, before, boundedLeft, boundedRight) {
  const ascii = asciiOf(cps);
  const digits = cps.filter(isDigit).length;
  const ip = IPV4.exec(ascii);
  if (ip && ip.slice(1).every((o) => Number(o) <= 255)) return VERSION_CUE.test(before) && ip.slice(1).every((o) => o === '0' || !o.startsWith('0')) ? null : 'ip';
  if (digits < 7) return null;
  if (isDate(ascii) || DECIMAL.test(ascii) || THOUSANDS.test(ascii)) return null;
  if (digits >= 13 && digits <= 19) {
    const plain = cps.filter((c) => !isCf(c));
    const d = plain.filter(isDigit).map(asciiDigit);
    const cardShaped = plain.every((c) => isDigit(c) || CARD_SEPARATORS.has(c));
    if (d.every(Boolean) && cardShaped && luhn(d.join(''))) return 'card';
  }
  if (digits >= 13) return 'number';
  // 7–12 digits glued to letters are part of a code (e.g. a version or a build id): kept.
  if (!boundedLeft || !boundedRight) return null;
  return /^[+(]/.test(ascii) || /^\(?0/.test(ascii) ? 'phone' : 'number';
}

/**
 * The identifier ranges in one number-like token. A token without a phone cue that contains a date or a
 * year as one of its space-separated groups is several values side by side ("2019 10000 users",
 * "2026-12-10 10:30"): each run between those groups is judged on its own. A date range is kept.
 */
function tokenRanges(cps, i, end, s, off, boundedLeft, boundedRight, out) {
  const tok = cps.slice(i, end);
  const ascii = asciiOf(tok);
  // An opening parenthesis with no closing one inside the token is punctuation ("(2026-12-10)",
  // "(1,000,000 users)"), not a phone cue: judge what follows it. "(020) 7946 0018" keeps its cue.
  if (/^\(/.test(ascii) && !ascii.includes(')') && end - i > 1) return tokenRanges(cps, i + 1, end, s, off, true, boundedRight, out);
  const parts = ascii.split(DATE_RANGE_SPLIT);
  if (parts.length >= 2 && parts.every(isDate)) return;
  const before = cueText(s, off[i]);
  const cue = /^[+(]/.test(ascii) || /^0/.test(ascii);
  if (!cue) {
    // Ranges (never for something written like a phone number: a leading 0, + or parenthesis).
    const yr = YEAR_RANGE.exec(ascii);
    if (yr && Number(yr[1]) < Number(yr[2])) return;
    const nr = NUMBER_RANGE.exec(ascii);
    if (nr && nr[1].length === nr[2].length && Number(nr[1]) < Number(nr[2]) && (nr[1].length < 4 || (nr[1].endsWith('0') && nr[2].endsWith('0')))) return;
  }
  // Version numbers after a cue: dotted parts, the first of at most 4 digits, none with a leading zero.
  if (VERSION_CUE.test(before) && /^(?:0|[1-9]\d{0,3})(?:\.(?:0|[1-9]\d{0,3})){1,4}$/.test(ascii) && (ascii.match(/\d/g) ?? []).length <= 12) return; // version 120.0.6099.109
  if (DASH_DATE_RANGE.some((re) => re.test(ascii))) return; // 10/12/2026-11/12/2026, 2026-01-01-2026-12-31
  // A card number is judged whole first: one of its groups can look like a year ("4539 2019 …"). Only
  // card-like grouping counts (one run, 4-4-4-…, 4-6-5, 4-6-4), so a date beside a count is not a card.
  const whole = classify(tok, before, boundedLeft, boundedRight);
  if (whole === 'card' && CARD_GROUPS.test(ascii.split(/[ \u00A0-]+/).map((g) => g.length).join(','))) {
    out.push({ start: i, end, kind: whole });
    return;
  }
  if (!cue) {
    const groups = [];
    let g = null;
    for (let x = i; x < end; x++) {
      if (/\s/u.test(cps[x])) {
        if (g) groups.push(g);
        g = null;
      } else if (g) g.end = x + 1;
      else g = { start: x, end: x + 1 };
    }
    if (g) groups.push(g);
    // A group stands alone (is a separate value) if it is a date, or a year whose neighbouring groups
    // are all dates, years or 5+ digit numbers ("Since 2019 10000 users", "ISO 27001 2022"). A year
    // between short groups is part of the number ("212 555 2019", "4539 2019 7812 …").
    const text = groups.map((gr) => asciiOf(cps.slice(gr.start, gr.end)));
    const distinct = (x) => x !== undefined && (isDate(x) || YEAR.test(x) || (x.match(/\d/g) ?? []).length >= 5);
    const alone = groups.map((_, n) => isDate(text[n]) || (YEAR.test(text[n]) && [text[n - 1], text[n + 1]].filter((x) => x !== undefined).every(distinct)));
    const standalone = (gr) => alone[groups.indexOf(gr)];
    if (groups.length > 1 && alone.some(Boolean)) {
      let run = null;
      const flush = () => {
        // Each run between separate values is judged like a token of its own (so a range or a version in
        // it is recognised); it is strictly shorter than this token, so this ends.
        if (run) tokenRanges(cps, run.start, run.end, s, off, true, true, out);
        run = null;
      };
      for (const gr of groups) {
        if (standalone(gr)) flush();
        else if (run) run.end = gr.end;
        else run = { ...gr };
      }
      flush();
      return;
    }
  }
  if (whole) out.push({ start: i, end, kind: whole });
}

/**
 * Judge one number-like token. The exemption for digits glued to letters ("INC0012345") covers only the
 * glued GROUP: a token that reaches across a space is split there, so a word such as "eth0" or "9am"
 * beside an identifier ("eth0 192.168.1.10", "020 7946 0018 9am") cannot exempt it. A card number is
 * judged whole ("card4111 1111 1111 1111"); otherwise the split result is used when it finds anything,
 * and the whole token's result when it does not.
 */
function judge(cps, i, end, s, off, boundedLeft, boundedRight, out) {
  const whole = [];
  tokenRanges(cps, i, end, s, off, boundedLeft, boundedRight, whole);
  const spaces = [];
  for (let x = i; x < end; x++) if (/\s/u.test(cps[x])) spaces.push(x);
  const grouping = asciiOf(cps.slice(i, end)).split(/[ \u00A0-]+/).map((g) => g.length).join(',');
  if ((boundedLeft && boundedRight) || !spaces.length || (whole.some((r) => r.kind === 'card') && CARD_GROUPS.test(grouping))) {
    out.push(...whole);
    return;
  }
  const parts = [];
  split(cps, i, end, s, off, boundedLeft, boundedRight, spaces, parts);
  // Nothing found in the parts: the whole token's result stands (13+ digits spread over glued groups),
  // unless the token holds a date or year group, which is a separate value beside a code.
  const groups = asciiOf(cps.slice(i, end)).split(/\s+/);
  out.push(...(parts.length || groups.some((g) => isDate(g) || YEAR.test(g)) ? parts : whole));
}
function split(cps, i, end, s, off, boundedLeft, boundedRight, spaces, out) {
  const lastDigitBefore = (x) => {
    let y = x;
    while (y > i && !isDigit(cps[y - 1])) y--;
    return y;
  };
  const firstStartAfter = (x) => {
    let y = x;
    while (y < end && !(isDigit(cps[y]) || ((cps[y] === '+' || cps[y] === '(') && isDigit(cps[y + 1])))) y++;
    return y;
  };
  // Glued on the left: the first group is the code; the rest is judged on its own.
  let a = i;
  let b = end;
  let leftBounded = boundedLeft;
  let rightBounded = boundedRight;
  if (!boundedLeft) {
    const head = lastDigitBefore(spaces[0]);
    tokenRanges(cps, i, head, s, off, false, true, out);
    a = firstStartAfter(spaces[0]);
    leftBounded = true;
  }
  // Glued on the right: the last group is the code.
  const lastSpace = spaces.filter((x) => x >= a).at(-1);
  let tail = null;
  if (!boundedRight && lastSpace !== undefined) {
    tail = firstStartAfter(lastSpace);
    b = lastDigitBefore(lastSpace);
    rightBounded = true;
  }
  if (a < b) judge(cps, a, b, s, off, leftBounded, rightBounded, out);
  if (tail !== null && tail < end) tokenRanges(cps, tail, end, s, off, true, false, out);
}
function numberRanges(cps, s, off, taken, out) {
  const ends = new Set(taken.map((r) => r.end));
  const starts = new Set(taken.map((r) => r.start));
  let t = 0; // taken (email) ranges are sorted: one pointer keeps this linear
  const inTaken = (k) => {
    while (t < taken.length && taken[t].end <= k) t++;
    return t < taken.length && k >= taken[t].start;
  };
  for (let i = 0; i < cps.length; i++) {
    const c = cps[i];
    const lead = c === '+' || c === '(';
    if (!(isDigit(c) || (lead && isDigit(cps[i + 1])) || (c === '+' && cps[i + 1] === '(' && isDigit(cps[i + 2])))) continue;
    if (inTaken(i)) continue;
    let j = lead ? i + 1 : i;
    let end = -1;
    let seps = 0;
    while (j < cps.length && !inTaken(j)) {
      const ch = cps[j];
      if (isDigit(ch)) {
        end = j + 1;
        seps = 0;
      } else if (isCf(ch)) {
        // invisible: does not end the number
      } else if ((NUMBER_SEPARATORS.has(ch) || DOTS.has(ch) || (ch === ',' && isDigit(cps[j - 1]) && isDigit(cps[j + 1]))) && seps < 4) seps++;
      else break;
      j++;
    }
    if (end < 0) continue;
    // Next to an identifier already found counts as a boundary, so a code beside an identifier is judged
    // the same whether that identifier is still text or has already been replaced by a marker.
    const boundedLeft = i === 0 || !LETTER_OR_DIGIT.test(cps[i - 1]) || ends.has(i);
    const boundedRight = end >= cps.length || !LETTER_OR_DIGIT.test(cps[end]) || starts.has(end);
    const before = out.length;
    judge(cps, i, end, s, off, boundedLeft, boundedRight, out);
    for (const r of out.slice(before)) ends.add(r.end);
    i = end - 1;
  }
}

/**
 * Character ranges of structured identifiers in `s` (UTF-16 offsets, sorted, non-overlapping).
 * @returns {{ start: number, end: number, kind: 'email'|'ip'|'card'|'phone'|'number' }[]}
 */
export function identifierRanges(s) {
  if (typeof s !== 'string' || !s) return [];
  const { cps, off } = codePoints(s);
  const emails = [];
  emailRanges(cps, emails);
  const numbers = [];
  numberRanges(cps, s, off, emails, numbers);
  return [...emails, ...numbers].sort((a, b) => a.start - b.start).map((r) => ({ start: off[r.start], end: off[r.end], kind: r.kind }));
}

const replaceRanges = (s, ranges) => {
  let out = '';
  let at = 0;
  for (const r of ranges) {
    out += s.slice(at, r.start) + MARKERS[r.kind];
    at = r.end;
  }
  return out + s.slice(at);
};
/**
 * `s` with every structured identifier replaced by its marker. Non-strings pass through unchanged.
 *
 * The scan is repeated until the output stops changing, at most 8 times, because replacing one
 * identifier with a marker can change how a neighbouring group is judged. Each pass only adds markers.
 * What is known: a single scan is NOT always enough. For example "INC201920191111 0151 4111411141111111x"
 * leaves the 12-digit group visible after one scan ("INC201920191111 0151 [number]x") and masks it on
 * the second ("INC[number] [number]x"); such inputs are rare, unusual layouts of codes beside long digit
 * runs. On ordinary text and on the random layouts tried in development, the output of one scan was
 * already final, and scanning a settled result again changed nothing. What is NOT known: that every
 * possible input settles within 8 scans. So this function does not promise "idempotent" in a
 * mathematical sense. It promises: it repeats the scan until stable or the cap, and the persistence
 * paths redact again (see sanitizeResult), so a value stored by Article25 has passed the scanner at
 * least twice.
 */
export function redactIdentifiers(s, ranges) {
  if (typeof s !== 'string') return s;
  if (ranges) return ranges.length ? replaceRanges(s, ranges) : s;
  let out = s;
  for (let pass = 0; pass < 8; pass++) {
    const r = identifierRanges(out);
    if (!r.length) break;
    const next = replaceRanges(out, r);
    if (next === out) break;
    out = next;
  }
  return out;
}

/**
 * Excerpt of `text[start, end)` for storage and display, at most `max` characters. Identifiers are
 * found in the WHOLE text first (`ranges`), so one that crosses the start or end of the span, or the
 * truncation point, is replaced as a whole and never leaves a fragment. Markers are never cut; a cut
 * excerpt ends with "…". Without identifiers the result is exactly the 1.0.0 excerpt.
 */
export function redactedExcerpt(text, start, end, max, ranges = identifierRanges(text)) {
  const atoms = [];
  let at = start;
  for (const r of ranges) {
    if (r.end <= start || r.start >= end) continue;
    if (r.start > at) atoms.push(text.slice(at, r.start));
    atoms.push({ marker: MARKERS[r.kind] });
    at = Math.max(at, r.end);
  }
  if (at < end) atoms.push(text.slice(at, end));
  const length = atoms.reduce((n, a) => n + (typeof a === 'string' ? a.length : a.marker.length), 0);
  if (length <= max) return atoms.map((a) => (typeof a === 'string' ? a : a.marker)).join('');
  let out = '';
  for (const a of atoms) {
    const room = max - 1 - out.length;
    if (room <= 0) break;
    if (typeof a === 'string') out += a.slice(0, room);
    else if (a.marker.length <= room) out += a.marker;
    else break;
  }
  return `${out}…`;
}

const CUT_TOKEN = /(\S*)…$/u;
const CUT_NUMBER = /[+(]?\p{Nd}[\p{Nd} .\-()/\u00A0\u2009\u202F]*…$/u;
/**
 * Redaction for an excerpt that was already cut, possibly by an older build that cut BEFORE it
 * redacted ("jane.doe@exam…", "+44 20 7946 00…"): the identifiers in it are replaced, and so is a cut
 * tail that holds an at sign, or a cut run of 5 or more digits. Applying it to its own output is
 * expected to change nothing (covered by tests, not proven). Used when storing and when showing
 * results, so excerpts stored by earlier builds are covered.
 */
export function redactExcerpt(s) {
  if (typeof s !== 'string') return s;
  const r = redactIdentifiers(s);
  if (!r.endsWith('…')) return r;
  const token = CUT_TOKEN.exec(r);
  if (token?.[1] && !containsRedaction(token[1]) && /[@\uFF20]|%40/.test(token[1])) return `${r.slice(0, token.index)}${MARKERS.email}…`;
  const run = CUT_NUMBER.exec(r);
  if (run && (run[0].match(/\p{Nd}/gu) ?? []).length >= 5 && (run.index === 0 || !/[\p{L}\p{N}]/u.test(r[run.index - 1]))) return `${r.slice(0, run.index)}${MARKERS.number}…`;
  return r;
}

/** Finding kinds whose `signal` is free text (the others are fixed codes). */
const FREE_TEXT_SIGNALS = new Set(['external_sharing', 'international_transfer', 'retention']);
const redactEvidence = (e) => (e && typeof e === 'object' ? { ...e, excerpt: redactExcerpt(e.excerpt) } : e);

/**
 * A screening result with every stored free-text value redacted and the fields Article25 does not
 * need removed (`dataSubjects`: AI free text, never shown or used; categories carry the structured
 * signal). Codes, offsets and counts are untouched, so the outcome never changes.
 *
 * Applied in three places, which is why a stored value has been scanned more than once:
 *  1. at validation (extraction/schema.js) and when the excerpt is cut (core/evidence.js): the first scan;
 *  2. here, on the finished result (core/analyse.js), and again by the review hook before anything is
 *     copied into a decision: the second scan, which also covers a result reused from an older build;
 *  3. when a result is read or shown (presenter, inbox, history): so rows stored by earlier builds are
 *     covered too, without rewriting them.
 * Applying it to its own output changed nothing in the tests, but that is a tested property on samples,
 * not a proof.
 */
export function sanitizeResult(result) {
  if (!result || typeof result !== 'object') return result;
  const { dataSubjects: _unused, ...rest } = result;
  return {
    ...rest,
    ...(Array.isArray(result.findings) ? {
      findings: result.findings.map((f) => (f && typeof f === 'object' ? {
        ...f,
        ...(FREE_TEXT_SIGNALS.has(f.kind) ? { signal: redactIdentifiers(f.signal) } : {}),
        ...(typeof f.question === 'string' ? { question: redactIdentifiers(f.question) } : {}),
        ...('evidence' in f ? { evidence: redactEvidence(f.evidence) } : {}),
      } : f)),
    } : {}),
    ...(Array.isArray(result.purposes) ? {
      purposes: result.purposes.map((p) => (p && typeof p === 'object' ? { ...p, ...(typeof p.description === 'string' ? { description: redactIdentifiers(p.description) } : {}), ...('evidence' in p ? { evidence: redactEvidence(p.evidence) } : {}) } : p)),
    } : {}),
  };
}

/** A decision signal set (core/review.js signalSetOf) with its free-text values redacted. */
export function sanitizeSignalSet(set) {
  if (!set || typeof set !== 'object') return set;
  const list = (v) => (Array.isArray(v) ? [...new Set(v.map((x) => (typeof x === 'string' ? redactIdentifiers(x).toLowerCase() : x)))].sort() : v);
  return { ...set, recipients: list(set.recipients), transfers: list(set.transfers) };
}

/** A decision's `detail` (system records) with the free-text values in `added` redacted. */
export function sanitizeDecisionDetail(detail) {
  if (!detail || typeof detail !== 'object' || !detail.added || typeof detail.added !== 'object') return detail;
  const list = (v) => (Array.isArray(v) ? v.map((x) => redactIdentifiers(x)) : v);
  return { ...detail, added: { ...detail.added, ...('recipients' in detail.added ? { recipients: list(detail.added.recipients) } : {}), ...('transfers' in detail.added ? { transfers: list(detail.added.transfers) } : {}) } };
}
