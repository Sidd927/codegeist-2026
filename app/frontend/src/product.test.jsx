// Stage E product behaviour: the panel's status summary and next step, the reviewer's primary action,
// failure guidance, and decision feedback that never shows an unsigned decision as complete.
// Synthetic data, mocked API client.
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, act, within } from '@testing-library/react';
import { PanelView } from './panel/PanelApp.jsx';
import { DecisionForm } from './desk/review/DecisionForm.jsx';
import { ReviewView } from './desk/routes/Review.jsx';
import { RouterProvider, createMemoryHistory } from './desk/router.jsx';
import * as F from './fixtures.js';
import { axeViolations } from './a11y.js';
const resource = (data, over = {}) => ({ status: 'success', data, error: null, reload: vi.fn(), refresh: vi.fn(), ...over });
const panel = (over) => ({ ...F.PANEL, ...over });

describe('Issue panel: what was found, what it means for the transition, what to do next', () => {
  it('monitoring: the gate is "would be blocked", says nothing is blocked yet, and the next step is phrased for when it enforces', async () => {
    const { container } = render(<PanelView resource={resource(panel({ review: { status: 'AWAITING_REVIEW', assignee: null, latest: null, you: { isReviewer: true } }, gate: { mode: 'monitor', allow: false, reason: 'REVIEW_REQUIRED', message: 'This work item needs a privacy review. A reviewer must approve it in Article25 before it can move on.' } }))} onOpenDesk={vi.fn()} onRecheck={vi.fn()} />);
    const status = container.querySelector('.a25-facts');
    expect(within(status).getByText('Would be blocked')).toBeTruthy();
    expect(within(status).getByText('Monitoring: nothing is blocked yet.')).toBeTruthy();
    expect(within(status).getByText(/^When the gate enforces: This work item needs a privacy review/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Review in Article25' }).className).toMatch(/a25-btn--primary/);
    expect(await axeViolations(container)).toEqual([]);
  });
  it('enforcing and blocked: the next step is the exact sentence Jira shows when it refuses the transition', () => {
    const message = 'The text changed in a way that needs a new privacy review, so the earlier approval no longer applies. Ask a reviewer to review it again.';
    const { container } = render(<PanelView resource={resource(panel({ gate: { mode: 'enforce', allow: false, reason: 'APPROVAL_INVALIDATED', message } }))} />);
    const status = container.querySelector('.a25-facts');
    expect(within(status).getByText('Blocked now')).toBeTruthy();
    expect(within(status).getByText(message)).toBeTruthy();
  });
  it('approved: allowed, nothing to do, and an edit re-opens the review (never "done for ever")', () => {
    const { container } = render(<PanelView resource={resource(panel({ review: { status: 'APPROVED', assignee: null, latest: { kind: 'human', decision: 'APPROVED', decidedBy: { name: 'Reviewer One' }, decidedAt: Date.now() }, you: { isReviewer: false } }, gate: { mode: 'enforce', allow: true, reason: 'ALLOW_APPROVED', message: 'x' } }))} onOpenDesk={vi.fn()} />);
    const status = container.querySelector('.a25-facts');
    expect(within(status).getByText('Allowed now')).toBeTruthy();
    expect(within(status).getByText(/re-opens the review automatically/)).toBeTruthy();
    expect(within(status).getByText(/Approved by Reviewer One/)).toBeTruthy();
    // Not a reviewer: the desk is offered, not as the primary action.
    expect(screen.getByRole('button', { name: 'Open in review desk' }).className).not.toMatch(/a25-btn--primary/);
  });
  it('separation of duties: the viewer is told another reviewer must decide', () => {
    render(<PanelView resource={resource(F.PANEL)} />);
    expect(screen.getByText(/You reported this work item, so another reviewer must decide/)).toBeTruthy();
  });
  it('a failed check says it is not clean, what an enforcing gate does, and what to do', () => {
    render(<PanelView resource={resource(panel({ screening: { state: 'SCREENING_FAILED', result: null } }))} onRecheck={vi.fn()} />);
    expect(screen.getByText(/It is not treated as clean/)).toBeTruthy();
    expect(screen.getByText(/When the gate enforces, protected transitions are refused until the work item has been checked and a reviewer has approved it. Choose Re-check/)).toBeTruthy();
    expect(screen.queryByText(/stay blocked/)).toBeNull(); // the gate may be monitoring: nothing is blocked then
  });
  it('a work item not checked yet says checks are automatic and what an enforcing gate does', () => {
    render(<PanelView resource={resource(panel({ screening: { state: 'NOT_SCREENED', result: null } }))} onRecheck={vi.fn()} />);
    expect(screen.getByText(/When the gate enforces, protected transitions are refused until it has been checked and a reviewer has approved it/)).toBeTruthy();
  });
  it('a rule-based fallback is labelled as such, with the reason AI was not used', () => {
    const result = { ...F.RESULT, mode: 'rules', aiStatus: 'unavailable' };
    render(<PanelView resource={resource(panel({ screening: { state: result.outcome, result } }))} />);
    expect(screen.getByText('Rule-based check (limited recall)')).toBeTruthy();
    expect(screen.getByText(/The AI service was unavailable/)).toBeTruthy();
    expect(screen.queryByText(/AI-assisted ·/)).toBeNull();
  });
  it('an automatic "no concern" result is not shown as an approval', () => {
    const result = { ...F.RESULT, outcome: 'CLEAR', findings: [] };
    render(<PanelView resource={resource(panel({ screening: { state: 'CLEAR', result }, review: { status: 'NOT_REQUIRED', assignee: null, latest: null }, gate: { mode: 'enforce', allow: false, reason: 'NO_REVIEW_DECISION', message: "The check did not ask for a privacy review, but this transition requires a reviewer's approval. Ask a reviewer to approve it in Article25." } }))} />);
    expect(screen.getByText('No concern found')).toBeTruthy();
    expect(screen.queryByText(/^Approved/)).toBeNull();
    expect(screen.getByText('Blocked now')).toBeTruthy();
  });
});

describe('Decision feedback', () => {
  const review = { status: 'AWAITING_REVIEW', approvedForContent: false, latestSeq: 0, assignmentSeq: 0, assignee: null, decisions: [], assignments: [], binding: { screeningId: 'ee'.repeat(32), fp: 'ab12cd34'.padEnd(64, '0') }, permissions: { isReviewer: true, canDecide: true, decideReason: null, canAssign: true } };
  const approve = async (client) => {
    render(<DecisionForm issueKey="SHOP-42" review={review} client={client} onRecorded={vi.fn()} />);
    fireEvent.click(screen.getAllByRole('radio').find((r) => r.value === 'APPROVED'));
    fireEvent.change(screen.getByLabelText('Rationale'), { target: { value: 'Proportionate: masking is in place.' } });
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Record decision' })));
  };
  it('signed: a success message that says what now follows from it', async () => {
    await approve({ decide: vi.fn().mockResolvedValue({ status: 'recorded', anchored: true }) });
    expect(screen.getByRole('heading', { name: 'Decision recorded and signed' })).toBeTruthy();
  });
  it('recorded but not yet signed: a warning that an enforcing gate keeps refusing, never a success', async () => {
    await approve({ decide: vi.fn().mockResolvedValue({ status: 'recorded', anchored: false }) });
    expect(screen.getByRole('heading', { name: 'Decision recorded; signature pending' })).toBeTruthy();
    expect(screen.getByText(/Until it is signed, an enforcing gate refuses protected transitions/)).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Decision recorded and signed' })).toBeNull();
  });
  it('a failed decision is an alert with a way to reload, never a success', async () => {
    const { ClientError } = await import('./shared/api.js');
    await approve({ decide: vi.fn().mockRejectedValue(new ClientError({ code: 'CONFLICT', message: 'Someone else updated this review a moment ago. Reload to see the latest state.', retryable: false })) });
    expect(screen.getByRole('alert').textContent).toMatch(/Someone else updated this review/);
    expect(screen.getByRole('button', { name: 'Reload the latest state' })).toBeTruthy();
    expect(screen.queryByText(/Decision recorded/)).toBeNull();
  });
});

describe('Review workspace header', () => {
  it('labels the automatic check and the human review separately', () => {
    render(<RouterProvider history={createMemoryHistory('/')}><ReviewView resource={resource(F.WORKSPACE())} onBack={vi.fn()} onOpenIssue={vi.fn()} onRecheck={vi.fn()} /></RouterProvider>);
    const head = document.querySelector('.a25-review__statuses');
    expect(within(head).getByText('Check')).toBeTruthy();
    expect(within(head).getByText('DPIA likely')).toBeTruthy();
    expect(within(head).getByText('Review')).toBeTruthy();
    expect(within(head).getByText('Awaiting review')).toBeTruthy();
  });
});

// Rehearsal finding (14 Dec 2026): after an approval was invalidated, an already-approved recipient
// still carried a "New" badge (it meant "not on an approved-vendor list", and none was configured),
// and the key-signal chips were labelled "What's new". Both read as "new since the approval".
describe('key signals and the new-to-project badge', () => {
  const base = { certainty: 'stated', provenance: 'ai', excerpt: 'Send shopper email addresses to Tidepost' };
  it('shows no badge for a recipient when there is no approved-vendor list to be new against', async () => {
    const { FindingsList } = await import('./shared/components/Screening.jsx');
    render(<FindingsList findings={[{ ...base, id: 'f1', index: 1, kind: 'external_sharing', signal: 'Tidepost', severity: 'medium', isNew: true, detail: 'no_approved_list' }]} />);
    expect(screen.queryByText('New to this project')).toBeNull();
    expect(screen.getByText(/no approved-vendor list yet/)).toBeTruthy();
  });
  it('shows the badge when the recipient is not on a configured approved list', async () => {
    const { FindingsList } = await import('./shared/components/Screening.jsx');
    render(<FindingsList findings={[{ ...base, id: 'f2', index: 1, kind: 'external_sharing', signal: 'Tidepost', severity: 'medium', isNew: true, detail: 'not_approved' }]} />);
    expect(screen.getByText('New to this project')).toBeTruthy();
  });
  it('labels the chips as key signals, not as what is new', async () => {
    const { DeltaChips } = await import('./shared/components/Screening.jsx');
    render(<DeltaChips findings={[{ ...base, id: 'f3', index: 1, kind: 'sensitive_data', signal: 'health', severity: 'high', isNew: false }]} />);
    expect(screen.getByRole('list', { name: 'Key signals' })).toBeTruthy();
    expect(screen.queryByText("What's new")).toBeNull();
  });
});
