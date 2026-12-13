// Stage A UI: explanations for re-checks after Article25 reads more of a work item, and History lines
// for approvals that could not be carried over (truncated text, older text extraction). Synthetic data.
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { PanelView } from './panel/PanelApp.jsx';
import { ReviewView } from './desk/routes/Review.jsx';
import { History } from './desk/review/History.jsx';
import { DecisionForm } from './desk/review/DecisionForm.jsx';
import { RouterProvider, createMemoryHistory } from './desk/router.jsx';
import { RuleTrace } from './shared/components/Screening.jsx';
import { whyLine } from './shared/findings.js';
import { RESULT, SETTINGS as SETTINGS_FIXTURE } from './fixtures.js';
import { SettingsView } from './desk/routes/Settings.jsx';
import { axeViolations } from './a11y.js';

const resource = (over) => ({ status: 'success', data: null, error: null, reload: vi.fn(), refresh: vi.fn(), ...over });
const withRouter = (ui) => render(<RouterProvider history={createMemoryHistory('/')}>{ui}</RouterProvider>);
const granted = (screening) => ({ access: 'granted', issue: { id: '1', key: 'SHOP-42', projectKey: 'SHOP' }, screening });
const DOC = { summary: 'Order history page', blocks: [{ kind: 'paragraph', text: 'Show order history.' }, { kind: 'listItem', text: 'Update the release notes' }], truncated: false };
const REVIEW = { status: 'PENDING_RECHECK', approvedForContent: false, latestSeq: 1, assignmentSeq: 0, assignee: null, decisions: [], assignments: [], binding: null, permissions: { isReviewer: true, canDecide: false, decideReason: 'STALE_EVIDENCE', canAssign: true } };

describe('Re-check explanations', () => {
  it('panel: says Article25 now reads more of the work item, not that the text changed', async () => {
    const { container } = render(<PanelView resource={resource({ data: granted({ state: 'RESCREEN_REQUIRED', reason: 'reading_changed', result: RESULT }) })} />);
    expect(screen.getByText(/now reads more of this work item than when it was last checked/)).toBeTruthy();
    expect(screen.queryByText(/The text changed since the last check/)).toBeNull();
    expect(await axeViolations(container)).toEqual([]);
  });
  it('panel: an ordinary text change keeps its own message', () => {
    render(<PanelView resource={resource({ data: granted({ state: 'RESCREEN_REQUIRED', reason: 'content_changed', result: RESULT }) })} />);
    expect(screen.getByText(/The text changed since the last check/)).toBeTruthy();
  });
  it('workspace: banner explains the reason, shows the newly read task item, and draws no highlights', () => {
    const data = { issue: { key: 'SHOP-42', summary: 'Order history page', projectName: 'Shop', issueType: 'Task', status: 'To Do' }, document: DOC, screening: { state: 'RESCREEN_REQUIRED', reason: 'reading_changed', result: RESULT, marksValid: false }, review: REVIEW };
    const { container } = withRouter(<ReviewView resource={resource({ data })} onBack={vi.fn()} onOpenIssue={vi.fn()} />);
    expect(screen.getAllByText(/now reads more of this work item/).length).toBeGreaterThan(0);
    expect(screen.getByText('Update the release notes')).toBeTruthy();
    expect(container.querySelectorAll('mark')).toHaveLength(0);
    expect(screen.getByText(/or Article25 now reads more of it/)).toBeTruthy();
  });
});

describe('History: approvals that could not be carried over', () => {
  const human = { seq: 1, kind: 'human', decision: 'APPROVED', rationale: 'Proportionate with masking.', conditions: [], questions: [], decidedBy: { name: 'Reviewer One', active: true }, decidedAt: Date.now() - 3600000, outcome: 'REVIEW_REQUIRED', contentRef: 'ab12cd34', detail: null };
  const system = (detail) => ({ seq: 2, kind: 'system', decision: 'APPROVAL_INVALIDATED', rationale: null, conditions: [], questions: [], decidedBy: null, decidedAt: Date.now() - 60000, outcome: 'REVIEW_REQUIRED', contentRef: '9f8e7d6c', detail: { carried: 'APPROVED', added: {}, escalated: false, from: 'REVIEW_REQUIRED', to: 'REVIEW_REQUIRED', reason: null, recheck: null, unscreenedText: false, olderExtraction: false, ...detail } });
  const review = (decisions) => ({ ...REVIEW, decisions, permissions: { isReviewer: true, canDecide: true, canAssign: true } });
  it('older text extraction: explains that the reviewer did not see the newly read content', async () => {
    const { container } = render(<History issueKey="SHOP-42" review={review([system({ reason: 'EXTRACTION_UPDATED', olderExtraction: true }), human])} client={{ verifyRecord: vi.fn() }} />);
    expect(screen.getByText(/now reads parts of a work item it did not read when this was approved/)).toBeTruthy();
    expect(screen.queryByText(/longer than Article25 checks/)).toBeNull();
    expect(screen.queryByText(/New since the approval/)).toBeNull();
    expect(await axeViolations(container)).toEqual([]);
  });
  it('truncated description: explains that part of the text was never checked', () => {
    render(<History issueKey="SHOP-42" review={review([system({ reason: 'UNSCREENED_TEXT', unscreenedText: true }), human])} client={{ verifyRecord: vi.fn() }} />);
    expect(screen.getByText(/longer than Article25 checks, so part of the current text was never checked/)).toBeTruthy();
    expect(screen.queryByText(/now reads parts of a work item/)).toBeNull();
  });
  it('same text, updated checks found more: says the text did not change', () => {
    render(<History issueKey="SHOP-42" review={review([system({ reason: 'UPDATED_CHECK', updatedCheck: true, escalated: true, from: 'CLEAR', to: 'DPIA_LIKELY' }), human])} client={{ verifyRecord: vi.fn() }} />);
    expect(screen.getByText(/The text did not change, but Article25's updated checks found something/)).toBeTruthy();
  });
  it('redacted recipients: explains why they count as new on every edit; vendor names do not trigger it', async () => {
    const { container } = render(<History issueKey="SHOP-42" review={review([system({ added: { recipients: ['[email]'], transfers: ['office [phone]'] }, redactedCompare: true }), human])} client={{ verifyRecord: vi.fn() }} />);
    expect(screen.getByText(/cannot tell whether such a recipient or destination is the one already approved/)).toBeTruthy();
    expect(await axeViolations(container)).toEqual([]);
  });
  it('a record written before redaction (no flag) does not claim the comparison was impossible', () => {
    render(<History issueKey="SHOP-42" review={review([system({ added: { recipients: ['[email]'] } }), human])} client={{ verifyRecord: vi.fn() }} />);
    expect(screen.queryByText(/cannot tell whether such a recipient/)).toBeNull();
  });
  it('same text, only redacted recipients counted as new: does not say the checks found something new', () => {
    render(<History issueKey="SHOP-42" review={review([system({ reason: 'UPDATED_CHECK', updatedCheck: true, added: { recipients: ['[email]'] }, redactedCompare: true }), human])} client={{ verifyRecord: vi.fn() }} />);
    expect(screen.getByText(/Article25 now hides email addresses and long numbers in recipients and destinations/)).toBeTruthy();
    expect(screen.queryByText(/updated checks found something/)).toBeNull();
    expect(screen.queryByText(/after each edit/)).toBeNull();
  });
  it('plain vendor names added: no redaction note', () => {
    render(<History issueKey="SHOP-42" review={review([system({ added: { recipients: ['Acme Insights'] } }), human])} client={{ verifyRecord: vi.fn() }} />);
    expect(screen.queryByText(/cannot tell whether such a recipient/)).toBeNull();
  });
  it('both reasons and added signals are all shown together', () => {
    render(<History issueKey="SHOP-42" review={review([system({ unscreenedText: true, olderExtraction: true, added: { categories: ['health'] } }), human])} client={{ verifyRecord: vi.fn() }} />);
    expect(screen.getByText(/longer than Article25 checks/)).toBeTruthy();
    expect(screen.getByText(/now reads parts of a work item/)).toBeTruthy();
    expect(screen.getByText(/New since the approval/)).toBeTruthy();
  });
});

describe('Truncated descriptions cannot be approved', () => {
  const FP = 'ab12cd34'.padEnd(64, '0');
  const blocked = { status: 'AWAITING_REVIEW', approvedForContent: false, latestSeq: 0, assignmentSeq: 0, assignee: null, decisions: [], assignments: [], binding: { screeningId: 'ee'.repeat(32), fp: FP }, permissions: { isReviewer: true, canDecide: true, decideReason: null, canAssign: true, approveBlocked: 'CONTENT_TOO_LONG' } };
  it('decision form: explains why, offers only "more information" and "reject", never an approval', async () => {
    const { container } = withRouter(<DecisionForm issueKey="SHOP-42" review={blocked} client={{}} />);
    expect(screen.getByRole('heading', { name: 'This work item cannot be approved yet' })).toBeTruthy();
    expect(screen.getByText(/shortened or split into smaller work items/)).toBeTruthy();
    const options = screen.getAllByRole('radio').map((r) => r.value);
    expect(options).toEqual(['NEEDS_MORE_INFORMATION', 'REJECTED']);
    expect(await axeViolations(container)).toEqual([]);
  });
  it('decision form: an ordinary work item still offers all four decisions', () => {
    withRouter(<DecisionForm issueKey="SHOP-42" review={{ ...blocked, permissions: { ...blocked.permissions, approveBlocked: null } }} client={{}} />);
    expect(screen.getAllByRole('radio').map((r) => r.value)).toEqual(['APPROVED', 'APPROVED_WITH_CONDITIONS', 'NEEDS_MORE_INFORMATION', 'REJECTED']);
    expect(screen.queryByText(/cannot be approved yet/)).toBeNull();
  });
  it('panel: a prominent warning for truncated text, and a note for content that cannot be read', async () => {
    const result = { ...RESULT, truncated: true, unsupported: ['media', 'macro'] };
    const { container } = render(<PanelView resource={resource({ data: { ...granted({ state: result.outcome, result }), review: { status: 'AWAITING_REVIEW', assignee: null, latest: null }, gate: { mode: 'enforce', allow: false, reason: 'CONTENT_TOO_LONG', message: '' } } })} />);
    expect(screen.getByRole('heading', { name: 'Too long to approve' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Cannot be approved: content Article25 cannot read' })).toBeTruthy();
    expect(screen.getByText(/contains images or files, macros, which Article25 cannot read, so this check is incomplete/)).toBeTruthy();
    expect(screen.getByText('Too long to approve: shorten or split it')).toBeTruthy(); // the gate line
    expect(await axeViolations(container)).toEqual([]);
  });
});

describe('Unreadable content cannot be approved', () => {
  const FP = 'ab12cd34'.padEnd(64, '0');
  const blocked = { status: 'AWAITING_REVIEW', approvedForContent: false, latestSeq: 0, assignmentSeq: 0, assignee: null, decisions: [], assignments: [], binding: { screeningId: 'ee'.repeat(32), fp: FP }, permissions: { isReviewer: true, canDecide: true, decideReason: null, canAssign: true, approveBlocked: 'CONTENT_UNREADABLE' } };
  it('decision form: says why (unreadable content) and offers only "more information" and "reject"', async () => {
    const { container } = withRouter(<DecisionForm issueKey="SHOP-42" review={blocked} client={{}} />);
    expect(screen.getByText(/contains images, files, macros or embedded content that Article25 cannot read/)).toBeTruthy();
    expect(screen.getAllByRole('radio').map((r) => r.value)).toEqual(['NEEDS_MORE_INFORMATION', 'REJECTED']);
    expect(await axeViolations(container)).toEqual([]);
  });
  it('decision form: an unknown block reason also offers no approval (fail closed)', () => {
    withRouter(<DecisionForm issueKey="SHOP-42" review={{ ...blocked, permissions: { ...blocked.permissions, approveBlocked: 'SOMETHING_NEW' } }} client={{}} />);
    expect(screen.getAllByRole('radio').map((r) => r.value)).toEqual(['NEEDS_MORE_INFORMATION', 'REJECTED']);
  });
  it('panel: the CURRENT text decides the warning, even when the stored result predates it', () => {
    const old = { ...RESULT, unsupported: undefined, truncated: false }; // a result from an older build
    render(<PanelView resource={resource({ data: { ...granted({ state: old.outcome, result: old, coverage: { truncated: false, unsupported: ['media'] } }), review: { status: 'APPROVED', assignee: null, latest: null }, gate: { mode: 'enforce', allow: false, reason: 'CONTENT_UNREADABLE', message: '' } } })} />);
    expect(screen.getByRole('heading', { name: 'Cannot be approved: content Article25 cannot read' })).toBeTruthy();
    expect(screen.getByText('Contains content Article25 cannot read: describe it in text')).toBeTruthy();
  });
  it('history: explains an invalidation caused by unreadable content', () => {
    const d = { seq: 2, kind: 'system', decision: 'APPROVAL_INVALIDATED', rationale: null, conditions: [], questions: [], decidedBy: null, decidedAt: Date.now(), outcome: 'REVIEW_REQUIRED', contentRef: '9f8e7d6c', detail: { carried: 'APPROVED', added: {}, escalated: false, from: 'REVIEW_REQUIRED', to: 'REVIEW_REQUIRED', reason: 'UNREADABLE_CONTENT', recheck: null, unscreenedText: false, unreadableContent: true, olderExtraction: false, updatedCheck: false } };
    render(<History issueKey="SHOP-42" review={{ ...blocked, decisions: [d], permissions: { isReviewer: true, canDecide: true, canAssign: true } }} client={{ verifyRecord: vi.fn() }} />);
    expect(screen.getByText(/the approval cannot cover it/)).toBeTruthy();
  });
});

describe('Settings: migration progress is reported, including stalls', () => {
  it('shows up-to-date, waiting, AI-to-follow and could-not-get-AI counts', async () => {
    const data = { ...SETTINGS_FIXTURE, textMigration: { textVersion: 't2', counts: { done: 12, confirmed: 2, recheck: 1, ai_pending: 3, ai_failed: 1 }, waitingForAi: 'ai_share_used' } };
    const { container } = withRouter(<SettingsView resource={resource({ data })} />);
    expect(screen.getByText('Checks after the last update')).toBeTruthy();
    expect(screen.getByText('12 up to date · 3 waiting to be checked again · 3 checked rule-based, AI-assisted check to follow · 1 checked rule-based because the AI kept returning invalid answers')).toBeTruthy();
    expect(screen.getByText(/background checks may use at most half of each day's AI budget/)).toBeTruthy(); // why it waits
    expect(await axeViolations(container)).toEqual([]);
  });
  it('says when the migration is paused by a restore', () => {
    withRouter(<SettingsView resource={resource({ data: { ...SETTINGS_FIXTURE, textMigration: { textVersion: 't2', counts: { recheck: 2 }, waitingForAi: null, paused: true } } })} />);
    expect(screen.getByText(/Paused while the decision record is being restored, or while Article25 cannot confirm that no restore is running. It resumes automatically/)).toBeTruthy();
  });
  it('names an AI outage as the reason when that is why checks wait', () => {
    withRouter(<SettingsView resource={resource({ data: { ...SETTINGS_FIXTURE, textMigration: { textVersion: 't2', counts: { confirmed: 2 }, waitingForAi: 'ai_unavailable' } } })} />);
    expect(screen.getByText(/the AI service was unavailable; they resume automatically/)).toBeTruthy();
  });
  it('is not shown when there was nothing to migrate', () => {
    withRouter(<SettingsView resource={resource({ data: { ...SETTINGS_FIXTURE, textMigration: { textVersion: 't2', counts: {} } } })} />);
    expect(screen.queryByText('Checks after the last update')).toBeNull();
  });
});

describe('Explanation when the outcome floor applies', () => {
  const bounded = { ...RESULT, outcome: 'REVIEW_REQUIRED', mode: 'ai', reasons: [{ ruleId: 'R-ONE-CRIT', outcome: 'REVIEW_REQUIRED', params: {} }, { ruleId: 'R-FLOOR-BOUND', outcome: 'REVIEW_REQUIRED', params: { aiOutcome: 'NEEDS_INFO', aiRuleId: 'R-OQ' } }], trace: [{ ruleId: 'R-ONE-CRIT', result: 'fired' }, { ruleId: 'R-FLOOR-BOUND', result: 'fired' }] };
  it('the headline gives the deciding rule and says the rule-based outcome stands; the trace agrees', () => {
    expect(whyLine(bounded)).toBe('One high-risk criterion applies to personal data. The AI-assisted signals pointed to a lower outcome, but AI can only add evidence: the outcome of the rule-based check stands.');
    render(<RuleTrace result={bounded} />);
    fireEvent.click(screen.getByRole('button'));
    expect(screen.getByText(/R-ONE-CRIT:✓ R-FLOOR-BOUND:✓/)).toBeTruthy();
  });
});
