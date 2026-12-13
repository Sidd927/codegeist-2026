// Atlassian Document Format (ADF) -> plain-text blocks for the Margin document view AND for screening
// (core/screening-text.js): what is extracted here is exactly what is checked, shown to reviewers and
// fingerprinted, so approvals cover it. Ported from spikes/article25-core-spike/src/text.js (adfToText),
// extended to keep block structure (one entry per paragraph, heading, list item or code block).
// Pure: no Forge imports.
//
// ADF content inventory (t2). Every text-bearing property is in exactly one group:
//  INCLUDED (screened, shown, fingerprinted):
//    text; link-mark addresses (appended after the linked text, once per link, unless equal to it);
//    mention display text; emoji; status text; dates; inline/block/embed card URLs (or the card's
//    data URL/name when it has no URL); task items (incl. block task items) and decision items;
//    expand and nested-expand titles; media and inline-media alternative text; macro (extension)
//    fallback text; macro body content (bodied and multi-bodied extensions); and, as a safety net,
//    inline text directly inside any container type not listed here, in document order.
//  DELIBERATELY EXCLUDED (not content): mention account ids (identifiers; the display text is read);
//    placeholder hints (editor-only prompts, not shown in the work item); code-block language, panel
//    icons and colours, layout/width/alignment attributes, annotation marks (comment anchors).
//  UNSUPPORTED (cannot be read as text; reported in `unsupported` and shown to reviewers):
//    'media'   the content of attached or embedded files and images;
//    'macro'   macro (extension) parameters: app-specific configuration that a macro may render;
//    'synced'  synced-block references whose content lives elsewhere;
//    'unknown' node types this inventory does not know (their inline text is still read), and cards
//              with no address or name.
// Everything 1.0.0 (t1) read is extracted exactly as before, so documents made only of t1 structures
// keep their text and fingerprint.

const BLOCKS = new Set(['paragraph', 'heading', 'listItem', 'codeBlock', 'blockquote', 'panel', 'tableCell', 'tableHeader', 'taskItem', 'blockTaskItem', 'decisionItem']);
const LIST_ITEMS = new Set(['listItem', 'taskItem', 'blockTaskItem', 'decisionItem']);
const PARAGRAPH_JOINED = new Set(['listItem', 'blockTaskItem']); // own children are paragraphs, joined by a space
const INLINE = new Set(['text', 'hardBreak', 'mention', 'emoji', 'inlineCard', 'status', 'date', 'mediaInline', 'placeholder', 'inlineExtension']);
const CARDS = new Set(['blockCard', 'embedCard']);
const EXPANDS = new Set(['expand', 'nestedExpand']);
const KNOWN = new Set([
  ...BLOCKS, ...INLINE, ...CARDS, ...EXPANDS,
  'doc', 'bulletList', 'orderedList', 'taskList', 'decisionList', 'table', 'tableRow', 'rule', 'layoutSection', 'layoutColumn',
  'mediaSingle', 'mediaGroup', 'media', 'caption', 'extension', 'bodiedExtension', 'multiBodiedExtension', 'extensionFrame', 'syncBlock', 'bodiedSyncBlock',
]);
const MAX_BLOCKS = 400;
const MAX_CHARS = 32000;

// Not an ADF node (no string type, a bare string, null in a content list): flagged as unknown, never
// silently skipped. The extracted text is unchanged (1.0.0 read nothing from such entries either).
const malformed = (n) => n === null || typeof n !== 'object' || typeof n.type !== 'string';
const str = (v) => (typeof v === 'string' ? v : '');
const linkOf = (node) => {
  if (node?.type !== 'text') return null;
  const href = node.marks?.find((m) => m?.type === 'link')?.attrs?.href;
  return typeof href === 'string' && href.trim() ? href.trim() : null;
};
const sameAsText = (text, href) => {
  const t = text.trim();
  return t === href || `mailto:${t}` === href;
};
// A card with none of these (only other structured data) cannot be read as text: reported as unknown.
const cardText = (node, note = () => undefined) => {
  const s = str(node.attrs?.url) || str(node.attrs?.data?.url) || str(node.attrs?.data?.name);
  if (!s.trim()) note('unknown');
  return s;
};

const isSpace = (c) => c === ' ' || c === '\t' || c === '\n' || c === '\r' || c === '\f' || c === '\v' || /\s/.test(c);

/**
 * Inline content in order; a run of linked text is followed by its address, once. A run continues
 * across non-text inline nodes (line break, emoji, mention…) when the next text node carries the same
 * link, so one link split by formatting is reported once. The address goes before trailing spaces.
 * Linear time: the output is built from parts, and the next text node's link is precomputed.
 */
function inlineRun(nodes, note) {
  const parts = [];
  let href = null;
  let runText = '';
  const close = () => {
    if (href && !sameAsText(runText, href)) {
      // Insert before trailing whitespace (literal: '$' in an address is not special).
      let tail = '';
      while (parts.length) {
        const last = parts[parts.length - 1];
        let i = last.length;
        while (i > 0 && isSpace(last[i - 1])) i--;
        if (i === 0) {
          tail = last + tail;
          parts.pop();
          continue;
        }
        parts[parts.length - 1] = last.slice(0, i);
        tail = last.slice(i) + tail;
        break;
      }
      parts.push(` (${href})`, tail);
    }
    href = null;
    runText = '';
  };
  // nextLink[i]: the link of the first text node after index i (one backward pass).
  const nextLink = new Array(nodes.length).fill(null);
  for (let i = nodes.length - 2, next = null; i >= 0; i--) {
    if (nodes[i + 1]?.type === 'text') next = linkOf(nodes[i + 1]);
    nextLink[i] = next;
  }
  nodes.forEach((n, i) => {
    if (n?.type === 'text') {
      const h = linkOf(n);
      if (h !== href) {
        close();
        href = h;
      }
    } else if (href && nextLink[i] !== href) close();
    const s = inlineText(n, note);
    parts.push(s);
    if (href) runText += s;
  });
  close();
  return parts.join('');
}

function inlineText(node, note = () => undefined) {
  if (malformed(node)) note('unknown');
  if (!node) return '';
  if (node.type && !KNOWN.has(node.type)) note('unknown');
  switch (node.type) {
    case 'text':
      return node.text ?? '';
    case 'hardBreak':
      return '\n';
    case 'mention':
      return node.attrs?.text ?? '@mention';
    case 'emoji':
      return node.attrs?.text ?? node.attrs?.shortName ?? '';
    case 'inlineCard':
    case 'blockCard':
    case 'embedCard':
      return cardText(node, note);
    case 'status':
      return node.attrs?.text ?? '';
    case 'date':
      return node.attrs?.timestamp ? new Date(Number(node.attrs.timestamp)).toISOString().slice(0, 10) : '';
    case 'mediaInline':
      note('media');
      return str(node.attrs?.alt);
    case 'inlineExtension':
      note('macro');
      return str(node.attrs?.text);
    case 'placeholder':
      return '';
    // Block nodes met INSIDE a text block (a table cell, panel, quote or list item joins its children
    // into one block of text). Their visible attribute text is read here too, so it is covered
    // wherever it appears. Without such attributes the output is exactly 1.0.0's.
    case 'media':
      note('media');
      return spaced(node.attrs?.alt);
    case 'extension':
      note('macro');
      return spaced(node.attrs?.text);
    case 'bodiedExtension':
    case 'multiBodiedExtension':
      note('macro');
      return inlineRun(node.content ?? [], note);
    case 'syncBlock':
      note('synced');
      return '';
    case 'expand':
    case 'nestedExpand':
      return `${spaced(node.attrs?.title)}${inlineRun(node.content ?? [], note)}`;
    default:
      if (node.type && !KNOWN.has(node.type) && !node.content?.length) return '';
      return inlineRun(node.content ?? [], note);
  }
}
/**
 * Same result as `s.replace(/[ \t]+\n/g, '\n')` (1.0.0), in linear time: that regex backtracks
 * quadratically on long runs of spaces not followed by a line break, which could push the gate past
 * its deadline on a pathological description.
 */
export function dropSpacesBeforeNewlines(s) {
  let out = '';
  let pending = '';
  for (const ch of s) {
    if (ch === ' ' || ch === '\t') pending += ch;
    else {
      if (ch !== '\n') out += pending;
      pending = '';
      out += ch;
    }
  }
  return out + pending;
}

/** Attribute text joined into surrounding text, separated by spaces (t2 content only). */
const spaced = (v) => (str(v).trim() ? ` ${str(v).trim()} ` : '');

/**
 * @param {object|string|null} adf  ADF document (Jira REST v3 description) or plain string
 * @param {{ maxBlocks?: number, maxChars?: number }} [limits]  screening/display limits; pass
 *   Infinity to read the complete source (used only to fingerprint text beyond the limits)
 * @returns {{ blocks: { kind: string, text: string }[], truncated: boolean, unsupported: string[] }}
 */
export function adfToBlocks(adf, { maxBlocks = MAX_BLOCKS, maxChars = MAX_CHARS } = {}) {
  const blocks = [];
  const unsupported = new Set();
  const note = (k) => unsupported.add(k);
  let chars = 0;
  let truncated = false;

  const push = (kind, text) => {
    if (truncated) return; // the kept text is always a prefix of the source: nothing after a cut
    const t = dropSpacesBeforeNewlines(text).trim();
    if (!t) return;
    if (blocks.length >= maxBlocks || chars + t.length > maxChars) {
      truncated = true;
      return;
    }
    chars += t.length;
    blocks.push({ kind, text: t });
  };

  const walk = (node, root = false) => {
    if (truncated) return;
    if (malformed(node) && !(root && node == null)) note('unknown'); // no description at all is fine
    if (!node) return;
    if (node.type && !KNOWN.has(node.type)) note('unknown');
    if (CARDS.has(node.type)) return push('paragraph', cardText(node, note));
    if (BLOCKS.has(node.type)) {
      // A list item may contain nested lists: emit its own paragraph text, then walk nested lists.
      const own = (node.content ?? []).filter((c) => c.type !== 'bulletList' && c.type !== 'orderedList');
      const kind = node.type === 'heading' ? 'heading' : LIST_ITEMS.has(node.type) ? 'listItem' : node.type === 'codeBlock' ? 'code' : 'paragraph';
      push(kind, PARAGRAPH_JOINED.has(node.type) ? own.map((c) => inlineText(c, note)).join(' ') : inlineRun(own, note));
      (node.content ?? []).filter((c) => c.type === 'bulletList' || c.type === 'orderedList').forEach(walk);
      return;
    }
    // Visible attribute text, at its place in the document.
    if (EXPANDS.has(node.type) && str(node.attrs?.title).trim()) push('heading', node.attrs.title);
    if (node.type === 'media') {
      note('media');
      if (str(node.attrs?.alt).trim()) push('paragraph', node.attrs.alt);
    }
    if (node.type === 'extension' || node.type === 'bodiedExtension' || node.type === 'multiBodiedExtension') {
      note('macro');
      if (node.type === 'extension' && str(node.attrs?.text).trim()) push('paragraph', node.attrs.text);
    }
    if (node.type === 'syncBlock') note('synced');
    // Children in document order; inline children of a container this module does not treat as a
    // text block (e.g. a media caption) form one paragraph per run, so nothing visible is skipped.
    let inline = [];
    const flush = () => {
      if (inline.length) push('paragraph', inlineRun(inline, note));
      inline = [];
    };
    for (const c of node.content ?? []) {
      if (INLINE.has(c?.type)) inline.push(c);
      else {
        flush();
        walk(c);
      }
    }
    flush();
  };

  if (typeof adf === 'string') adf.split(/\n{2,}/).forEach((p) => push('paragraph', p));
  else walk(adf, true);
  return { blocks, truncated, unsupported: [...unsupported].sort() };
}
