// Stage D UI: operational notices in Settings (codes and counts only) and the post-restore re-check
// message. Synthetic data, mocked API client.
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { RouterProvider, createMemoryHistory } from './desk/router.jsx';
import { SettingsView } from './desk/routes/Settings.jsx';
import { RecordSettingsView } from './desk/settings/RecordSettings.jsx';
import { SETTINGS } from './fixtures.js';
import { copy } from './shared/copy/en.js';
import { axeViolations } from './a11y.js';
const resource = (over) => ({ status: 'success', data: null, error: null, reload: vi.fn(), refresh: vi.fn(async () => undefined), ...over });
const withRouter = (ui) => render(<RouterProvider history={createMemoryHistory('/')}>{ui}</RouterProvider>);
const ops = (notices) => ({ ...SETTINGS, operations: { notices, limit: 100 } });

describe('Settings: what needs attention', () => {
  it('lists each notice with who must act; accessible', async () => {
    const { container } = withRouter(<SettingsView resource={resource({ data: ops([
      { code: 'ai_model_invalid', kind: 'action' },
      { code: 'ai_budget_used_up', kind: 'recovering' },
      { code: 'screening_failed', kind: 'action', count: 2 },
      { code: 'record_signing_pending', kind: 'recovering', count: 100 },
    ]) })} />);
    expect(screen.getByText('Needs attention')).toBeTruthy();
    expect(screen.getByText(/not offered by Forge LLM. No AI calls are made and nothing is charged/)).toBeTruthy();
    expect(screen.getByText(/Today's AI check budget is used up. Checks are rule-based until midnight UTC/)).toBeTruthy();
    expect(screen.getByText(/2 work items could not be checked after repeated attempts/)).toBeTruthy();
    expect(screen.getByText(/100 or more decisions wait to be signed/)).toBeTruthy();
    // Grouped by who acts, administrator first.
    const groups = [...container.querySelectorAll('.a25-notices__kind')].map((n) => n.textContent);
    expect(groups).toEqual(['Needs an administrator', 'Recovers automatically']);
    expect(container.querySelector('.a25-settings__attention').compareDocumentPosition(container.querySelector('.a25-settings__list')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy(); // first on the page
    expect(await axeViolations(container)).toEqual([]);
  });
  it('every code the server can send has wording, and none promises success', () => {
    const codes = ['ai_model_invalid', 'ai_model_unverified', 'ai_model_deprecated', 'ai_spend_cap_reached', 'ai_budget_used_up', 'ai_background_paused', 'ai_state_unknown', 'restore_verifying', 'restore_incomplete', 'restore_state_unknown', 'rescreen_pending', 'rescreen_gave_up', 'screening_failed', 'screening_delayed', 'queue_state_unknown', 'record_signing_pending', 'record_signing_paused', 'record_state_unknown', 'record_signing_missing'];
    for (const c of codes) {
      const text = copy.settings.operations[c](1, 100);
      expect(text.length).toBeGreaterThan(20);
      expect(text).not.toMatch(/all clear|everything is fine|guarantee/i);
    }
  });
  it('says "no operational problems" only for an empty list read by the server, never for missing data; an unknown code is still shown', () => {
    const { unmount } = withRouter(<SettingsView resource={resource({ data: ops([]) })} />);
    expect(screen.getByText('No operational problems found')).toBeTruthy();
    expect(screen.getByText(/This says nothing about protection: which transitions carry the gate is shown under Workflow gate/)).toBeTruthy(); // not a claim about protection
    unmount();
    const r2 = withRouter(<SettingsView resource={resource({ data: { ...SETTINGS, operations: undefined } })} />);
    expect(screen.queryByText('No operational problems found')).toBeNull();
    r2.unmount();
    withRouter(<SettingsView resource={resource({ data: ops([{ code: 'something_new', kind: 'action' }]) })} />);
    expect(screen.getByText('Needs attention')).toBeTruthy();
    expect(screen.getByText(/a condition this page cannot describe \(something_new\)/)).toBeTruthy();
    expect(screen.queryByText('No operational problems found')).toBeNull();
  });
  it('a fresh install that is still setting up says so instead of an error', () => {
    withRouter(<SettingsView resource={resource({ status: 'error', error: { code: 'SETTING_UP', message: 'Article25 is finishing its setup on this site. This takes about a minute; try again shortly.' } })} />);
    expect(screen.getByText(/finishing its setup/)).toBeTruthy();
  });
});

describe('Decision record: re-checks after a restore', () => {
  const STATUS = (over = {}) => ({
    signing: 'v3', siteId: 'site-test', currentKey: { kid: 'k2ef06b1c223f8666', fingerprint: '2ef0 6b1c' }, legacyKey: false, keys: [], head: 0, counts: { decisions: 0, records: 0, assignments: 0 },
    lastExport: null, lastVerify: null, lastRestore: null, restoreIncomplete: false, rescreenPending: false, retiredKeys: [], backedUpSeq: 0, notInLastExport: 0, events: [], externalRegister: { status: 'archive_only' }, ...over,
  });
  it('says when the re-checks could not be queued yet, and that this is retried', () => {
    render(<RecordSettingsView resource={resource({ data: STATUS({ rescreenPending: true, counts: { decisions: 3, records: 3, assignments: 0 } }) })} client={{}} />);
    expect(screen.getByText(/could not be queued for their re-check yet. Article25 retries automatically/)).toBeTruthy();
  });
  it('the restore result names a re-check that could not be queued', async () => {
    const report = { status: 'complete', restorable: true, errors: [], warnings: [], head: { seq: 3 }, createdAt: '2026-11-23T10:00:00.000Z', keys: [{ kid: 'k2ef06b1c223f8666', trusted: true }], pending: 0 };
    const client = {
      uploadArchiveChunk: vi.fn().mockResolvedValue({ received: true }),
      beginRestore: vi.fn().mockResolvedValue({ report, token: 't'.repeat(48), resume: false }),
      confirmRestore: vi.fn().mockResolvedValue({ outcome: 'restored_verified', counts: {}, rescreenQueued: 0, rescreenPending: true }),
    };
    render(<RecordSettingsView resource={resource({ data: STATUS() })} client={client} />);
    fireEvent.change(screen.getByLabelText('Archive file'), { target: { files: [new File(['{}'], 'a.json')] } });
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Upload and verify' })));
    expect(await screen.findByText('Valid and complete')).toBeTruthy();
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Restore these decisions' })));
    expect(screen.getByText(/Restored and verified. The restored work items could not be queued/)).toBeTruthy();
  });
});

describe('Notices never say monitoring blocks', () => {
  it('administrator notices about refused transitions are phrased for an enforcing gate', () => {
    for (const c of ['record_signing_missing', 'screening_failed']) expect(copy.settings.operations[c](1, 100)).toMatch(/an enforcing gate refuses/i);
    expect(copy.gate.overall.not_ready.body).toMatch(/While the gate enforces/);
  });
});

describe('Workflow coverage count reads correctly for one workflow', () => {
  it('uses the singular for one workflow and the plural otherwise', () => {
    expect(copy.gate.scanned(1)).toBe('1 workflow checked');
    expect(copy.gate.scanned(0)).toBe('0 workflows checked');
    expect(copy.gate.scanned(3)).toBe('3 workflows checked');
  });
});
