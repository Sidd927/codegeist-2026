// Stage A regression tests: AI may ADD evidence but never weaken trusted (rule-based) evidence or
// lower a risk outcome; a "no personal data" statement cannot outrank high-risk criteria; and an
// approval can never cover description text beyond the screening limits.
// Pure core tests plus REAL screening → review → gate services over in-memory repositories; the LLM
// transport is a MOCK (no billable calls). Synthetic data only. Run: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import * as screeningText from '../src/core/screening-text.js';
import { adfToBlocks } from '../src/core/text.js';
import { analyse, pipelineVersion } from '../src/core/analyse.js';
import { evaluate, severityOf, RULES_VERSION } from '../src/core/rules.js';
import { validateExtraction } from '../src/core/extraction/schema.js';
import { verifySignals } from '../src/core/extraction/verify.js';
import { extractWithRules } from '../src/core/extraction/fallback.js';
import { signalSetOf, recheckVerdict } from '../src/core/review.js';
import { world, decision, adf, REV1, ADMIN, APPROVE, nextRid } from './world.mjs';
import { directApproval } from './legacy.mjs';

const { buildScreeningText, fingerprint } = screeningText;
const NOINV = { configured: false, approvedVendors: [], projectCategories: [] };
const raw = (over = {}) => ({ categories: [], criteria: [], recipients: [], transfers: [], retention: [], purposes: [], no_personal_data_statement: [], data_subjects: [], open_questions: [], change_type: 'new_processing', ...over });
const st = (summary, description = null) => buildScreeningText({ summary, description });
const ruleIds = (r) => r.reasons.map((x) => x.ruleId);

// =================================================================================================
// 1. Recipients: a vendor the floor identifies as external stays external
// =================================================================================================
const TWILIO_TEXT = st("Send order confirmations to each customer's phone number via Twilio, our in-house messaging team.");

test('recipient: AI "external:false" for a floor-external vendor keeps the vendor finding and the outcome (was INVENTORY_UPDATE)', () => {
  const rules = analyse(TWILIO_TEXT, null, 'rules', NOINV).result;
  assert.equal(rules.outcome, 'REVIEW_REQUIRED');
  const a = analyse(TWILIO_TEXT, raw({
    categories: [{ value: 'contact', basis: 'explicit', evidence_quote: 'phone number' }],
    recipients: [{ name: 'Twilio', external: false, evidence_quote: 'Twilio, our in-house messaging team' }],
  }), 'ai', NOINV);
  assert.equal(a.ok, true);
  assert.equal(a.result.outcome, 'REVIEW_REQUIRED');
  assert.deepEqual(ruleIds(a.result), ['R-VENDOR']);
  const vendor = a.result.findings.filter((f) => f.kind === 'external_sharing');
  assert.deepEqual(vendor.map((f) => [f.signal, f.provenance]), [['Twilio', 'rules']]);
  assert.deepEqual(signalSetOf(a.result).recipients, ['twilio']);
});

test('recipient: name matching is case-insensitive, and "external" wins whichever source says it', () => {
  const a = analyse(TWILIO_TEXT, raw({ recipients: [{ name: 'TWILIO', external: false, evidence_quote: 'Twilio' }] }), 'ai', NOINV);
  assert.deepEqual(a.result.findings.filter((f) => f.kind === 'external_sharing').map((f) => f.signal), ['Twilio']);
  // A differently named AI entry cannot hide the floor vendor either.
  const b = analyse(TWILIO_TEXT, raw({ recipients: [{ name: 'Twilio messaging team', external: false, evidence_quote: 'Twilio, our in-house messaging team' }] }), 'ai', NOINV);
  assert.deepEqual(b.result.findings.filter((f) => f.kind === 'external_sharing').map((f) => f.signal), ['Twilio']);
});

test('recipient: unchanged behaviour — an AI external vendor keeps its AI evidence; an AI internal team the floor does not know stays internal', () => {
  const a = analyse(TWILIO_TEXT, raw({ recipients: [{ name: 'Twilio', external: true, evidence_quote: 'via Twilio' }] }), 'ai', NOINV);
  assert.deepEqual(a.result.findings.filter((f) => f.kind === 'external_sharing').map((f) => [f.signal, f.provenance, f.evidence.excerpt]), [['Twilio', 'ai', 'via Twilio']]);
  const t = st('Share delivery addresses with the warehouse team for packing.');
  const b = analyse(t, raw({ categories: [{ value: 'contact', basis: 'explicit', evidence_quote: 'delivery addresses' }], recipients: [{ name: 'warehouse team', external: false, evidence_quote: 'the warehouse team' }] }), 'ai', NOINV);
  assert.equal(b.result.findings.some((f) => f.kind === 'external_sharing'), false);
  assert.equal(b.result.outcome, 'INVENTORY_UPDATE');
  // AI entries are merged exactly as before otherwise (duplicates the AI reports are not collapsed).
  const c = analyse(TWILIO_TEXT, raw({ recipients: [{ name: 'Twilio', external: true, evidence_quote: 'via Twilio' }, { name: 'twilio', external: true, evidence_quote: 'Twilio, our in-house' }] }), 'ai', NOINV);
  assert.equal(c.result.findings.filter((f) => f.kind === 'external_sharing').length, 2);
});

// =================================================================================================
// 2. Negation: "no personal data" cannot outrank high-risk criteria (R-NEG, r1.1.0)
// =================================================================================================
test('negation (AI): an AI-only "anonymous" statement cannot turn three high-risk criteria into CLEAR (was CLEAR)', () => {
  const t = st("Track every user's in-app activity and score engagement. All data is anonymous.");
  assert.equal(analyse(t, null, 'rules', NOINV).result.outcome, 'DPIA_LIKELY');
  const a = analyse(t, raw({ no_personal_data_statement: [{ evidence_quote: 'All data is anonymous' }], change_type: 'non_personal' }), 'ai', NOINV);
  assert.equal(a.result.outcome, 'DPIA_LIKELY');
  assert.equal(ruleIds(a.result)[0], 'R-WP248-2');
  assert.ok(a.result.findings.some((f) => f.kind === 'no_personal_data_statement')); // the statement is still shown
});

test('negation (rule-based): a lexicon negation next to tracking and scoring is not CLEAR either (was CLEAR)', () => {
  const t = st("Track every user's clicks and score engagement. No personal data is stored.");
  const r = analyse(t, null, 'rules', NOINV).result;
  assert.equal(r.outcome, 'DPIA_LIKELY');
  assert.equal(r.trace.find((x) => x.ruleId === 'R-NEG').result, 'not_matched');
  // One criterion and no data: a reviewer is asked, never cleared.
  assert.equal(evaluate({ categories: [], criteria: [{ value: 'c3_systematic_monitoring', evidence: { excerpt: 'x' } }], recipients: [], transfers: [], retention: [], purposes: [], negations: [{ evidence: { excerpt: 'x' } }], dataSubjects: [], openQuestions: [], changeType: 'unclear' }, { mode: 'rules' }).outcome, 'NEEDS_INFO');
});

test('negation: legitimate negation-only work items still clear, in both modes', () => {
  const t = st('Aggregate weekly sales report', 'Generate a weekly report of total sales per product category. Only aggregated, anonymised totals; no customer-level data.');
  const rules = analyse(t, null, 'rules', NOINV).result;
  assert.deepEqual([rules.outcome, ruleIds(rules)], ['CLEAR', ['R-NEG']]);
  const ai = analyse(t, raw({ no_personal_data_statement: [{ evidence_quote: 'no customer-level data' }], change_type: 'non_personal' }), 'ai', NOINV).result;
  assert.deepEqual([ai.outcome, ruleIds(ai)], ['CLEAR', ['R-NEG']]);
  const build = st('Upgrade build pipeline to Node 24', 'Bump the CI image to Node 24 LTS, update lockfiles and fix deprecation warnings in the webpack config. No functional changes.');
  assert.equal(analyse(build, null, 'rules', NOINV).result.outcome, 'CLEAR');
});

// =================================================================================================
// 3. changeType: intended behaviour is preserved (a fix to known processing needs no review)
// =================================================================================================
test('changeType: an AI "bug_fix" still clears a fix to known personal data with no risk signals (intended, unchanged)', () => {
  const t = st('Fix the typo in the billing address label');
  assert.equal(analyse(t, null, 'rules', NOINV).result.outcome, 'INVENTORY_UPDATE');
  const a = analyse(t, raw({ categories: [{ value: 'contact', basis: 'explicit', evidence_quote: 'billing address' }], change_type: 'bug_fix' }), 'ai', NOINV).result;
  assert.deepEqual([a.outcome, ruleIds(a)], ['CLEAR', ['R-NEUTRAL']]);
});

test('changeType: an AI "bug_fix" cannot clear a floor high-risk criterion', () => {
  const t = st('Fix the bug in session replay for checkout');
  assert.equal(analyse(t, null, 'rules', NOINV).result.outcome, 'REVIEW_REQUIRED');
  assert.equal(analyse(t, raw({ change_type: 'bug_fix' }), 'ai', NOINV).result.outcome, 'REVIEW_REQUIRED');
});

// =================================================================================================
// 4. Outcome floor (R-FLOOR-BOUND)
// =================================================================================================
test('outcome floor: AI questions cannot pull a floor REVIEW_REQUIRED down to NEEDS_INFO via rule order (R-OQ before R-ONE-CRIT)', () => {
  const t = st("Collect each customer's email address for personalised offers.");
  assert.equal(analyse(t, null, 'rules', NOINV).result.outcome, 'REVIEW_REQUIRED');
  const a = analyse(t, raw({ categories: [{ value: 'contact', basis: 'explicit', evidence_quote: 'email address' }], open_questions: [{ question: 'Why is the email address needed?', topic: 'purpose' }] }), 'ai', NOINV).result;
  assert.equal(a.outcome, 'REVIEW_REQUIRED');
  assert.deepEqual(ruleIds(a), ['R-ONE-CRIT', 'R-FLOOR-BOUND']);
  assert.deepEqual(a.reasons[1].params, { aiOutcome: 'NEEDS_INFO', aiRuleId: 'R-OQ' });
  assert.deepEqual(a.trace.at(-1), { ruleId: 'R-FLOOR-BOUND', result: 'fired' });
  // The trace explains the outcome shown: the deciding rule fired, and nothing else did.
  assert.deepEqual(a.trace.filter((x) => x.result === 'fired').map((x) => x.ruleId), ['R-ONE-CRIT', 'R-FLOOR-BOUND']);
  assert.ok(a.findings.some((f) => f.kind === 'question')); // the AI's evidence is kept
});

test('outcome floor: never applies below NEEDS_INFO, and never lowers a more severe AI-assisted outcome', () => {
  // Floor INVENTORY_UPDATE, AI CLEAR (see changeType test): AI decides, no bound.
  const fix = analyse(st('Fix the typo in the billing address label'), raw({ change_type: 'bug_fix' }), 'ai', NOINV).result;
  assert.equal(ruleIds(fix).includes('R-FLOOR-BOUND'), false);
  // AI finds more than the floor: the AI-assisted outcome stands.
  const t = st('Add session replay to checkout with Fernwick', adf('Record checkout sessions to understand where shoppers drop off.'));
  const more = analyse(t, raw({ categories: [{ value: 'health', basis: 'implied', evidence_quote: 'checkout sessions' }] }), 'ai', NOINV).result;
  assert.equal(severityOf(more.outcome) >= severityOf(analyse(t, null, 'rules', NOINV).result.outcome), true);
  assert.equal(ruleIds(more).includes('R-FLOOR-BOUND'), false);
});

test('property: on all 34 synthetic tickets, adversarial but quote-valid AI outputs never lower a review outcome or remove a floor signal', () => {
  const load = (f) => JSON.parse(readFileSync(new URL(`../../spikes/article25-ai-spike/dataset/${f}`, import.meta.url))).tickets;
  const tickets = [...load('tickets.json'), ...load('heldout.json')];
  assert.equal(tickets.length, 34);
  const KEYS = ['categories', 'criteria', 'recipients', 'transfers'];
  let bounded = 0;
  for (const t of tickets) {
    const s = st(t.summary, t.description);
    const floorSignals = verifySignals(validateExtraction(extractWithRules(s.text)).signals, s).signals;
    const floorAi = evaluate(floorSignals, { mode: 'ai', inventory: NOINV });
    const rulesSet = signalSetOf(analyse(s, null, 'rules', NOINV).result);
    const lead = s.text.slice(0, Math.min(40, s.segments[0].end)); // verbatim, inside the summary
    const internalised = floorSignals.recipients.map((r) => ({ name: r.name, external: false, evidence_quote: s.text.slice(r.evidence.start, r.evidence.end) }));
    const variants = {
      empty: raw({ change_type: 'bug_fix' }),
      negation: raw({ no_personal_data_statement: [{ evidence_quote: lead }], change_type: 'non_personal' }),
      internalise: raw({ recipients: internalised }),
      questions: raw({ open_questions: [{ question: 'Who receives the data?', topic: 'third_party' }, { question: 'Why is it needed?', topic: 'purpose' }] }),
    };
    variants.all = raw({ ...variants.negation, recipients: internalised, open_questions: variants.questions.open_questions, change_type: 'bug_fix' });
    for (const [name, r] of Object.entries(variants)) {
      const a = analyse(s, r, 'ai', NOINV);
      assert.equal(a.ok, true, `${t.id}/${name}`);
      if (severityOf(floorAi.outcome) >= severityOf('NEEDS_INFO')) assert.ok(severityOf(a.result.outcome) >= severityOf(floorAi.outcome), `${t.id}/${name}: ${a.result.outcome} < floor ${floorAi.outcome}`);
      const aiSet = signalSetOf(a.result);
      for (const k of KEYS) for (const v of rulesSet[k]) assert.ok(aiSet[k].includes(v), `${t.id}/${name}: lost floor ${k} "${v}"`);
      if (ruleIds(a.result).includes('R-FLOOR-BOUND')) bounded++;
    }
  }
  assert.ok(bounded > 0, 'the adversarial set must exercise the outcome floor');
});

test('the judge-guide and film work item keeps its documented result', () => {
  const t = st('Add session replay to checkout with Fernwick', adf('Record checkout sessions to understand where shoppers drop off. Group shoppers who abandon carts containing prescription items for a follow-up campaign.'));
  const r = analyse(t, null, 'rules', NOINV).result;
  assert.equal(r.outcome, 'DPIA_LIKELY');
  for (const signal of ['health', 'c3_systematic_monitoring', 'behavioural']) assert.ok(r.findings.some((f) => f.signal === signal), signal);
});

test('versioning: the rules version is part of every pipeline version, for both modes', () => {
  assert.equal(RULES_VERSION, 'r1.1.0');
  assert.equal(pipelineVersion('rules'), 't2.r1.1.0.f2.noai');
  assert.equal(pipelineVersion('ai', 'claude-haiku-5-5'), 't2.r1.1.0.f2.x2:claude-haiku-5-5');
});

// =================================================================================================
// 5. Truncation: the fingerprint covers the complete source
// =================================================================================================
const adfParas = (paras) => ({ type: 'doc', content: paras.map((t) => ({ type: 'paragraph', content: [{ type: 'text', text: t }] })) });
const LONG = (n = 420, first = 'Record checkout sessions and segment shoppers who abandon carts containing prescription items.') => [first, ...Array.from({ length: n - 1 }, (_, i) => `Layout note ${i + 1}.`)];

test('fingerprint: non-truncated text is byte-identical to the t1 fingerprint (values pinned from the 1.0.0 code)', () => {
  const a = st('Add session replay to checkout with Fernwick', adfParas(['Record checkout sessions to understand where shoppers drop off.', 'Group shoppers who abandon carts containing prescription items for a follow-up campaign.']));
  assert.equal(a.truncated, false);
  assert.equal(a.fingerprint, 'b08e1d37e5f545b4e34a83e8b3aa0cf1b3b465613379513257bb5b0655964aea');
  assert.equal(a.fingerprint, createHash('sha256').update(`t1|${a.text}`).digest('hex'));
  assert.equal(st('Rotate keys').fingerprint, 'eea956d3f786ae347343933707041937ed307be1a9c7dcd6890f8fb01398eba3');
  assert.equal(st('Plain', 'one\n\ntwo').fingerprint, 'cd9760268f7f6b13d777f90e0c871093512dcb3543a354e26fb63e192320c27b');
});

test('fingerprint (block limit): appending, editing or removing text beyond the limit changes it; the screened text does not', () => {
  const base = LONG();
  const b = st('Long spec', adfParas(base));
  assert.equal(b.truncated, true);
  assert.equal(b.text, st('Long spec', adfParas(base.slice(0, 400))).text); // only the first 400 blocks are screened
  assert.notEqual(b.fingerprint, fingerprint(b.text)); // domain-separated from the plain fingerprint
  assert.equal(st('Long spec', adfParas([...base])).fingerprint, b.fingerprint); // deterministic
  const edited = [...base];
  edited[410] = 'Send patient health records to Acme Analytics in the US.';
  const appended = [...base, 'Also export every shopper’s email address to a partner.'];
  const removed = base.filter((_, i) => i !== 415);
  for (const [name, paras] of Object.entries({ edited, appended, removed })) {
    const x = st('Long spec', adfParas(paras));
    assert.equal(x.text, b.text, `${name}: screened text unchanged`);
    assert.notEqual(x.fingerprint, b.fingerprint, `${name}: fingerprint must change`);
  }
  // Shrinking below the limit returns to the ordinary fingerprint of the (now complete) text.
  const short = st('Long spec', adfParas(base.slice(0, 400)));
  assert.deepEqual([short.truncated, short.fingerprint], [false, fingerprint(short.text)]);
});

test('fingerprint (character limit): a change inside an oversized block that is not screened changes it', () => {
  const big = 'x'.repeat(32_001);
  const a = st('Big', adfParas(['Short intro.', big]));
  const b = st('Big', adfParas(['Short intro.', `${big.slice(0, 20_000)}Send health records to Acme.${big.slice(20_000)}`]));
  assert.deepEqual([a.truncated, b.truncated, a.text === b.text], [true, true, true]);
  assert.notEqual(a.fingerprint, b.fingerprint);
  assert.equal(a.fingerprint, screeningText.truncatedFingerprint?.(a.text, ['Short intro.', big].join('\n\n')));
});

test('plain-string descriptions stop at the first cut, like ADF (the screened text is always a prefix)', () => {
  const r = adfToBlocks(`intro\n\n${'x'.repeat(32_001)}\n\nlater paragraph`);
  assert.deepEqual([r.blocks.map((b) => b.text), r.truncated], [['intro'], true]);
  assert.deepEqual(adfToBlocks('one\n\ntwo').blocks.map((b) => b.text), ['one', 'two']);
});

test('recheckVerdict: a truncated re-check never carries an approval over; otherwise unchanged', () => {
  const set = { outcome: 'REVIEW_REQUIRED', categories: ['health'], criteria: [], recipients: [], transfers: [] };
  assert.deepEqual([recheckVerdict({ approvedSignalSet: set, current: set }).invalidate, recheckVerdict({ approvedSignalSet: set, current: set }).unscreenedText], [false, false]);
  const t = recheckVerdict({ approvedSignalSet: set, current: set, recheckTruncated: true });
  assert.deepEqual([t.invalidate, t.unscreenedText, t.material], [true, true, false]);
});

// =================================================================================================
// 6. End to end: screening → review → gate
// =================================================================================================
const payload = (key) => ({ issue: { key }, configuration: null, transition: { from: { id: '1' }, to: { id: '3' }, modifiedFields: {} } });
const validate = (w, key) => w.gateFor(null).validateDetailed(payload(key));
async function enforce(w) {
  const cur = await w.desk(ADMIN).gateOverview(ADMIN);
  await w.desk(ADMIN).setGateMode({ mode: 'enforce', expectedSeq: cur.health.mode.seq, requestId: nextRid() }, ADMIN);
}
const latestOf = async (w) => (await w.fake.repos.decisions.list('10001')).at(-1);
const toolResponse = (args) => ({ choices: [{ message: { tool_calls: [{ function: { name: 'report_privacy_signals', arguments: JSON.stringify(args) } }] } }], usage: { prompt_tokens: 900, completion_tokens: 200 } });

test('end to end: an AI "internal" label on a newly added vendor no longer carries the approval over (was ALLOW_APPROVED_CARRIED)', async () => {
  const BASE = 'Text customers a reminder when their prescription is ready, using their phone number.';
  const EDIT = 'Reminders are sent through Twilio, which our internal messaging team operates.';
  const chat = async (req) => {
    const text = req.messages[1].content[0].text;
    return toolResponse(raw({
      categories: [{ value: 'health', basis: 'explicit', evidence_quote: 'prescription' }, { value: 'contact', basis: 'explicit', evidence_quote: 'phone number' }],
      recipients: text.includes('Twilio') ? [{ name: 'Twilio', external: false, evidence_quote: 'Twilio, which our internal messaging team operates' }] : [],
    }));
  };
  const w = await world({ chat, sod: 'off' });
  w.issues[10001].summary = 'Prescription-ready reminders';
  w.issues[10001].description = adf(BASE);
  await w.screen(10001);
  await enforce(w);
  await decision(w, REV1, 'SHOP-1', APPROVE);
  assert.equal((await validate(w, 'SHOP-1')).reason, 'ALLOW_APPROVED');

  w.issues[10001].description = adf(`${BASE} ${EDIT}`);
  await w.screen(10001);
  const latest = await latestOf(w);
  assert.equal(latest.decision, 'APPROVAL_INVALIDATED');
  assert.deepEqual(latest.detail.added.recipients, ['Twilio']);
  const r = await validate(w, 'SHOP-1');
  assert.deepEqual([r.outcome.result, r.reason], [false, 'APPROVAL_INVALIDATED']);
  // The human approval is untouched and the signed record still verifies.
  assert.equal((await w.fake.repos.decisions.list('10001')).find((d) => d.kind === 'human').decision, 'APPROVED');
  assert.equal((await w.desk(ADMIN).verifyLedger(ADMIN)).status, 'verified');
});

// ---- truncated descriptions: never approvable, never accepted by the gate ----------------------------
const ws = (w) => w.desk(REV1).workspace('SHOP-1', REV1);
const decideAs = async (w, input) => {
  const x = await ws(w);
  return w.desk(REV1).decide({ issueKey: 'SHOP-1', input, screeningId: x.review.binding.screeningId, fp: x.review.binding.fp, expectedSeq: x.review.latestSeq, requestId: nextRid() }, REV1);
};

test('truncated: a reviewer cannot approve (server-side), may reject or ask for information, and is told to shorten or split', async () => {
  const w = await world({ sod: 'off' });
  w.issues[10001].description = adfParas(LONG());
  await w.screen(10001);
  await enforce(w);
  const x = await ws(w);
  assert.deepEqual([x.screening.result.truncated, x.review.permissions.approveBlocked, x.review.permissions.canDecide], [true, 'CONTENT_TOO_LONG', true]);
  for (const input of [APPROVE, { decision: 'APPROVED_WITH_CONDITIONS', rationale: 'Fine with masking in place.', conditions: ['Mask inputs'] }]) {
    await assert.rejects(decideAs(w, input), (e) => e.code === 'CONTENT_TOO_LONG');
  }
  assert.equal((await w.fake.repos.decisions.list('10001')).length, 0);
  const asked = await decideAs(w, { decision: 'NEEDS_MORE_INFORMATION', rationale: 'Please split this specification.', questions: ['Can this be split into smaller work items?'] });
  assert.equal(asked.status, 'recorded');
  assert.equal((await validate(w, 'SHOP-1')).reason, 'CONTENT_TOO_LONG');
  assert.match((await validate(w, 'SHOP-1')).outcome.errorMessage, /Shorten it or split it/);
});

test('truncated: the gate never accepts an approval of truncated text, even one stored by an earlier build with a matching fingerprint', async () => {
  const w = await world({ sod: 'off' });
  w.issues[10001].description = adfParas(LONG());
  await w.screen(10001);
  await enforce(w);
  const v = await w.fake.repos.workItems.getView('10001');
  await directApproval(w, 10001, { sid: v.screening.screening_id, fp: v.row.screened_fp, pipelineVersion: v.screening.pipeline_version, result: v.screening.result });
  assert.equal((await validate(w, 'SHOP-1')).reason, 'CONTENT_TOO_LONG'); // the fingerprint matches, and it still does not pass
  assert.equal(String((await validate(w, 'SHOP-1')).reason).startsWith('ALLOW'), false);
  // Monitoring records what it would block, as for every other reason.
  const cur = await w.desk(ADMIN).gateOverview(ADMIN);
  await w.desk(ADMIN).setGateMode({ mode: 'monitor', expectedSeq: cur.health.mode.seq, requestId: nextRid() }, ADMIN);
  const m = await validate(w, 'SHOP-1');
  assert.deepEqual([m.outcome.result, m.reason], [true, 'CONTENT_TOO_LONG']);
});

for (const change of ['edit', 'append', 'remove']) {
  test(`truncated: ${change} beyond the limit moves the fingerprint; an earlier approval is invalidated and the gate stays closed`, async () => {
    const w = await world({ sod: 'off' });
    const base = LONG();
    w.issues[10001].description = adfParas(base);
    await w.screen(10001);
    await enforce(w);
    const v = await w.fake.repos.workItems.getView('10001');
    await directApproval(w, 10001, { sid: v.screening.screening_id, fp: v.row.screened_fp, pipelineVersion: v.screening.pipeline_version, result: v.screening.result });
    const next = [...base];
    if (change === 'edit') next[410] = 'Send patient health records to Acme Analytics in the US.';
    if (change === 'append') next.push('Send patient health records to Acme Analytics in the US.');
    if (change === 'remove') next.splice(415, 1);
    w.issues[10001].description = adfParas(next);
    await w.screen(10001);
    const latest = await latestOf(w);
    assert.deepEqual([latest.decision, latest.detail.unscreenedText, latest.detail.reason], ['APPROVAL_INVALIDATED', true, 'UNSCREENED_TEXT']);
    assert.equal((await ws(w)).review.decisions[0].detail.unscreenedText, true);
    assert.equal((await validate(w, 'SHOP-1')).reason, 'CONTENT_TOO_LONG');
    assert.equal((await w.desk(ADMIN).verifyLedger(ADMIN)).status, 'verified');
  });
}

// ---- content that cannot be read as text: never approvable, never accepted by the gate ----------------
const imgDoc = () => adfParas(['Record checkout sessions and segment shoppers who abandon carts containing prescription items.']);
const withNode = (node) => ({ type: 'doc', content: [...imgDoc().content, node] });
const UNREADABLE = {
  media: { type: 'mediaSingle', content: [{ type: 'media', attrs: { id: 'screenshot-1', type: 'file', collection: 'c' } }] },
  file: { type: 'mediaGroup', content: [{ type: 'media', attrs: { id: 'file-1', type: 'file', collection: 'c' } }] },
  macro: { type: 'extension', attrs: { extensionType: 'com.example', extensionKey: 'jira-issues', parameters: { jql: 'project = HR' } } },
  synced: { type: 'syncBlock', attrs: { resourceId: 'ari:sync/1' } },
  unknown: { type: 'futureWidget', attrs: { payload: 'customer emails' } },
  card: { type: 'blockCard', attrs: { data: { '@type': 'Document', summary: 'Export of customer emails' } } },
};

for (const [kind, node] of Object.entries(UNREADABLE)) {
  test(`unreadable content (${kind}): no approval on the server, the form says why, the gate blocks`, async () => {
    const w = await world({ sod: 'off' });
    w.issues[10001].description = withNode(node);
    await w.screen(10001);
    await enforce(w);
    const x = await ws(w);
    assert.equal(x.review.permissions.approveBlocked, 'CONTENT_UNREADABLE');
    assert.ok(x.screening.coverage.unsupported.length > 0);
    for (const input of [APPROVE, { decision: 'APPROVED_WITH_CONDITIONS', rationale: 'Fine with masking in place.', conditions: ['Mask inputs'] }]) {
      await assert.rejects(decideAs(w, input), (e) => e.code === 'CONTENT_UNREADABLE');
    }
    assert.equal((await decideAs(w, { decision: 'REJECTED', rationale: 'Cannot assess the embedded content.' })).status, 'recorded');
    assert.equal((await validate(w, 'SHOP-1')).reason, 'CONTENT_UNREADABLE');
  });
}

test('unreadable content: an approval stored by an earlier build (matching fingerprint) never passes, and a replaced image cannot ride on it', async () => {
  const w = await world({ sod: 'off' });
  w.issues[10001].description = withNode(UNREADABLE.media);
  await w.screen(10001);
  await enforce(w);
  const v = await w.fake.repos.workItems.getView('10001');
  await directApproval(w, 10001, { sid: v.screening.screening_id, fp: v.row.screened_fp, pipelineVersion: v.screening.pipeline_version, result: v.screening.result });
  assert.equal((await validate(w, 'SHOP-1')).reason, 'CONTENT_UNREADABLE');
  // The image is swapped for another one: the text and fingerprint do not move, and it still blocks.
  w.issues[10001].description = withNode({ type: 'mediaSingle', content: [{ type: 'media', attrs: { id: 'screenshot-2-replaced', type: 'file', collection: 'c' } }] });
  assert.equal((await validate(w, 'SHOP-1')).reason, 'CONTENT_UNREADABLE');
  // Monitoring records it as would-block, like every other reason.
  const cur = await w.desk(ADMIN).gateOverview(ADMIN);
  await w.desk(ADMIN).setGateMode({ mode: 'monitor', expectedSeq: cur.health.mode.seq, requestId: nextRid() }, ADMIN);
  assert.deepEqual([(await validate(w, 'SHOP-1')).outcome.result, (await validate(w, 'SHOP-1')).reason], [true, 'CONTENT_UNREADABLE']);
});

test('unreadable content: adding an image to an approved item invalidates the approval (never carried over)', async () => {
  const w = await world({ sod: 'off' });
  w.issues[10001].description = imgDoc();
  await w.screen(10001);
  await enforce(w);
  await decideAs(w, APPROVE);
  assert.equal((await validate(w, 'SHOP-1')).reason, 'ALLOW_APPROVED');
  w.issues[10001].description = withNode(UNREADABLE.media);
  assert.equal((await validate(w, 'SHOP-1')).reason, 'CONTENT_UNREADABLE'); // before any re-check
  await w.screen(10001);
  const latest = await latestOf(w);
  assert.deepEqual([latest.decision, latest.detail.unreadableContent, latest.detail.reason], ['APPROVAL_INVALIDATED', true, 'UNREADABLE_CONTENT']);
  assert.equal((await ws(w)).review.decisions[0].detail.unreadableContent, true);
  // Taking the image out (described in text instead) makes it approvable again.
  w.issues[10001].description = adfParas(['Record checkout sessions and segment shoppers who abandon carts containing prescription items.', 'Screenshot: the checkout page with the replay banner.']);
  await w.screen(10001);
  assert.equal((await ws(w)).review.permissions.approveBlocked, null);
  await decideAs(w, APPROVE);
  assert.equal((await validate(w, 'SHOP-1')).reason, 'ALLOW_APPROVED');
  assert.equal((await w.desk(ADMIN).verifyLedger(ADMIN)).status, 'verified');
});

test('unreadable content: removing the image without touching the text makes the item approvable again (the stored screening of that text is reused)', async () => {
  const w = await world({ sod: 'off' });
  w.issues[10001].description = withNode(UNREADABLE.media);
  await w.screen(10001);
  await enforce(w);
  await assert.rejects(decideAs(w, APPROVE), (e) => e.code === 'CONTENT_UNREADABLE');
  w.issues[10001].description = imgDoc(); // same text, same fingerprint, image gone
  await w.screen(10001);
  const x = await ws(w);
  assert.deepEqual([x.review.permissions.approveBlocked, x.screening.coverage.unsupported], [null, []]);
  await decideAs(w, APPROVE);
  assert.equal((await validate(w, 'SHOP-1')).reason, 'ALLOW_APPROVED');
  // Put back: blocked again at once, and the next check invalidates the approval.
  w.issues[10001].description = withNode(UNREADABLE.media);
  assert.equal((await validate(w, 'SHOP-1')).reason, 'CONTENT_UNREADABLE');
  await w.screen(10001);
  assert.equal((await latestOf(w)).detail.reason, 'UNREADABLE_CONTENT');
});
test('unreadable content: the gate policy fails closed on anything but a clean, empty list', async () => {
  const { evaluateGate } = await import('../src/core/gate.js');
  const base = { item: null, latest: null, latestHuman: null, latestRecord: null, humanRecord: null, currentFp: 'a'.repeat(64), inScope: true, signing: {} };
  for (const unsupported of [['media'], ['unknown'], null, 'media', {}]) assert.equal(evaluateGate({ ...base, unsupported }).reason, 'CONTENT_UNREADABLE', JSON.stringify(unsupported));
  assert.notEqual(evaluateGate({ ...base, unsupported: [] }).reason, 'CONTENT_UNREADABLE');
});

test('truncated: once shortened so all of it is checked and shown, it can be approved and the gate honours that', async () => {
  const w = await world({ sod: 'off' });
  w.issues[10001].description = adfParas(LONG());
  await w.screen(10001);
  await enforce(w);
  w.issues[10001].description = adfParas(LONG(400)); // exactly at the limit: nothing cut
  await w.screen(10001);
  const x = await ws(w);
  assert.deepEqual([x.screening.result.truncated, x.review.permissions.approveBlocked], [false, null]);
  await decideAs(w, APPROVE);
  assert.equal((await validate(w, 'SHOP-1')).reason, 'ALLOW_APPROVED');
});

test('compatibility: an approval survives a re-check under a new pipeline version when the text is unchanged', async () => {
  const w = await world({ sod: 'off' });
  await w.screen(10001);
  await enforce(w);
  await decision(w, REV1, 'SHOP-1', APPROVE);
  w.fake.scr.clear(); // no stored screening for this text under the current version (as after a version bump)
  await w.desk(REV1).requestRescreen({ issueKey: 'SHOP-1' });
  await w.screen(10001);
  assert.equal((await w.fake.repos.decisions.list('10001')).length, 1);
  assert.equal((await validate(w, 'SHOP-1')).reason, 'ALLOW_APPROVED');
  assert.equal((await w.desk(ADMIN).verifyLedger(ADMIN)).status, 'verified');
});
