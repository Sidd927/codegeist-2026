// Canonical screening text: the exact string that is screened, fingerprinted and quoted.
// Built from the work item's summary and description (ADF → blocks), with a source map so every
// verified quote can be traced back to its field and block. The raw text is never stored.
import { createHash } from 'node:crypto';
import { adfToBlocks } from './text.js';

/**
 * Version of the text EXTRACTION (what core/text.js reads). Part of every pipeline version, so a
 * result produced by an older extraction is recognised as out of date and re-checked, and an approval
 * granted under an older extraction never carries over to text it could not see (core/review.js).
 *   t1: 1.0.0. t2: adds task and decision items, link addresses, block/embed cards, expand titles,
 *   media alternative text, macro fallback text and inline text in unknown containers (full
 *   inventory in core/text.js); every structure t1 read is extracted exactly as before.
 */
export const TEXT_VERSION = 't2';

/**
 * Domain of the content FINGERPRINT. Deliberately independent of TEXT_VERSION: a fingerprint commits
 * to the exact extracted text, so a work item whose extracted text is the same under t1 and t2 keeps
 * its fingerprint (and its approval), and one whose text gained content gets a new fingerprint.
 * Never change this value: every stored approval binding is computed with it.
 */
const FINGERPRINT_DOMAIN = 't1';
const SEP = '\n\n';

/**
 * @param {{summary?: string, description?: object|string|null}} issue
 * @returns {{ text: string, fingerprint: string, segments: {field:'summary'|'description', blockIndex:number, start:number, end:number}[], truncated: boolean, unsupported: string[] }}
 *   `unsupported`: kinds of content present that cannot be read as text (core/text.js inventory)
 */
export function buildScreeningText({ summary = '', description = null }) {
  const segments = [];
  let text = '';
  const append = (field, blockIndex, value) => {
    if (!value) return;
    if (text) text += SEP;
    const start = text.length;
    text += value;
    segments.push({ field, blockIndex, start, end: text.length });
  };
  append('summary', -1, String(summary ?? '').trim());
  const { blocks, truncated, unsupported } = adfToBlocks(description);
  blocks.forEach((b, i) => append('description', i, b.text));
  // Approvals are bound to this fingerprint, so it also covers description text beyond the screening
  // limits (otherwise an edit there would leave it unchanged). It covers exactly the text that
  // adfToBlocks extracts (see core/text.js for what that includes).
  const fp = truncated ? truncatedFingerprint(text, fullDescriptionText(description)) : fingerprint(text);
  return { text, fingerprint: fp, segments, truncated, unsupported };
}

/** Fingerprint of fully screened text. Unchanged since 1.0.0: existing bindings stay valid. */
export function fingerprint(text) {
  return createHash('sha256').update(`${FINGERPRINT_DOMAIN}|${text}`).digest('hex');
}

const sha256 = (s) => createHash('sha256').update(s).digest('hex');

/** The complete description text, without the screening limits (same block extraction). */
const fullDescriptionText = (description) => adfToBlocks(description, { maxBlocks: Infinity, maxChars: Infinity }).blocks.map((b) => b.text).join(SEP);

/**
 * Fingerprint of a screening whose description was cut at the limits: the screened text plus a
 * digest of the complete description, so appending, editing or removing text beyond the limit
 * changes it. Its own domain prefix (`<domain>+overflow|`) cannot collide with `fingerprint()`.
 */
export function truncatedFingerprint(text, fullText) {
  return sha256(`${FINGERPRINT_DOMAIN}+overflow|${sha256(fullText)}|${text}`);
}

/** Map an absolute [start, end) range to its source segment (field + block + block-relative offsets). */
export function sourceOf(segments, start, end) {
  const seg = segments.find((s) => start >= s.start && end <= s.end);
  if (!seg) return null; // spans a block boundary: not a single traceable source
  return { field: seg.field, blockIndex: seg.blockIndex, start: start - seg.start, end: end - seg.start };
}
