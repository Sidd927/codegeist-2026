// Jira issue panel: the primary integration surface (UX_DESIGN_SPEC §3.1).
// Renders the backend's screening state for the context issue. It never decides a privacy outcome;
// loading, failed and unavailable states are always visually distinct from results.
import { useEffect, useState } from 'react';
import { api } from '../shared/api.js';
import { useResource, usePolling } from '../shared/useResource.js';
import { getContext, openDesk, reportFirstContent } from '../shared/platform.js';
import { Skeleton, ErrorState, StatusHeader } from '../shared/components/States.jsx';
import { ModeNote, RuleTrace, DeltaChips, FindingsList, OpenQuestions, CheckedAt, CoverageNotice, GateVerdict } from '../shared/components/Screening.jsx';
import { whyLine, relativeTime } from '../shared/findings.js';
import { StatusLozenge } from '../shared/components/States.jsx';
import { copy } from '../shared/copy/en.js';
import { Button } from '../shared/components/ui.jsx';

const S = copy.screening;

/**
 * The three facts a person needs first, as a definition list: the review status (with the latest
 * decision and reviewer), what a protected transition does right now, and the next step. The next
 * step is the server's own gate message (the sentence Jira shows when it refuses the transition), or
 * the separation-of-duties rule that applies to the viewer: nothing here is inferred by the panel.
 */
function PanelStatus({ review, gate }) {
  if (!review || ((review.status === 'NOT_SCREENED' || review.status === 'AWAITING_SCREENING') && !gate)) return null;
  const P = copy.panel;
  const latest = review.latest;
  const sod = review.you?.decideReason === 'SOD' && P.sod[review.you.youAre] ? P.sodNext(P.sod[review.you.youAre]) : null;
  // While monitoring nothing is blocked, so the refusal sentence is what WOULD happen when enforcing.
  const next = gate ? (gate.allow ? (gate.mode === 'monitor' ? P.nextAllowedMonitor : P.nextAllowed) : gate.mode === 'monitor' ? P.nextWhenEnforcing(gate.message) : gate.message) : null;
  return (
    <dl className="a25-facts" aria-label={P.statusLabel}>
      <div className="a25-facts__row">
        <dt>{P.reviewLabel}</dt>
        <dd>
          <StatusLozenge state={review.status} />
          {latest ? (
            <span className="a25-block a25-small a25-subtle">
              {latest.decision === 'APPROVAL_RECONFIRMED' ? P.carried(relativeTime(latest.decidedAt)) : latest.decision === 'APPROVAL_INVALIDATED' ? P.invalidated(relativeTime(latest.decidedAt)) : P.latest(copy.states[latest.decision], latest.decidedBy?.name, relativeTime(latest.decidedAt))}
            </span>
          ) : null}
          {review.assignee ? <span className="a25-block a25-small a25-subtle">{P.reviewer(review.assignee.name)}</span> : null}
        </dd>
      </div>
      {gate ? (
        <div className="a25-facts__row">
          <dt>{copy.gate.previewTitle}</dt>
          <dd>
            <GateVerdict gate={gate} />
            {!gate.allow ? <span className="a25-block a25-small a25-subtle">{copy.gate.reasons[gate.reason] ?? gate.reason}</span> : null}
          </dd>
        </div>
      ) : null}
      {sod || next ? (
        <div className="a25-facts__row">
          <dt>{P.nextLabel}</dt>
          <dd className="a25-facts__next">
            {sod ? <span className="a25-block a25-panel__sod">{sod}</span> : null}
            {next ? <span className="a25-block">{next}</span> : null}
          </dd>
        </div>
      ) : null}
    </dl>
  );
}
function RecheckButton({ onRecheck, label = S.recheck }) {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(null);
  return (
    <span className="a25-recheck">
      <Button
        appearance="subtle"
        isDisabled={busy}
        onClick={async () => {
          setBusy(true);
          try {
            const r = await onRecheck();
            setMsg(r?.status === 'rate_limited' ? S.recheckRateLimited : S.recheckQueued);
          } catch (e) {
            setMsg(e?.message ?? copy.common.errorTitle);
          } finally {
            setBusy(false);
          }
        }}
      >
        {label}
      </Button>
      {msg ? (
        <span role="status" className="a25-subtle a25-small">
          {msg}
        </span>
      ) : null}
    </span>
  );
}

export function PanelView({ resource, onOpenDesk, onRecheck }) {
  const { status, data, error, reload, refresh } = resource;
  const view = data?.screening;
  const pollingGaveUp = usePolling(status === 'success' && view?.state === 'SCREENING', refresh);

  useEffect(() => {
    if (status !== 'loading') reportFirstContent('panel');
  }, [status]);

  if (status === 'loading' && !data) return <Skeleton lines={3} />;
  if (status === 'error') return <ErrorState error={error} onRetry={reload} title={copy.panel.errorBody} />;
  if (data.access === 'denied') return <p className="a25-panel__denied a25-subtle">{copy.panel.denied}</p>;

  const { state, result } = view;
  const recheck = onRecheck ? async () => {
    const r = await onRecheck();
    if (r?.status === 'queued') refresh();
    return r;
  } : null;
  // A reviewer's next action is the review itself: the primary button. Everyone else can look.
  const reviewer = data.review?.you?.isReviewer === true;
  const openButton = onOpenDesk ? (
    <Button appearance={reviewer ? 'primary' : 'default'} onClick={() => onOpenDesk(data.issue.key)}>
      {reviewer ? copy.panel.openReview : copy.common.openInDesk}
    </Button>
  ) : null;

  if (state === 'OUT_OF_SCOPE') return <p className="a25-subtle a25-small">{S.outOfScope}</p>;

  if (state === 'NOT_SCREENED') {
    return (
      <section className="a25-panel" aria-label={copy.panel.title}>
        <StatusHeader state="NOT_SCREENED" why={S.notScreened}>
          <p className="a25-subtle a25-small">{S.notScreenedNext}</p>
        </StatusHeader>
        <div className="a25-panel__actions">{recheck ? <RecheckButton onRecheck={recheck} label={S.checkNow} /> : null}</div>
      </section>
    );
  }

  if (state === 'SCREENING') {
    return (
      <section className="a25-panel" aria-label={copy.panel.title} aria-busy="true">
        <StatusHeader state="SCREENING" why={S.checking}>
          {pollingGaveUp ? (
            <p className="a25-subtle a25-small">
              {S.slow}{' '}
              <button type="button" className="a25-linkbutton" onClick={refresh}>
                {S.refresh}
              </button>
            </p>
          ) : null}
        </StatusHeader>
      </section>
    );
  }

  if (state === 'SCREENING_FAILED') {
    return (
      <section className="a25-panel" aria-label={copy.panel.title}>
        <StatusHeader state="SCREENING_FAILED" why={S.failed}>
          <p className="a25-subtle a25-small">{S.failedNext}</p>
        </StatusHeader>
        <div className="a25-panel__actions">{recheck ? <RecheckButton onRecheck={recheck} /> : null}</div>
      </section>
    );
  }

  // A completed result (possibly out of date if the text has changed since).
  const stale = state === 'RESCREEN_REQUIRED';
  return (
    <section className="a25-panel" aria-label={copy.panel.title}>
      <StatusHeader state={stale ? 'RESCREEN_REQUIRED' : result.outcome} why={stale ? (view.reason === 'pipeline_changed' ? S.rescreenPipeline : view.reason === 'reading_changed' ? S.rescreenReading : S.rescreen) : whyLine(result)}>
        {stale ? <p className="a25-subtle a25-small">{S.previousResult}: {copy.states[result.outcome]}</p> : null}
        <ModeNote result={result} />
      </StatusHeader>
      <CoverageNotice result={result} coverage={view.coverage} />
      <PanelStatus review={data.review} gate={data.gate} />
      <DeltaChips findings={result.findings} />
      <FindingsList findings={result.findings} />
      <OpenQuestions findings={result.findings} />
      <div className="a25-panel__meta">
        <CheckedAt result={result} />
        <RuleTrace result={result} />
      </div>
      <div className="a25-panel__actions">
        {openButton}
        {recheck ? <RecheckButton onRecheck={recheck} /> : null}
      </div>
    </section>
  );
}

export default function PanelApp() {
  const resource = useResource(() => api.panelState(), []);
  const [context, setContext] = useState(null);

  useEffect(() => {
    getContext().then(setContext);
  }, []);

  const onOpenDesk = context ? (key) => openDesk(context, `/review/${encodeURIComponent(key)}`) : null;
  return <PanelView resource={resource} onOpenDesk={onOpenDesk} onRecheck={() => api.rescreen()} />;
}
