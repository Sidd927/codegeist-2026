// Stage A (part 2): complete text coverage (t2), R-NEG with open questions, and how approvals granted
// under the 1.0.0 extraction (t1) are handled after the upgrade: automatic re-check, never inherited
// by content the reviewer could not see, historical signed records preserved.
// Legacy (1.0.0) state is written exactly as 1.0.0 stored it: same screening row shape, decision id
// and Ed25519 record, with the t1 fingerprint and pipeline version. No billable calls. Synthetic data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildScreeningText, fingerprint, TEXT_VERSION } from '../src/core/screening-text.js';
import { adfToBlocks } from '../src/core/text.js';
import { analyse } from '../src/core/analyse.js';
import { recheckVerdict, extractedWithCurrentText } from '../src/core/review.js';
import { presentScreening } from '../src/backend/services/presenter.js';
import { world, decision, adf, REV1, ADMIN, APPROVE, nextRid } from './world.mjs';
import { legacyState, LEGACY_PV } from './legacy.mjs';

const NOINV = { configured: false, approvedVendors: [], projectCategories: [] };
const raw = (over = {}) => ({ categories: [], criteria: [], recipients: [], transfers: [], retention: [], purposes: [], no_personal_data_statement: [], data_subjects: [], open_questions: [], change_type: 'new_processing', ...over });
const t = (text, marks) => ({ type: 'text', text, ...(marks ? { marks } : {}) });
const p = (...c) => ({ type: 'paragraph', content: c });
const doc = (...content) => ({ type: 'doc', version: 1, content });
const link = (href) => [{ type: 'link', attrs: { href } }];
const taskList = (...items) => ({ type: 'taskList', attrs: { localId: 'tl' }, content: items.map((x, i) => ({ type: 'taskItem', attrs: { localId: `t${i}`, state: 'TODO' }, content: [t(x)] })) });
const decisionList = (...items) => ({ type: 'decisionList', attrs: { localId: 'dl' }, content: items.map((x, i) => ({ type: 'decisionItem', attrs: { localId: `d${i}`, state: 'DECIDED' }, content: [t(x)] })) });

// =================================================================================================
// 1. Extraction coverage (t2)
// =================================================================================================
// Every node type 1.0.0 already read; text and fingerprint pinned from the 1.0.0 code.
const RICH = doc(
  { type: 'heading', attrs: { level: 2 }, content: [t('Goal')] },
  p(t('Record '), t('checkout', [{ type: 'strong' }]), t(' sessions.'), { type: 'hardBreak' }, t('Second line with '), { type: 'mention', attrs: { id: 'x', text: '@Dana' } }, t(' '), { type: 'emoji', attrs: { shortName: ':smile:', text: '😄' } }, t(' '), { type: 'status', attrs: { text: 'IN REVIEW', color: 'blue' } }, t(' by '), { type: 'date', attrs: { timestamp: '1798761600000' } }, t(' see '), { type: 'inlineCard', attrs: { url: 'https://cards.example/doc' } }),
  { type: 'bulletList', content: [{ type: 'listItem', content: [p(t('Mask inputs')), { type: 'bulletList', content: [{ type: 'listItem', content: [p(t('Nested item'))] }] }] }, { type: 'listItem', content: [p(t('Second'))] }] },
  { type: 'orderedList', attrs: { order: 1 }, content: [{ type: 'listItem', content: [p(t('Ordered one'))] }] },
  { type: 'codeBlock', attrs: { language: 'js' }, content: [t('const x = 1;')] },
  { type: 'blockquote', content: [p(t('Quoted one')), p(t('Quoted two'))] },
  { type: 'panel', attrs: { panelType: 'info' }, content: [p(t('Panel text'))] },
  { type: 'rule' },
  { type: 'table', content: [{ type: 'tableRow', content: [{ type: 'tableHeader', content: [p(t('Field'))] }, { type: 'tableHeader', content: [p(t('Use'))] }] }, { type: 'tableRow', content: [{ type: 'tableCell', content: [p(t('email address'))] }, { type: 'tableCell', content: [p(t('receipts'))] }] }] },
  { type: 'expand', attrs: {}, content: [p(t('Inside expand'))] }, // an untitled expand: t1 structure only
  { type: 'layoutSection', content: [{ type: 'layoutColumn', attrs: { width: 50 }, content: [p(t('Left column'))] }, { type: 'layoutColumn', attrs: { width: 50 }, content: [p(t('Right column'))] }] },
  { type: 'mediaSingle', content: [{ type: 'media', attrs: { id: 'm', type: 'file', collection: 'c' } }] },
);

test('t2 reads every structure 1.0.0 read exactly as before (text and fingerprint pinned from 1.0.0)', () => {
  const s = buildScreeningText({ summary: 'Rich spec', description: RICH });
  assert.equal(s.text, 'Rich spec\n\nGoal\n\nRecord checkout sessions.\nSecond line with @Dana 😄 IN REVIEW by 2027-01-01 see https://cards.example/doc\n\nMask inputs\n\nNested item\n\nSecond\n\nOrdered one\n\nconst x = 1;\n\nQuoted oneQuoted two\n\nPanel text\n\nField\n\nUse\n\nemail address\n\nreceipts\n\nInside expand\n\nLeft column\n\nRight column');
  assert.equal(s.fingerprint, '6d2da84045044539ee93c5ea7a55b3a609257a6dba7f296903b25c5fad173209');
  assert.equal(TEXT_VERSION, 't2');
});

test('1.0.0 really missed task lists, link addresses and expand titles: its outputs (pinned from the 1.0.0 code) differ from t2', () => {
  const task = doc(p(t('a')), taskList('Send patient health records to Acme'));
  const linked = doc(p(t('docs', link('https://a.example'))));
  const titled = doc({ type: 'expand', attrs: { title: 'Customer data' }, content: [p(t('inside'))] });
  // What 1.0.0 produced for these documents (run against the 1.0.0 source, a356246).
  const T1 = {
    task: ['S\n\na', '3e4f3ff4c20e9aa457ab576facb99170107d126e2c1aa12c560a0a1d18aa325d'],
    linked: ['S\n\ndocs', 'a4f48cbc1fa5e06245add57fd178cf2bb4469ad9f53825bfde8bb80e9d95957d'],
    titled: ['S\n\ninside', '9248e3441b67e2103ef87d0fff8fe88353e514f5c317c868e95efb4d75d4bd56'],
  };
  const T2 = { task: 'S\n\na\n\nSend patient health records to Acme', linked: 'S\n\ndocs (https://a.example)', titled: 'S\n\nCustomer data\n\ninside' };
  for (const [k, d] of Object.entries({ task, linked, titled })) {
    const s = buildScreeningText({ summary: 'S', description: d });
    assert.equal(fingerprint(T1[k][0]), T1[k][1], `${k}: the t1 fingerprint formula is unchanged`);
    assert.equal(s.text, T2[k], k);
    assert.notEqual(s.fingerprint, T1[k][1], `${k}: the fingerprint moves, so 1.0.0 approvals of it are re-checked`);
  }
});

test('t2 reads task items (including nested task lists) and decision items, as list items', () => {
  const nested = { type: 'taskList', attrs: { localId: 'n' }, content: [{ type: 'taskItem', attrs: { localId: 'a', state: 'DONE' }, content: [t('Parent task')] }, { type: 'taskList', attrs: { localId: 'n2' }, content: [{ type: 'taskItem', attrs: { localId: 'b', state: 'TODO' }, content: [t('Child task')] }] }] };
  const { blocks } = adfToBlocks(doc(p(t('Intro.')), nested, decisionList('Share customer emails with Acme')));
  assert.deepEqual(blocks, [{ kind: 'paragraph', text: 'Intro.' }, { kind: 'listItem', text: 'Parent task' }, { kind: 'listItem', text: 'Child task' }, { kind: 'listItem', text: 'Share customer emails with Acme' }]);
});

test('t2 screens task-list content: a sensitive task is found and quoted', () => {
  const st = buildScreeningText({ summary: 'Release checklist', description: doc(p(t('Prepare the release.')), taskList('Send patient health records to Acme Analytics')) });
  const r = analyse(st, null, 'rules', NOINV).result;
  const health = r.findings.find((f) => f.signal === 'health');
  assert.ok(health, 'health found in a task item');
  assert.equal(health.evidence.source.field, 'description');
  assert.notEqual(r.outcome, 'CLEAR');
});

test('t2 link addresses: appended once per linked run, not repeated when they equal the text, covered in list items and headings', () => {
  const D = doc(
    p(t('Send events to '), t('our analytics ', link('https://acme-analytics.example/ingest')), t('partner', [...link('https://acme-analytics.example/ingest'), { type: 'strong' }]), t(' daily.')),
    p(t('https://acme.example', link('https://acme.example')), t(' and '), t('jane@acme.example', link('mailto:jane@acme.example'))),
    { type: 'bulletList', content: [{ type: 'listItem', content: [p(t('Spec', link('https://spec.example')))] }] },
    { type: 'heading', attrs: { level: 3 }, content: [t('Vendor', link('https://vendor.example'))] },
  );
  assert.deepEqual(adfToBlocks(D).blocks.map((b) => b.text), [
    'Send events to our analytics partner (https://acme-analytics.example/ingest) daily.',
    'https://acme.example and jane@acme.example',
    'Spec (https://spec.example)',
    'Vendor (https://vendor.example)',
  ]);
});

test('t2 cards and unknown containers: block/embed card URLs and media captions are read', () => {
  const D = doc(
    { type: 'blockCard', attrs: { url: 'https://docs.example/dpa' } },
    { type: 'embedCard', attrs: { url: 'https://video.example/demo', layout: 'center' } },
    { type: 'blockCard', attrs: { data: { name: 'Vendor DPA', url: 'https://docs.example/vendor' } } },
    { type: 'mediaSingle', content: [{ type: 'media', attrs: { id: 'm', type: 'file', collection: 'c' } }, { type: 'caption', content: [t('Screenshot of customer emails')] }] },
  );
  assert.deepEqual(adfToBlocks(D).blocks.map((b) => b.text), ['https://docs.example/dpa', 'https://video.example/demo', 'https://docs.example/vendor', 'Screenshot of customer emails']);
});

test('t2 visible attribute text: expand and nested-expand titles, media alt text, macro fallback text, block task items', () => {
  const D = doc(
    { type: 'expand', attrs: { title: 'Customer data' }, content: [p(t('inside')), { type: 'nestedExpand', attrs: { title: 'Phone numbers' }, content: [p(t('deeper'))] }] },
    { type: 'mediaSingle', content: [{ type: 'media', attrs: { id: 'm', type: 'file', collection: 'c', alt: 'Patient chart screenshot' } }] },
    p(t('Inline image '), { type: 'mediaInline', attrs: { id: 'i', alt: 'ID card' } }, t(' here.')),
    { type: 'extension', attrs: { extensionKey: 'k', extensionType: 't', parameters: { secret: 'not read' }, text: 'Macro fallback text' } },
    { type: 'bodiedExtension', attrs: { extensionKey: 'k', extensionType: 't' }, content: [p(t('Macro body'))] },
    { type: 'taskList', attrs: { localId: 'x' }, content: [{ type: 'blockTaskItem', attrs: { localId: 'b', state: 'TODO' }, content: [p(t('Block task one')), p(t('and two'))] }] },
    p(t('Hint: '), { type: 'placeholder', attrs: { text: 'Type here' } }),
  );
  const r = adfToBlocks(D);
  assert.deepEqual(r.blocks.map((b) => b.text), ['Customer data', 'inside', 'Phone numbers', 'deeper', 'Patient chart screenshot', 'Inline image ID card here.', 'Macro fallback text', 'Macro body', 'Block task one and two', 'Hint:']);
  assert.ok(!r.blocks.some((b) => /not read|Type here/.test(b.text))); // macro parameters and editor hints are not text
  assert.deepEqual(r.unsupported, ['macro', 'media']); // and that is surfaced, not hidden
});

test('t2 every structure whose content cannot be read as text is reported (top level, inline and nested), and readable ones are not', () => {
  const cell = (...c) => ({ type: 'table', content: [{ type: 'tableRow', content: [{ type: 'tableCell', content: c }] }] });
  const media = { type: 'media', attrs: { id: 'm', type: 'file', collection: 'c' } };
  const unreadable = [
    [{ type: 'mediaSingle', content: [media] }, 'media'],
    [{ type: 'mediaGroup', content: [media] }, 'media'],
    [p(t('a '), { type: 'mediaInline', attrs: { id: 'f', collection: 'c' } }), 'media'],
    [cell(p(t('a')), { type: 'mediaSingle', content: [media] }), 'media'],
    [{ type: 'extension', attrs: { extensionKey: 'k', parameters: { jql: 'x' } } }, 'macro'],
    [p(t('a '), { type: 'inlineExtension', attrs: { extensionKey: 'k', parameters: {} } }), 'macro'],
    [{ type: 'bodiedExtension', attrs: { extensionKey: 'k' }, content: [p(t('b'))] }, 'macro'],
    [{ type: 'multiBodiedExtension', attrs: { extensionKey: 'k' }, content: [{ type: 'extensionFrame', content: [p(t('b'))] }] }, 'macro'],
    [{ type: 'syncBlock', attrs: { resourceId: 'r' } }, 'synced'],
    [{ type: 'futureWidget', attrs: { payload: 'x' } }, 'unknown'],
    [p(t('a '), { type: 'futureInline', attrs: { text: 'x' } }), 'unknown'],
    [p(t('a '), { type: 'inlineCard', attrs: { data: { '@type': 'Document', summary: 'customer list' } } }), 'unknown'],
    [{ type: 'blockCard', attrs: { data: { summary: 'x' } } }, 'unknown'],
    [{ type: 'embedCard', attrs: { layout: 'center' } }, 'unknown'],
  ];
  for (const [node, kind] of unreadable) assert.ok(adfToBlocks(doc(p(t('Intro.')), node)).unsupported.includes(kind), `${JSON.stringify(node).slice(0, 70)} → ${kind}`);
  const readable = [
    p(t('a '), { type: 'inlineCard', attrs: { url: 'https://x.example/1' } }),
    { type: 'blockCard', attrs: { data: { name: 'Customer list' } } },
    p({ type: 'mention', attrs: { id: 'acc', text: '@Ana' } }, { type: 'emoji', attrs: { shortName: ':x:' } }, { type: 'status', attrs: { text: 'DONE' } }, { type: 'date', attrs: { timestamp: '0' } }),
    { type: 'expand', attrs: { title: 'More' }, content: [p(t('x'))] },
    { type: 'bodiedSyncBlock', attrs: { resourceId: 'r' }, content: [p(t('source text lives here'))] },
    { type: 'layoutSection', content: [{ type: 'layoutColumn', attrs: { width: 50 }, content: [p(t('col'))] }] },
    { type: 'codeBlock', attrs: { language: 'sql' }, content: [t('select 1')] },
  ];
  for (const node of readable) assert.deepEqual(adfToBlocks(doc(p(t('Intro.')), node)).unsupported, [], JSON.stringify(node).slice(0, 70));
});
test('t2 visible attribute text NESTED in table cells, panels, quotes and list items is read and surfaced too', () => {
  const cell = (...c) => ({ type: 'table', content: [{ type: 'tableRow', content: [{ type: 'tableCell', content: c }] }] });
  const media = (alt) => ({ type: 'mediaSingle', content: [{ type: 'media', attrs: { id: 'm', type: 'file', collection: 'c', ...(alt ? { alt } : {}) } }] });
  const cases = [
    [cell(p(t('a')), media('patient chart')), 'a patient chart', ['media']],
    [cell({ type: 'nestedExpand', attrs: { title: 'Phone list' }, content: [p(t('x'))] }), 'Phone list x', []],
    [{ type: 'panel', content: [p(t('a')), { type: 'extension', attrs: { extensionKey: 'k', text: 'fallback' } }] }, 'a fallback', ['macro']],
    [{ type: 'blockquote', content: [p(t('a')), { type: 'bodiedExtension', attrs: {}, content: [p(t('body'))] }] }, 'abody', ['macro']],
    [{ type: 'bulletList', content: [{ type: 'listItem', content: [p(t('a')), { type: 'syncBlock', attrs: {} }] }] }, 'a', ['synced']],
  ];
  for (const [node, text, unsupported] of cases) {
    const r = adfToBlocks(doc(node));
    assert.deepEqual([r.blocks.map((b) => b.text).join('|'), r.unsupported], [text, unsupported], JSON.stringify(node).slice(0, 60));
  }
  // An edit of nested attribute text moves the fingerprint (so no approval silently covers it).
  const fp = (alt) => buildScreeningText({ summary: 'S', description: doc(cell(p(t('a')), media(alt))) }).fingerprint;
  assert.notEqual(fp('chart'), fp('patient chart'));
  // Without such attributes a nested image changes nothing compared with 1.0.0.
  assert.equal(adfToBlocks(doc(cell(p(t('a')), media(null)))).blocks[0].text, 'a');
});

test('t2 link addresses are inserted literally ($ is not special) and in linear time', () => {
  assert.equal(adfToBlocks(doc(p(t('x', link('https://a.example/$1$&$`$$'))))).blocks[0].text, "x (https://a.example/$1$&$`$$)");
  const all = { maxBlocks: Infinity, maxChars: Infinity };
  const spaces = ' '.repeat(30_000);
  const t0 = Date.now();
  adfToBlocks(doc(p(...Array.from({ length: 50 }, (_, i) => t(`l${i}${spaces}`, link(`https://x.example/${i}`))))), all);
  adfToBlocks(doc(p(t(`a${' '.repeat(200_000)}b`))), all);
  // Many line breaks inside one link, and many links in one paragraph (reviewer found 2–3.5 s).
  adfToBlocks(doc(p(t('a', link('https://a.example')), ...Array.from({ length: 40_000 }, () => ({ type: 'hardBreak' })), t('b', link('https://a.example')))), all);
  adfToBlocks(doc(p(...Array.from({ length: 40_000 }, (_, i) => t(`w${i} `, link(`https://x.example/${i}`))))), all);
  assert.ok(Date.now() - t0 < 1500, `took ${Date.now() - t0} ms`); // 1.0.0's regex alone took ~20 s on the first input
});

test('dropSpacesBeforeNewlines is exactly 1.0.0\'s /[ \\t]+\\n/g → "\\n" (randomised comparison)', async () => {
  const { dropSpacesBeforeNewlines } = await import('../src/core/text.js');
  const alphabet = [' ', '\t', '\n', 'a', '\r', '\u00a0', '😄'];
  let seed = 3;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  for (let i = 0; i < 20_000; i++) {
    let s = '';
    for (let j = Math.floor(rnd() * 16); j > 0; j--) s += alphabet[Math.floor(rnd() * alphabet.length)];
    assert.equal(dropSpacesBeforeNewlines(s), s.replace(/[ \t]+\n/g, '\n'), JSON.stringify(s));
  }
});

test('t2 unknown containers keep document order with mixed inline and block children, and are surfaced', () => {
  const r = adfToBlocks(doc({ type: 'futureBox', content: [p(t('A')), t('stray one'), t(' and two'), p(t('B')), t('tail')] }));
  assert.deepEqual(r.blocks.map((b) => b.text), ['A', 'stray one and two', 'B', 'tail']);
  assert.deepEqual(r.unsupported, ['unknown']);
  assert.deepEqual(adfToBlocks(doc({ type: 'syncBlock', attrs: { resourceId: 'r' } })).unsupported, ['synced']);
  assert.deepEqual(adfToBlocks(RICH).unsupported, ['media']); // a 1.0.0 document: same text, flagged image
});

test('t2 link addresses: one per link across line breaks, mentions and emoji; placed before trailing spaces', () => {
  const L = link('https://a.example');
  const out = (...c) => adfToBlocks(doc(p(...c))).blocks[0].text;
  assert.equal(out(t('one ', L), { type: 'hardBreak' }, t('two', L), t(' after')), 'one\ntwo (https://a.example) after');
  assert.equal(out(t('ask ', L), { type: 'mention', attrs: { text: '@Dana' } }, t(' now', L)), 'ask @Dana now (https://a.example)');
  assert.equal(out(t('hi ', L), { type: 'emoji', attrs: { text: '😄' } }, t(' there', L)), 'hi 😄 there (https://a.example)');
  assert.equal(out(t('docs ', L), t('end')), 'docs (https://a.example) end');
  assert.equal(out(t('a', L), t(' b', link('https://b.example'))), 'a (https://a.example) b (https://b.example)');
  assert.equal(out(t('a', L), { type: 'hardBreak' }, t('plain')), 'a (https://a.example)\nplain');
});

test('fingerprint: editing a task item, a link address or a card URL changes it', () => {
  const fp = (d) => buildScreeningText({ summary: 'S', description: d }).fingerprint;
  assert.notEqual(fp(doc(p(t('a')), taskList('Ship it'))), fp(doc(p(t('a')), taskList('Ship it to Acme'))));
  assert.notEqual(fp(doc(p(t('docs', link('https://a.example'))))), fp(doc(p(t('docs', link('https://b.example'))))));
  assert.notEqual(fp(doc({ type: 'blockCard', attrs: { url: 'https://a.example' } })), fp(doc({ type: 'blockCard', attrs: { url: 'https://b.example' } })));
  // A document with no newly covered content keeps its 1.0.0 fingerprint (plain t1 domain).
  const plain = buildScreeningText({ summary: 'S', description: doc(p(t('Only text.'))) });
  assert.equal(plain.fingerprint, fingerprint(plain.text));
});

// =================================================================================================
// 2. R-NEG and open questions (r1.1.0)
// =================================================================================================
test('R-NEG (rule-based): "no personal data" with details still to be decided is NOT cleared', () => {
  const st = buildScreeningText({ summary: 'No personal data is involved. Details TBD.' });
  const r = analyse(st, null, 'rules', NOINV).result;
  assert.equal(r.outcome, 'NEEDS_INFO');
  assert.equal(r.reasons[0].ruleId, 'R-OQ');
  assert.equal(r.trace.find((x) => x.ruleId === 'R-NEG').result, 'not_matched');
});

test('R-NEG (AI-assisted): a negation never clears while a RELEVANT question is open, whoever raised it', () => {
  const st = buildScreeningText({ summary: 'Weekly export', description: 'No personal data is involved. Details TBD.' });
  // The AI raises a relevant question itself (recipient).
  const a = analyse(st, raw({ no_personal_data_statement: [{ evidence_quote: 'No personal data is involved' }], open_questions: [{ question: 'Which system receives the export?', topic: 'third_party' }], change_type: 'non_personal' }), 'ai', NOINV).result;
  assert.deepEqual([a.outcome, a.reasons[0].ruleId], ['NEEDS_INFO', 'R-OQ']);
  // The AI asks nothing: the rule-based floor's purpose question still blocks R-NEG.
  const b = analyse(st, raw({ no_personal_data_statement: [{ evidence_quote: 'No personal data is involved' }], change_type: 'non_personal' }), 'ai', NOINV).result;
  assert.deepEqual([b.outcome, b.trace.find((x) => x.ruleId === 'R-NEG')?.result ?? 'not_matched'], ['NEEDS_INFO', 'not_matched']);
  for (const topic of ['third_party', 'transfer', 'sensitive', 'purpose']) {
    const r = analyse(buildScreeningText({ summary: 'Weekly export of totals' }), raw({ no_personal_data_statement: [{ evidence_quote: 'Weekly export of totals' }], open_questions: [{ question: 'Is this assessed?', topic }] }), 'ai', NOINV).result;
    assert.deepEqual([topic, r.outcome, r.reasons[0].ruleId], [topic, 'NEEDS_INFO', 'R-OQ']);
  }
});

test('R-NEG: questions that are not relevant to the assessment (retention, other) do not turn a genuine negation into an escalation', () => {
  for (const topic of ['retention', 'other']) {
    const r = analyse(buildScreeningText({ summary: 'Weekly export of totals' }), raw({ no_personal_data_statement: [{ evidence_quote: 'Weekly export of totals' }], open_questions: [{ question: 'How long are totals kept?', topic }] }), 'ai', NOINV).result;
    assert.deepEqual([topic, r.outcome, r.reasons[0].ruleId], [topic, 'CLEAR', 'R-NEG']);
  }
});

test('R-NEG: risk criteria plus a negation are never cleared, in both modes', () => {
  const st = buildScreeningText({ summary: "Track every user's clicks and score engagement. No personal data is stored." });
  assert.equal(analyse(st, null, 'rules', NOINV).result.outcome, 'DPIA_LIKELY');
  assert.equal(analyse(st, raw({ no_personal_data_statement: [{ evidence_quote: 'No personal data is stored' }], change_type: 'non_personal' }), 'ai', NOINV).result.outcome, 'DPIA_LIKELY');
});

test('R-NEG: legitimate negation-only work items still clear, in both modes', () => {
  const st = buildScreeningText({ summary: 'Aggregate weekly sales report', description: 'Generate a weekly report of total sales per product category. Only aggregated, anonymised totals; no customer-level data.' });
  assert.deepEqual([analyse(st, null, 'rules', NOINV).result.outcome, analyse(st, null, 'rules', NOINV).result.reasons[0].ruleId], ['CLEAR', 'R-NEG']);
  const ai = analyse(st, raw({ no_personal_data_statement: [{ evidence_quote: 'no customer-level data' }], change_type: 'non_personal' }), 'ai', NOINV).result;
  assert.deepEqual([ai.outcome, ai.reasons[0].ruleId], ['CLEAR', 'R-NEG']);
});

// =================================================================================================
// 3. Carry-over rules for approvals granted under an older extraction
// =================================================================================================
test('recheckVerdict and extractedWithCurrentText: an older-extraction approval never carries over', () => {
  const set = { outcome: 'REVIEW_REQUIRED', categories: ['health'], criteria: [], recipients: [], transfers: [] };
  assert.equal(recheckVerdict({ approvedSignalSet: set, current: set }).invalidate, false);
  const v = recheckVerdict({ approvedSignalSet: set, current: set, approvedUnderOlderExtraction: true });
  assert.deepEqual([v.invalidate, v.olderExtraction, v.material], [true, true, false]);
  assert.equal(extractedWithCurrentText('t2.r1.1.0.f2.noai'), true);
  for (const pv of ['t1.r1.0.0.f2.noai', 't1.r1.0.0.f2.x2:claude-haiku-5-5', null, undefined, '', 42]) assert.equal(extractedWithCurrentText(pv), false, String(pv));
});

// =================================================================================================
// 4. Upgrade: approvals granted by 1.0.0 (t1), and the text-extraction migration
// =================================================================================================
const payload = (key) => ({ issue: { key }, configuration: null, transition: { from: { id: '1' }, to: { id: '3' }, modifiedFields: {} } });
const gate = async (w, key = 'SHOP-1') => (await w.gateFor(null).validateDetailed(payload(key))).reason;
async function enforce(w) {
  const cur = await w.desk(ADMIN).gateOverview(ADMIN);
  await w.desk(ADMIN).setGateMode({ mode: 'enforce', expectedSeq: cur.health.mode.seq, requestId: nextRid() }, ADMIN);
}
const decisionsOf = (w, id = '10001') => w.fake.repos.decisions.list(id);
const latestOf = async (w, id = '10001') => (await decisionsOf(w, id)).at(-1);
const migrationOf = (w, id = '10001') => w.fake.repos.textMigration.get({ issueId: id, textVersion: TEXT_VERSION });
const viewOf = async (w, id = '10001') => (await w.fake.repos.workItems.getView(id)).screening;
/** One scheduled migration run, then the queue consumer drains what it dispatched. */
const migrate = async (w, opts) => {
  const r = await w.screening.migrateTextExtraction(opts);
  await w.drain();
  return r;
};
const ALLOW = (r) => String(r).startsWith('ALLOW');

/** A mocked Forge LLM that answers with a quote from the text; counts calls. No billable calls. */
function mockAi() {
  const ai = { calls: 0, mode: 'ok' };
  ai.chat = async (req) => {
    ai.calls++;
    if (ai.mode === 'unavailable') throw new Error('upstream unavailable');
    const text = req.messages[1].content[0].text.replace(/^<ITEM>|<\/ITEM>$/g, '');
    const args = raw({ categories: /prescription/.test(text) ? [{ value: 'health', basis: 'implied', evidence_quote: 'prescription' }] : [] });
    return { choices: [{ message: { tool_calls: [{ function: { name: 'report_privacy_signals', arguments: JSON.stringify(args) } }] } }], usage: { prompt_tokens: 900, completion_tokens: 120 } };
  };
  return ai;
}
const TODAY = (w) => new Date(w.clock()).toISOString().slice(0, 10);
const setDailyCalls = (w, n) => w.fake.use.set(TODAY(w), { llm_calls: n, fallbacks: 0, screenings: 0 });

// ---- historical approval compatibility (AI off: the development default) --------------------------
test('upgrade: a 1.0.0 approval whose text t2 reads identically stays valid, is confirmed without a re-check, and later edits carry over normally', async () => {
  const w = await world({ sod: 'off' });
  await legacyState(w, 10001, w.issues[10001].description);
  await enforce(w);
  assert.equal(await gate(w), 'ALLOW_APPROVED'); // same fingerprint: nothing unseen
  const r = await migrate(w);
  assert.deepEqual([r.probed, r.confirmed, r.recheck], [1, 1, 0]);
  assert.equal((await decisionsOf(w)).length, 1); // nothing appended
  assert.equal(await gate(w), 'ALLOW_APPROVED');
  // With AI off, the owed refresh ran rule-based and stored a current-extraction screening.
  assert.deepEqual([(await migrationOf(w)).state, extractedWithCurrentText((await viewOf(w)).pipeline_version)], ['done', true]);
  // The approval now has current-extraction evidence: a harmless edit carries over as for any approval.
  w.issues[10001].summary = 'Add session replay to the checkout flow with ReplayCloud';
  await w.screen(10001);
  assert.deepEqual([(await latestOf(w)).decision, await gate(w)], ['APPROVAL_RECONFIRMED', 'ALLOW_APPROVED_CARRIED']);
  assert.equal((await migrate(w)).probed, 0); // idempotent
  assert.equal((await w.desk(ADMIN).verifyLedger(ADMIN)).status, 'verified');
});

test('upgrade: a 1.0.0 approval edited BEFORE the migration confirmed it never carries over (no evidence the reviewer saw everything)', async () => {
  const w = await world({ sod: 'off' });
  await legacyState(w, 10001, w.issues[10001].description);
  w.issues[10001].summary = 'Add session replay to the checkout flow with ReplayCloud';
  await w.screen(10001);
  const latest = await latestOf(w);
  assert.deepEqual([latest.decision, latest.detail.reason], ['APPROVAL_INVALIDATED', 'EXTRACTION_UPDATED']);
});

test('upgrade: same text, but the updated rules find more than the 1.0.0 approval covered: invalidated (UPDATED_CHECK)', async () => {
  const w = await world({ sod: 'off' });
  w.issues[10001].summary = 'Engagement scores';
  w.issues[10001].description = adf("Track every user's clicks and score engagement. No personal data is stored.");
  // r1.0.0 let the negation clear this (R-NEG before the criteria): reproduce that stored result.
  await legacyState(w, 10001, w.issues[10001].description, { resultOverride: { outcome: 'CLEAR', findings: [], criteria: [], reasons: [{ ruleId: 'R-NEG', outcome: 'CLEAR', params: {} }] } });
  await enforce(w);
  assert.equal(await gate(w), 'ALLOW_APPROVED');
  await migrate(w);
  const latest = await latestOf(w);
  assert.deepEqual([latest.decision, latest.detail.reason, latest.detail.escalated], ['APPROVAL_INVALIDATED', 'UPDATED_CHECK', true]);
  assert.equal(await gate(w), 'APPROVAL_INVALIDATED');
});

test('upgrade: a task list 1.0.0 never read: re-checked automatically, needs a fresh human approval, then carries over normally', async () => {
  const w = await world({ sod: 'off' });
  w.issues[10001].summary = 'Order history page';
  w.issues[10001].description = doc(p(t('Show order history on the account page.')), taskList('Update the release notes'));
  await legacyState(w, 10001, doc(p(t('Show order history on the account page.'))));
  await enforce(w);
  assert.equal(await gate(w), 'CHANGED_RECHECKING'); // fingerprint moved: blocked before anything runs
  const before = await w.desk(REV1).workspace('SHOP-1', REV1);
  assert.deepEqual([before.screening.reason, before.screening.marksValid], ['reading_changed', false]);
  const r = await migrate(w);
  assert.deepEqual([r.recheck, r.dispatched], [1, 1]);
  const latest = await latestOf(w);
  assert.deepEqual([latest.decision, latest.detail.reason, latest.detail.olderExtraction, latest.detail.added], ['APPROVAL_INVALIDATED', 'EXTRACTION_UPDATED', { approvedWith: 't1', checkedWith: 't2' }, {}]);
  assert.equal(await gate(w), 'APPROVAL_INVALIDATED');
  const ws = await w.desk(REV1).workspace('SHOP-1', REV1);
  assert.equal(ws.review.decisions[0].detail.olderExtraction, true);
  assert.ok(ws.document.blocks.some((b) => b.text === 'Update the release notes')); // the reviewer now sees it
  await decision(w, REV1, 'SHOP-1', APPROVE);
  assert.equal(await gate(w), 'ALLOW_APPROVED');
  w.issues[10001].description = doc(p(t('Show order history on the account page.')), taskList('Update the release notes', 'Tag the build'));
  await w.screen(10001);
  assert.deepEqual([(await latestOf(w)).decision, await gate(w)], ['APPROVAL_RECONFIRMED', 'ALLOW_APPROVED_CARRIED']);
  const v = await w.desk(ADMIN).verifyLedger(ADMIN);
  assert.deepEqual([v.status, v.chainLength], ['verified', 4]);
  assert.equal((await decisionsOf(w))[0].pipeline_version, LEGACY_PV); // historical evidence untouched
});

test('upgrade: newly read content with new privacy signals is reported as added', async () => {
  const w = await world({ sod: 'off' });
  w.issues[10001].summary = 'Order history page';
  w.issues[10001].description = doc(p(t('Show order history on the account page.')), decisionList('Send patient health records to Acme Analytics'));
  await legacyState(w, 10001, doc(p(t('Show order history on the account page.'))));
  await migrate(w);
  const latest = await latestOf(w);
  assert.equal(latest.decision, 'APPROVAL_INVALIDATED');
  assert.ok(latest.detail.added.categories.includes('health'));
  assert.equal(latest.detail.reason, undefined); // a material change: the added signals explain it
});

test('upgrade: a link address 1.0.0 never read, and an expand title: both need a fresh approval', async () => {
  for (const [now, then] of [
    [doc(p(t('Send checkout events to '), t('our partner', link('https://acme-analytics.example/ingest')), t('.'))), doc(p(t('Send checkout events to our partner.')))],
    [doc({ type: 'expand', attrs: { title: 'Customer phone numbers' }, content: [p(t('Details inside.'))] }), doc(p(t('Details inside.')))],
  ]) {
    const w = await world({ sod: 'off' });
    w.issues[10001].summary = 'Analytics events';
    w.issues[10001].description = now;
    await legacyState(w, 10001, then);
    await enforce(w);
    assert.equal(await gate(w), 'CHANGED_RECHECKING');
    await migrate(w);
    assert.equal((await latestOf(w)).decision, 'APPROVAL_INVALIDATED');
    assert.equal(await gate(w), 'APPROVAL_INVALIDATED');
  }
});

test('upgrade: a 1.0.0 approval of a truncated description never passes again; the re-check invalidates it', async () => {
  const w = await world({ sod: 'off' });
  const paras = ['Record checkout sessions and segment shoppers who abandon carts containing prescription items.', ...Array.from({ length: 419 }, (_, i) => `Layout note ${i + 1}.`)];
  w.issues[10001].description = doc(...paras.map((x) => p(t(x))));
  await legacyState(w, 10001, w.issues[10001].description);
  await enforce(w);
  assert.equal(await gate(w), 'CONTENT_TOO_LONG');
  await migrate(w);
  const latest = await latestOf(w);
  assert.deepEqual([latest.decision, latest.detail.unscreenedText], ['APPROVAL_INVALIDATED', true]);
  assert.equal(await gate(w), 'CONTENT_TOO_LONG');
});

test('upgrade: a 1.0.0 approval of an item with an image is blocked at once, and invalidated by its one-time check', async () => {
  const w = await world({ sod: 'off' });
  w.issues[10001].description = doc(p(t('Record checkout sessions.')), { type: 'mediaSingle', content: [{ type: 'media', attrs: { id: 'm', type: 'file', collection: 'c' } }] });
  await legacyState(w, 10001, w.issues[10001].description); // 1.0.0 ignored the image: same fingerprint under t2
  await enforce(w);
  assert.equal(await gate(w), 'CONTENT_UNREADABLE'); // before the migration runs
  await migrate(w);
  const latest = await latestOf(w);
  assert.deepEqual([latest.decision, latest.detail.reason, latest.detail.unreadableContent], ['APPROVAL_INVALIDATED', 'UNREADABLE_CONTENT', true]);
  assert.equal(await gate(w), 'CONTENT_UNREADABLE');
  assert.equal((await w.desk(ADMIN).verifyLedger(ADMIN)).status, 'verified');
});

test('upgrade (pinned choice): if the image is removed before the one-time check, the 1.0.0 approval of the identical, now fully readable text stands', async () => {
  // The approval covers exactly the current text, every part of which the check and the reviewer can
  // read; what it was granted next to (the image) is no longer in the work item. Same rule as for any
  // approval: it covers the text it was made on.
  const w = await world({ sod: 'off' });
  const text = p(t('Record checkout sessions.'));
  w.issues[10001].description = doc(text, { type: 'mediaSingle', content: [{ type: 'media', attrs: { id: 'm', type: 'file', collection: 'c' } }] });
  await legacyState(w, 10001, w.issues[10001].description);
  await enforce(w);
  assert.equal(await gate(w), 'CONTENT_UNREADABLE');
  w.issues[10001].description = doc(text); // a real edit: the image is taken out
  await w.screen(10001);
  assert.deepEqual([(await decisionsOf(w)).length, await gate(w)], [1, 'ALLOW_APPROVED']);
  await migrate(w); // the one-time check finds nothing new either
  assert.deepEqual([(await decisionsOf(w)).length, await gate(w)], [1, 'ALLOW_APPROVED']);
});
test('t2 malformed entries (no type, bare strings, null in a content list) are flagged, never silently skipped; the text is unchanged', () => {
  const cases = [
    doc(p(t('a')), { content: [p(t('typeless container'))] }),
    doc(p(t('a'), { text: 'typeless inline' })),
    doc(p(t('a')), 'bare string block'),
    doc(p(t('a'), 'bare string inline')),
    doc(p(t('a')), null),
    { content: [p(t('a'))] }, // a description that is not a doc node
  ];
  for (const d of cases) assert.deepEqual(adfToBlocks(d).unsupported, ['unknown'], JSON.stringify(d).slice(0, 80));
  assert.deepEqual(adfToBlocks(doc(p(t('a')), 'bare string block')).blocks.map((b) => b.text), ['a']);
  for (const d of [null, undefined, '', 'plain text description']) assert.deepEqual(adfToBlocks(d).unsupported, [], String(d));
});
test('upgrade: an undecided 1.0.0 item with newly read content is re-checked, so it is not left at "check in progress"', async () => {
  const w = await world({ sod: 'off' });
  w.issues[10001].description = doc(p(t('Record checkout sessions.')), taskList('Segment shoppers by prescription items'));
  await legacyState(w, 10001, doc(p(t('Record checkout sessions.'))), { approve: false });
  await enforce(w);
  assert.equal(await gate(w), 'CHECK_IN_PROGRESS');
  await migrate(w);
  assert.equal(await gate(w), 'REVIEW_REQUIRED');
  assert.ok((await w.desk(REV1).workspace('SHOP-1', REV1)).screening.result.findings.some((f) => f.signal === 'health'));
});

// ---- migration guarantees (AI on, mocked) ------------------------------------------------------------
async function aiWorld() {
  const ai = mockAi();
  const w = await world({ chat: ai.chat, sod: 'off' });
  w.issues[10003] = { key: 'SHOP-3', projectKey: 'SHOP', summary: 'Order history page', description: doc(p(t('Show order history.')), taskList('Update the release notes')), reporterId: 'acc-reporter', assigneeId: null, hiddenFrom: [] };
  await legacyState(w, 10001, w.issues[10001].description); // unchanged under t2 → confirmed, refresh owed
  await legacyState(w, 10003, doc(p(t('Show order history.')))); // moved under t2 → re-check owed
  await enforce(w);
  return { w, ai };
}

test('migration (1): background share of the AI daily budget used up: re-checks run rule-based and stay owed; refreshes wait; real edits still get AI', async () => {
  const { w, ai } = await aiWorld();
  setDailyCalls(w, 150); // the background share (50 % of 300) is used up; 150 remain for real edits
  await w.screening.migrateTextExtraction();
  assert.deepEqual(w.queue.map((j) => [j.issueId, j.migration]), [['10003', 'recheck']]); // no refresh is even queued
  await w.drain();
  const moved = await migrationOf(w, '10003');
  assert.equal(moved.state, 'ai_pending');
  assert.deepEqual([(await viewOf(w, '10003')).mode, (await viewOf(w, '10003')).ai_status], ['rules', 'over_budget']); // labelled honestly
  assert.equal((await latestOf(w, '10003')).decision, 'APPROVAL_INVALIDATED'); // the old approval is gone either way
  assert.equal((await migrationOf(w, '10001')).state, 'confirmed'); // not dispatched: nothing stored, the AI result is owed
  assert.equal(extractedWithCurrentText((await viewOf(w, '10001')).pipeline_version), false);
  assert.equal(await gate(w), 'ALLOW_APPROVED'); // unchanged text: its approval is not stale
  assert.equal(ai.calls, 0);
  // A real edit: the full budget applies.
  w.issues[10002].description = adf('Send employee bank details and prescription notes to PayrollCo every month.');
  await w.screen(10002);
  assert.deepEqual([(await viewOf(w, '10002')).mode, ai.calls], ['ai', 1]);
});

test('migration (2): background spend account used up (50 % of the cap): same guarantees as for the daily budget', async () => {
  const { w, ai } = await aiWorld();
  w.fake.spendBackground.micros = 2_500_000; // the migration has spent its share of the $5 cap
  w.fake.spendState.micros = 2_500_000; // (that spend is also part of the total)
  await migrate(w);
  assert.deepEqual([(await migrationOf(w, '10003')).state, (await viewOf(w, '10003')).ai_status], ['ai_pending', 'spend_cap_reached']);
  assert.equal((await migrationOf(w, '10001')).state, 'confirmed');
  w.issues[10002].description = adf('Send employee bank details and prescription notes to PayrollCo every month.');
  await w.screen(10002);
  assert.deepEqual([(await viewOf(w, '10002')).mode, ai.calls], ['ai', 1]); // real edits keep the other half
});

test('migration (2b): real edits having spent half the cap does not stop the migration (it has its own account)', async () => {
  const { w, ai } = await aiWorld();
  w.fake.spendState.micros = 2_600_000; // spent by real edits
  await migrate(w);
  assert.deepEqual([(await migrationOf(w, '10003')).state, (await migrationOf(w, '10001')).state], ['done', 'done']);
  assert.equal(ai.calls, 2);
  assert.ok(w.fake.spendBackground.micros > 0 && w.fake.spendBackground.micros < 2_500_000);
});

test('migration (5): a rule-based migration result is followed by an AI-assisted check once the budget allows, and only then counts as done', async () => {
  const { w, ai } = await aiWorld();
  setDailyCalls(w, 300); // the whole daily budget is used up
  await migrate(w);
  const owed = await migrationOf(w, '10003');
  assert.equal(owed.state, 'ai_pending');
  assert.ok(owed.next_at > w.clock()); // retried tomorrow, not in a busy loop
  await migrate(w); // same day: nothing is dispatched again
  assert.equal(ai.calls, 0);
  w.advance(24 * 3600 * 1000); // a new day: a fresh budget
  await migrate(w);
  assert.equal(ai.calls, 2); // the owed AI check of 10003 and the refresh of 10001
  assert.deepEqual([(await migrationOf(w, '10003')).state, (await viewOf(w, '10003')).mode], ['done', 'ai']);
  assert.deepEqual([(await migrationOf(w, '10001')).state, (await viewOf(w, '10001')).mode], ['done', 'ai']);
  assert.equal(await gate(w), 'ALLOW_APPROVED'); // the unchanged 1.0.0 approval survived its first AI-assisted check
});

test('migration (5b): a refresh of unchanged text whose AI call fails is deferred, never stored as a finished rule-based result', async () => {
  const { w, ai } = await aiWorld();
  ai.mode = 'unavailable';
  const before = (await viewOf(w)).screening_id;
  await migrate(w);
  const row = await migrationOf(w);
  assert.equal(row.state, 'confirmed'); // still owed
  assert.ok(row.next_at > w.clock() && row.attempts === 1); // backed off
  assert.equal((await viewOf(w)).screening_id, before); // the existing result is kept as is
  assert.equal(extractedWithCurrentText((await viewOf(w)).pipeline_version), false);
  assert.equal(await gate(w), 'ALLOW_APPROVED'); // unchanged text: the approval is not stale
  ai.mode = 'ok';
  await migrate(w); // not yet due: nothing is retried in a busy loop
  assert.equal((await migrationOf(w)).state, 'confirmed');
  w.advance(31 * 60_000); // past the first back-off (30 min)
  await migrate(w);
  assert.deepEqual([(await migrationOf(w)).state, (await viewOf(w)).mode], ['done', 'ai']);
});

test('migration (3): a real edit arriving while a migration job is queued is screened as a real edit, with the full budget', async () => {
  const { w, ai } = await aiWorld();
  setDailyCalls(w, 150); // background share used up
  await w.screening.migrateTextExtraction(); // dispatches the re-check of 10003 (not yet processed)
  assert.ok(w.queue.some((j) => j.issueId === '10003' && j.migration === 'recheck'));
  assert.deepEqual(w.queue.find((j) => j.issueId === '10003').__opts, { concurrency: { key: 'a25-text-migration', limit: 1 } });
  w.issues[10003].description = doc(p(t('Show order history and prescription reminders.')), taskList('Update the release notes'));
  await w.screening.onIssueEvent({ issueId: '10003', issueKey: 'SHOP-3', projectKey: 'SHOP', contentChange: true });
  // The queued migration job runs first and finds the edit: it is screened as a real edit, with AI.
  await w.screening.processJob(w.queue.shift());
  assert.deepEqual([(await viewOf(w, '10003')).mode, ai.calls], ['ai', 1]); // not limited to the background share
  await w.drain();
  assert.equal((await viewOf(w, '10003')).mode, 'ai');
  assert.ok((await viewOf(w, '10003')).result.findings.some((f) => f.signal === 'health'));
  assert.equal((await migrationOf(w, '10003')).state, 'done');
  assert.equal(ai.calls, 1); // the second job reused the identical screening
  assert.equal(ALLOW(await gate(w, 'SHOP-3')), false);
});

test('migration (4): interrupted probes and lost queue messages resume safely and stay bounded', async () => {
  const { w } = await aiWorld();
  w.jiraFailure.current = new Error('jira down');
  let r = await w.screening.migrateTextExtraction();
  assert.deepEqual([r.retry, r.dispatched], [2, 0]);
  assert.equal((await migrationOf(w, '10003')).state, 'probe_retry');
  assert.equal((await w.screening.migrateTextExtraction()).probed, 0); // not before its back-off
  assert.equal(await gate(w, 'SHOP-3'), 'SYSTEM_UNAVAILABLE'); // fail closed while Jira is down
  w.jiraFailure.current = null;
  w.advance(11 * 60_000);
  r = await w.screening.migrateTextExtraction(); // probes again and dispatches
  assert.deepEqual([r.probed, r.recheck], [2, 1]);
  w.queue.length = 0; // the dispatched message is lost
  assert.equal(await gate(w, 'SHOP-3'), 'CHANGED_RECHECKING'); // still blocked
  w.advance(6 * 60_000);
  assert.ok((await w.screening.reconcile()).requeued >= 1); // the QUEUED row is re-sent
  await w.drain();
  assert.equal((await latestOf(w, '10003')).decision, 'APPROVAL_INVALIDATED');
  // Repeated probe failures end in an ordinary re-check, never an endless retry.
  const w2 = (await aiWorld()).w;
  w2.jiraFailure.current = new Error('jira down');
  for (let i = 0; i < 5; i++) {
    await w2.screening.migrateTextExtraction();
    w2.advance(24 * 3600 * 1000);
  }
  assert.equal((await migrationOf(w2, '10003')).state, 'recheck');
});

test('migration (review): a re-check is never starved by refreshes that cannot run', async () => {
  const ai = mockAi();
  const w = await world({ chat: ai.chat, sod: 'off' });
  // 25 unchanged items (refresh owed, older) and one moved item (re-check owed, newest).
  for (let i = 0; i < 25; i++) {
    const id = 11000 + i;
    w.issues[id] = { key: `SHOP-${id}`, projectKey: 'SHOP', summary: `Item ${i}`, description: adf('Record checkout sessions.'), reporterId: 'acc-reporter', assigneeId: null, hiddenFrom: [] };
    await legacyState(w, id, w.issues[id].description, { approve: false });
  }
  w.advance(1000);
  w.issues[10003] = { key: 'SHOP-3', projectKey: 'SHOP', summary: 'Order history page', description: doc(p(t('Show order history.')), taskList('Update the release notes')), reporterId: 'acc-reporter', assigneeId: null, hiddenFrom: [] };
  await legacyState(w, 10003, doc(p(t('Show order history.'))));
  setDailyCalls(w, 300); // no AI at all today: refreshes cannot run
  await w.screening.migrateTextExtraction({ probeLimit: 30 });
  assert.deepEqual(w.queue.map((j) => [j.issueId, j.migration]), [['10003', 'recheck']]);
});

test('migration (review): a judgement deferred by a restore (real edit during the restore) is retried afterwards, not lost', async () => {
  const w = await world({ sod: 'off' });
  w.issues[10001].summary = 'Order history page';
  w.issues[10001].description = doc(p(t('Show order history on the account page.')), taskList('Update the release notes'));
  await legacyState(w, 10001, doc(p(t('Show order history on the account page.'))));
  await w.screening.migrateTextExtraction({ dispatchLimit: 0 }); // probe: recheck (fingerprint moved)
  await w.fake.repos.recoverySessions.insert({ tokenHash: 'y'.repeat(64), actor: ADMIN, digest: 'd', createdAt: w.clock(), expiresAt: w.clock() + 600_000 });
  // A real edit during the restore is screened, but its approval judgement is deferred by the restore.
  w.issues[10001].summary = 'Order history page (v2)';
  await w.screen(10001);
  assert.equal((await migrationOf(w)).state, 'rejudge');
  assert.equal((await decisionsOf(w)).length, 1);
  assert.equal(String(await gate(w)).startsWith('ALLOW'), false);
  // After the restore: the stored screening is judged (no new screening): never carried over.
  w.advance(11 * 60_000);
  await migrate(w);
  assert.deepEqual([(await latestOf(w)).decision, (await latestOf(w)).detail.reason, (await migrationOf(w)).state], ['APPROVAL_INVALIDATED', 'EXTRACTION_UPDATED', 'done']);
});

test('migration (review): a deferred judgement sees an image added in the meantime (the stored screening predates it)', async () => {
  const w = await world({ sod: 'off' });
  w.issues[10001].summary = 'Order history page';
  w.issues[10001].description = doc(p(t('Show order history on the account page.')), taskList('Update the release notes'));
  await legacyState(w, 10001, doc(p(t('Show order history on the account page.'))));
  await w.screening.migrateTextExtraction({ dispatchLimit: 0 });
  await w.fake.repos.recoverySessions.insert({ tokenHash: 'y'.repeat(64), actor: ADMIN, digest: 'd', createdAt: w.clock(), expiresAt: w.clock() + 600_000 });
  w.issues[10001].summary = 'Order history page (v2)';
  await w.screen(10001);
  assert.equal((await migrationOf(w)).state, 'rejudge');
  // An image is added while the judgement waits: same text, same fingerprint.
  w.issues[10001].description = { ...w.issues[10001].description, content: [...w.issues[10001].description.content, { type: 'mediaSingle', content: [{ type: 'media', attrs: { id: 'img', type: 'file', collection: 'c' } }] }] };
  w.advance(11 * 60_000);
  await migrate(w);
  const latest = await latestOf(w);
  assert.deepEqual([latest.decision, latest.detail.unreadableContent, (await migrationOf(w)).state], ['APPROVAL_INVALIDATED', true, 'done']);
  assert.equal(await gate(w), 'CONTENT_UNREADABLE');
});
test('migration (review): stuck migration jobs re-sent by the reconciler stay background jobs', async () => {
  const { w, ai } = await aiWorld();
  setDailyCalls(w, 150);
  await w.screening.migrateTextExtraction();
  w.queue.length = 0; // lost
  w.advance(6 * 60_000);
  await w.screening.reconcile();
  const resent = w.queue.find((j) => j.issueId === '10003');
  assert.deepEqual([resent.migration, resent.__opts?.concurrency?.key], ['recheck', 'a25-text-migration']);
  await w.drain();
  assert.equal(ai.calls, 0); // still within the (used-up) background share: no AI
});

test('migration (review): repeated INVALID AI output gives up on AI after a bound, then the 1.0.0 approval still gets its updated check', async () => {
  const ai = mockAi();
  const w = await world({ chat: async () => (ai.calls++, { choices: [{ message: { content: 'not a tool call' } }], usage: { prompt_tokens: 900, completion_tokens: 20 } }), sod: 'off' });
  w.issues[10001].description = adf("Track every user's clicks and score engagement. No personal data is stored.");
  await legacyState(w, 10001, w.issues[10001].description, { resultOverride: { outcome: 'CLEAR', findings: [], criteria: [], reasons: [{ ruleId: 'R-NEG', outcome: 'CLEAR', params: {} }] } });
  const before = (await viewOf(w)).screening_id;
  for (let i = 0; i < 5; i++) {
    await migrate(w);
    w.advance(24 * 3600 * 1000);
    assert.equal((await viewOf(w)).screening_id, before, `attempt ${i + 1}: deferred, the earlier result is kept`);
  }
  await migrate(w); // the 6th invalid output: give up on AI
  assert.equal(ai.calls, 6);
  const m = await migrationOf(w);
  assert.deepEqual([m.state, m.ai_failures], ['ai_failed', 6]);
  assert.deepEqual([(await viewOf(w)).mode, (await viewOf(w)).ai_status], ['rules', 'malformed_output']); // stored, labelled
  assert.deepEqual([(await latestOf(w)).decision, (await latestOf(w)).detail.reason], ['APPROVAL_INVALIDATED', 'UPDATED_CHECK']); // judged
  await migrate(w);
  assert.equal(ai.calls, 6); // no further attempts
  assert.equal((await w.screening.textMigrationStatus()).counts.ai_failed, 1); // reported (Settings)
});

test('migration (review A): a long AI outage or no budget never gives up; the AI-assisted check runs when AI returns', async () => {
  const { w, ai } = await aiWorld();
  ai.mode = 'unavailable';
  for (let i = 0; i < 12; i++) {
    await migrate(w);
    w.advance(13 * 3600 * 1000);
  }
  const during = await migrationOf(w);
  assert.notEqual(during.state, 'ai_failed');
  assert.equal(during.ai_failures, 0);
  ai.mode = 'ok';
  for (let i = 0; i < 3; i++) {
    w.advance(24 * 3600 * 1000);
    await migrate(w);
  }
  assert.deepEqual([(await migrationOf(w)).state, (await viewOf(w)).mode], ['done', 'ai']);
});

test('migration (review 3-1): a long outage costs at most one failed background call per back-off, and the migration completes when AI returns', async () => {
  const ai = mockAi();
  const w = await world({ chat: ai.chat, sod: 'off' });
  for (let i = 0; i < 60; i++) {
    const id = 12000 + i;
    w.issues[id] = { key: `SHOP-${id}`, projectKey: 'SHOP', summary: `Item ${i}`, description: adf('Record checkout sessions.'), reporterId: 'acc-reporter', assigneeId: null, hiddenFrom: [] };
    await legacyState(w, id, w.issues[id].description);
  }
  ai.mode = 'unavailable';
  for (let i = 0; i < 36 * 12; i++) { // 36 h of 5-minute runs
    await migrate(w);
    w.advance(5 * 60_000 - 60_000);
  }
  const outageCalls = ai.calls;
  assert.ok(outageCalls <= 15, `${outageCalls} AI calls during the outage`); // breaker: ~1 per back-off, not one per item
  assert.ok(w.fake.spendBackground.micros < 100_000, `${w.fake.spendBackground.micros} µ$ reserved by failed calls`);
  assert.equal((await w.screening.textMigrationStatus()).waitingForAi, 'ai_unavailable'); // Settings says why
  ai.mode = 'ok';
  for (let i = 0; i < 12 * 8; i++) { // 8 h after AI returns
    await migrate(w);
    w.advance(5 * 60_000 - 60_000);
  }
  const counts = (await w.screening.textMigrationStatus()).counts;
  assert.deepEqual(counts, { done: 60 });
  assert.deepEqual(await w.fake.repos.aiBreaker.get('background'), { failures: 0, untilAt: 0 }); // closed again after a success
});

test('migration (review 3-3): one invalid AI answer is counted once, even when its judgement had to be repeated', async () => {
  const ai = mockAi();
  const w = await world({ chat: async () => (ai.calls++, { choices: [{ message: { content: 'not a tool call' } }], usage: { prompt_tokens: 900, completion_tokens: 20 } }), sod: 'off' });
  w.issues[10001].summary = 'Order history page';
  w.issues[10001].description = doc(p(t('Show order history.')), taskList('Update the release notes'));
  await legacyState(w, 10001, doc(p(t('Show order history.'))));
  const realLatest = w.fake.repos.decisions.latest;
  let failOnce = true;
  w.fake.repos.decisions.latest = async (id) => {
    if (failOnce) {
      failOnce = false;
      throw new Error('db hiccup');
    }
    return realLatest(id);
  };
  await migrate(w); // re-check: invalid AI output (stored rule-based), hook fails → rejudge
  assert.deepEqual([(await migrationOf(w)).state, (await migrationOf(w)).ai_failures], ['rejudge', 1]);
  w.advance(11 * 60_000);
  await migrate(w); // the re-judgement: no new AI call, no second count
  assert.equal(ai.calls, 1);
  assert.equal((await migrationOf(w)).ai_failures, 1);
  assert.equal((await latestOf(w)).decision, 'APPROVAL_INVALIDATED');
});

test('migration (review B): nothing is dispatched that the reservation would refuse (background account just under its cap)', async () => {
  const { w, ai } = await aiWorld();
  await w.screening.migrateTextExtraction({ dispatchLimit: 0 }); // probe
  w.fake.spendBackground.micros = 2_500_000 - 100;
  w.fake.spendState.micros = 2_500_000 - 100;
  const r = await w.screening.migrateTextExtraction();
  assert.deepEqual(w.queue.map((j) => j.migration), ['recheck']); // the re-check must run (rule-based); no refresh is queued
  assert.equal(r.dispatched, 1);
  await w.drain();
  assert.equal(ai.calls, 0);
  assert.equal((await migrationOf(w)).state, 'confirmed'); // still owed, untouched
});

test('migration (review C): when real edits have spent most of the cap, background work leaves the rest for real edits', async () => {
  const { w, ai } = await aiWorld();
  w.fake.spendState.micros = 4_990_000; // 99.8 % of $5, spent by real edits
  await migrate(w);
  assert.equal(ai.calls, 0); // background stops short of the real-edit reserve
  assert.equal(w.fake.spendBackground.micros, 0);
  assert.equal((await migrationOf(w, '10001')).attempts, 0); // the refresh was not even dispatched
  w.fake.spendState.micros = 3_600_000; // below cap × 75 % minus a worst-case call: background may run
  w.advance(24 * 3600 * 1000);
  await migrate(w);
  assert.ok(ai.calls >= 1 && w.fake.spendState.micros <= 3_750_000);
  w.issues[10002].description = adf('Send employee bank details and prescription notes to PayrollCo every month.');
  await w.screen(10002);
  assert.equal((await viewOf(w, '10002')).mode, 'ai'); // real edits keep their reserve
});

test('migration (review D): a re-judgement of a RULE-BASED screening runs even while AI has no budget', async () => {
  const { w } = await aiWorld();
  setDailyCalls(w, 300); // no AI at all
  // The re-check of the moved item runs rule-based, but its approval judgement fails once.
  const fail = { on: true };
  const realList = w.fake.repos.decisions.latest;
  w.fake.repos.decisions.latest = async (id) => {
    if (fail.on && id === '10003') {
      fail.on = false;
      throw new Error('db hiccup');
    }
    return realList(id);
  };
  await migrate(w);
  assert.equal((await migrationOf(w, '10003')).state, 'rejudge');
  assert.equal((await viewOf(w, '10003')).mode, 'rules');
  assert.equal(await gate(w, 'SHOP-3'), 'CHANGED_RECHECKING'); // blocked meanwhile
  w.advance(11 * 60_000);
  await migrate(w);
  assert.deepEqual([(await latestOf(w, '10003')).decision, (await latestOf(w, '10003')).detail.reason], ['APPROVAL_INVALIDATED', 'EXTRACTION_UPDATED']);
  assert.notEqual((await migrationOf(w, '10003')).state, 'rejudge');
  assert.equal(await gate(w, 'SHOP-3'), 'APPROVAL_INVALIDATED');
});

test('migration (review): queued migration jobs do not run during a restore; the work stays owed', async () => {
  const { w, ai } = await aiWorld();
  await w.screening.migrateTextExtraction(); // dispatches the re-check and the refresh
  await w.fake.repos.recoverySessions.insert({ tokenHash: 'z'.repeat(64), actor: ADMIN, digest: 'd', createdAt: w.clock(), expiresAt: w.clock() + 600_000 });
  await w.drain();
  assert.equal(ai.calls, 0); // neither the refresh nor the re-check ran
  assert.deepEqual([(await migrationOf(w, '10001')).state, (await decisionsOf(w, '10001')).length], ['confirmed', 1]);
  assert.deepEqual([(await migrationOf(w, '10003')).state, (await decisionsOf(w, '10003')).length], ['recheck', 1]);
  assert.equal(await gate(w, 'SHOP-3'), 'RESTORE_INCOMPLETE');
  w.advance(11 * 60_000);
  await migrate(w);
  assert.deepEqual([(await migrationOf(w, '10001')).state, (await migrationOf(w, '10003')).state], ['done', 'done']);
  assert.equal((await latestOf(w, '10003')).decision, 'APPROVAL_INVALIDATED');
});

test('migration (review): a probe-confirmed 1.0.0 approval edited before its refresh carries over normally', async () => {
  const w = await world({ sod: 'off', chat: mockAi().chat });
  await legacyState(w, 10001, w.issues[10001].description);
  setDailyCalls(w, 300); // the refresh cannot run today
  await w.screening.migrateTextExtraction(); // probe: confirmed, nothing dispatched
  assert.equal((await migrationOf(w)).state, 'confirmed');
  setDailyCalls(w, 0);
  w.issues[10001].summary = 'Add session replay to the checkout flow with ReplayCloud';
  await w.screen(10001);
  assert.deepEqual([(await latestOf(w)).decision, await gate(w)], ['APPROVAL_RECONFIRMED', 'ALLOW_APPROVED_CARRIED']);
});

test('migration (6a): two overlapping scheduled runs queue each work item once (conditional QUEUED transition)', async () => {
  const { w } = await aiWorld();
  await w.screening.migrateTextExtraction({ dispatchLimit: 0 }); // probe only
  await Promise.all([w.screening.migrateTextExtraction(), w.screening.migrateTextExtraction()]);
  assert.equal(w.queue.filter((j) => j.issueId === '10003').length, 1);
  assert.equal(w.queue.filter((j) => j.issueId === '10001').length, 1);
});

test('migration (6): duplicate runs and duplicate deliveries are idempotent', async () => {
  const { w, ai } = await aiWorld();
  await w.screening.migrateTextExtraction();
  await w.screening.migrateTextExtraction(); // second run before the jobs are processed
  const jobs = w.queue.filter((j) => j.issueId === '10003');
  assert.equal(jobs.length, 1);
  w.queue.push({ ...jobs[0] }); // at-least-once delivery: the same job twice
  await w.drain();
  assert.equal((await decisionsOf(w, '10003')).length, 2); // one approval, one invalidation
  assert.equal(ai.calls, 2); // 10003 once (the duplicate reused it) + 10001's refresh once
  assert.equal((await w.desk(ADMIN).verifyLedger(ADMIN)).status, 'verified');
});

test('migration (7): paused while a restore of the decision record is in progress; gate stays closed; resumes afterwards', async () => {
  const { w } = await aiWorld();
  await w.fake.repos.recoverySessions.insert({ tokenHash: 'x'.repeat(64), actor: ADMIN, digest: 'd', createdAt: w.clock(), expiresAt: w.clock() + 600_000 });
  const r = await w.screening.migrateTextExtraction();
  assert.deepEqual([r.paused, r.probed, w.queue.length], [true, 0, 0]);
  assert.equal(await gate(w), 'RESTORE_INCOMPLETE');
  w.advance(11 * 60_000); // the session expires
  assert.equal((await migrate(w)).probed, 2);
});

test('migration (8): no stale approval passes at any point while migration is pending', async () => {
  const { w } = await aiWorld();
  setDailyCalls(w, 300);
  const seen = [await gate(w, 'SHOP-3')];
  await w.screening.migrateTextExtraction();
  seen.push(await gate(w, 'SHOP-3')); // probed, job queued
  await w.drain();
  seen.push(await gate(w, 'SHOP-3')); // re-checked rule-based, AI owed
  w.advance(24 * 3600 * 1000);
  await migrate(w);
  seen.push(await gate(w, 'SHOP-3')); // AI-assisted check done
  assert.deepEqual(seen.map(ALLOW), [false, false, false, false]);
  assert.equal(seen.at(-1), 'APPROVAL_INVALIDATED');
});

test('migration: bounded batches, decided items first, only in-scope projects', async () => {
  const w = await world({ sod: 'off', aiEnv: { A25_SCOPE_PROJECTS: 'SHOP' } });
  w.issues[10003] = { key: 'SHOP-3', projectKey: 'SHOP', summary: 'Undecided item', description: adf('Record checkout sessions.'), reporterId: 'acc-reporter', assigneeId: null, hiddenFrom: [] };
  await legacyState(w, 10003, w.issues[10003].description, { approve: false });
  w.advance(1000);
  await legacyState(w, 10001, w.issues[10001].description); // decided, updated later
  await legacyState(w, 10002, w.issues[10002].description, { approve: false }); // HR: out of scope
  assert.equal((await w.screening.migrateTextExtraction({ probeLimit: 1 })).probed, 1);
  assert.ok(await migrationOf(w, '10001')); // the decided item first
  assert.equal(await migrationOf(w, '10003'), null);
  await migrate(w);
  await migrate(w);
  assert.ok(await migrationOf(w, '10003'));
  assert.equal(await migrationOf(w, '10002'), null); // never selected
});

test('presenter: a moved fingerprint on an older-extraction result is explained as "reads more", otherwise as a text change', () => {
  const row = { state: 'SCREENED', screened_fp: 'a' };
  const s = (pv) => ({ screening_id: 's', outcome: 'REVIEW_REQUIRED', mode: 'rules', pipeline_version: pv, result: { findings: [], reasons: [], trace: [] } });
  assert.equal(presentScreening(row, s(LEGACY_PV), 'b').reason, 'reading_changed');
  assert.equal(presentScreening(row, s('t2.r1.1.0.f2.noai'), 'b').reason, 'content_changed');
  assert.equal(presentScreening(row, s(LEGACY_PV), 'a').reason, 'pipeline_changed');
});
test('migration (sign-off): Settings says when the migration is paused by a restore, and stops saying it afterwards', async () => {
  const w = await world({ sod: 'off' });
  w.issues[10001].description = doc(p(t('Show order history.')), taskList('Update the release notes'));
  await legacyState(w, 10001, doc(p(t('Show order history.'))));
  await w.screening.migrateTextExtraction({ dispatchLimit: 0 });
  assert.equal((await w.screening.textMigrationStatus()).paused, false);
  await w.fake.repos.recoverySessions.insert({ tokenHash: 'z'.repeat(64), actor: ADMIN, digest: 'd', createdAt: w.clock(), expiresAt: w.clock() + 600_000 });
  assert.equal((await w.screening.textMigrationStatus()).paused, true);
  assert.equal((await w.screening.migrateTextExtraction()).paused, true); // the same condition stops the work
  w.advance(11 * 60_000);
  assert.equal((await w.screening.textMigrationStatus()).paused, false);
  await migrate(w);
  assert.deepEqual((await w.screening.textMigrationStatus()).counts, { done: 1 });
  assert.equal((await w.screening.textMigrationStatus()).paused, false); // nothing owed: never "paused"
});
