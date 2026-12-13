# Operational reliability: what is guaranteed, what is tested, and what to check on a development site

This covers Stage D: events that arrive before the database schema exists, queue and reconciler failures, AI model and spending safety, and recovery after a restore. Everything below was tested locally with in-memory repositories, a stand-in for Forge queues and, where noted, real SQL on TiDB v8.5.1. **None of it has been run on a live Forge installation yet.** The last section is the procedure for doing that on a development site.

## Forge platform facts this relies on

Checked against the official documentation in December 2026:

| Fact | Value | Source |
|---|---|---|
| Async-event delivery | At least once. An event that returns an `InvocationError`, throws or times out is retried with back-off (intervals up to about 15 minutes) within a 24-hour retention window; app-level failures past the window are dropped | [Async events API](https://developer.atlassian.com/platform/forge/runtime-reference/async-events-api/) |
| Push limits | At most 50 events and 200 KB per push; `delayInSeconds` and `retryAfter` at most 900 s. A push over the per-minute event rate fails with `RateLimitError` (the community-reported figure is 500 events per minute per installation, not confirmed on a current Atlassian page) | same, and [async events error handling](https://developer.atlassian.com/platform/forge/runtime-reference/async-events-api-error-handling/) |
| Event chains | An event that pushes events that push events… fails with `InvocationLimitReachedError` after 1,000 links | [async events error handling](https://developer.atlassian.com/platform/forge/runtime-reference/async-events-api-error-handling/) |
| Retry context | `retryContext.retentionWindow` is optional | [Async events API](https://developer.atlassian.com/platform/forge/runtime-reference/async-events-api/) |
| Concurrency keys | Scoped to the installation, not the queue; a fixed limit per key is recommended | same |
| Function timeouts | Consumers and scheduled triggers: 55 s by default, up to 900 s with `timeoutSeconds`; other invocations 25 s | [Invocation limits](https://developer.atlassian.com/platform/forge/limits-invocation/) |
| Scheduled triggers | Not retried when they fail; run again at the next interval; may very rarely run twice; no user in the context | [Scheduled trigger](https://developer.atlassian.com/platform/forge/manifest-reference/modules/scheduled-trigger/) |
| Function runtime | Node.js 22, 24 and 26 are supported (`app.runtime.name`; this app uses `nodejs24.x`) | [Native Node.js runtime](https://developer.atlassian.com/platform/forge/function-reference/nodejs-runtime/) |
| Forge CLI host | Node.js 22.x (22.23.4 or later) or 24.x (24.22.1 or later) | [Getting started](https://developer.atlassian.com/platform/forge/getting-started/) |
| Forge LLM model list | `list()` returns each model's `status` (`active` or `deprecated`) and its credit pricing; it makes no model call | [Forge LLMs API reference](https://developer.atlassian.com/platform/forge/runtime-reference/forge-llms-api-reference/), [pricing](https://developer.atlassian.com/platform/forge/runtime-reference/forge-llms-api-pricing/) |

## Guarantees

### Events before the schema exists (fresh install, pending upgrade)
- A Jira event whose recording fails for any reason (no tables yet, a database error, the queue refusing the job) is handed to the screening queue as a deferred event. If the tables are missing, a schema migration is requested at the same time.
- The deferred event is retried with back-off (30 s doubling to 900 s) until it can be recorded. When its 24-hour retention window is nearly used up, a fresh copy is pushed, up to 6 times (about a week in all). The time left is taken from Forge's `retentionWindow` when present, otherwise from when the copy was pushed.
- Migration requests stay bounded during a long outage: a waiting event asks again only on every 8th retry, and a failed migration job retries itself at most 3 times. The reconciler asks for a new one every five minutes while the database fails.
- Recording a deferred event only bumps the work item's request sequence. The screening always reads the **current** text from Jira, so an old deferred event can never bring back an older result. Duplicates reuse the identical screening.
- Deleted-issue events are deferred the same way.
- If even the deferral cannot be pushed, the log shows `trigger.lost`. If the work item row was already recorded, the reconciler re-queues it within about five minutes. Otherwise the next edit of that work item screens it.

### Reconciler (every five minutes)
- Each step runs on its own: stuck screenings, key bookkeeping, signing unsigned decisions, re-checks after a restore, gate-event retention, transfer cleanup, then the text-extraction migration.
- A failing step is logged as `reconcile.step_failed` with the step name in `reason`; the others still run. A database failure in any step requests the idempotent schema migration.
- The Jira-heavy migration step runs last, so if the scheduled invocation runs out of time (55 s), every cheaper step has already run.
- While a restore is being verified or applied, or while that cannot be determined, key bookkeeping, signing, post-restore re-check queueing and the migration pause. Stuck-screening recovery and purges continue.

### AI model and spending
- The configured model (`A25_AI_MODEL`) is checked against the Forge LLM model list, which is free to read. A model that is not listed is never called and nothing is reserved for it. Checks are then rule-based with the status `model_invalid`, and Settings asks an administrator to fix the variable.
- If the model list cannot be read, AI calls continue (a list outage does not switch off a working model), priced at the most expensive tier, and Settings says the model could not be confirmed. The list is read again after 5 minutes (after an hour once it was read).
- A request that was **refused** costs nothing and gives its place in the daily budget back. That covers the SDK rejecting it before sending, and the service answering HTTP 4xx (bad request, unknown model, rate limit). Assumption to confirm on the development site: Forge does not bill a 4xx.
- Any other failure (a timeout, HTTP 5xx, a network error) may have been processed and billed. It keeps both its worst-case money reservation and its daily place, so the spending cap can never be exceeded and the daily budget bounds what an outage can cost.
- The reservation and its settlement use one price snapshot, even if the model list is re-read during the call.
- A failed call is always recorded as rule-based with the status `unavailable`, never as an AI-assisted check.
- Background (migration) checks keep their Stage A limits: half of the daily budget, half of the spending cap from their own account, and never the last quarter of the cap.
- **Daily budget values:** the code default is 200 checks a day when `A25_AI_DAILY_BUDGET` is unset. The planned production value is 300 and must be set explicitly (runbook §1.3). No production variable was changed in Stage D.

### Restore and recovery
- After a restore, the re-checks of every restored work item are pushed in batches (100 work items per event, 25 events per push). Only one batch runs at a time per installation (concurrency key `a25-rescreen`). The maintenance consumer reads each work item and queues its screening, within a 240-second budget per batch. Deleted work items are skipped (`rescreen.gone`); their gate stays closed.
- Every path is bounded:
  - a batch that runs out of time continues in a new event;
  - a batch that hits Forge's event rate continues a minute later;
  - failed items are retried up to 5 times;
  - a batch that cannot even re-queue is re-delivered by Forge at most 5 times.
- After that the batch is logged as `rescreen.gave_up`, and the work items it gave up on (only those) are recorded as owed (`rescreen` / `not_queued`).
- If the re-checks cannot be queued at all, the restore still completes, and every restored work item is recorded as owed. Decision record says so.
- At least 10 minutes after an owed record, the reconciler queues the owed work items again, once no restore is running. It does this in at most 3 rounds. After that it records `gave_up` and stops, and Settings asks an administrator to re-check those work items (`rescreen_gave_up`). If even the owed record cannot be written, the error log shows `ledger.restore.rescreen_unrecorded`, and those work items stay blocked until each is edited or re-checked.
- Unchanged from Stages A and C: single-use, actor-bound restore sessions; signed-archive verification; the gate stays closed while a restore is verified, running or incomplete; historical decision IDs and Ed25519 records are never rewritten; there is no override that reopens a failed restore.

### What Settings shows
Settings opens with a *Needs attention* box, grouped into *Needs an administrator* and *Recovers automatically*. When the server read every fact and found nothing, the box says *No operational problems found* instead. That message is about operations, not protection: which transitions are protected is shown under *Workflow gate*. The two groups are:
- **Administrator must act:** record signing not configured; model not offered; model deprecated; spending limit reached; a restore did not finish; restored work items that could not be re-checked after 3 rounds; work items whose check failed repeatedly.
- **Recovers by itself:** re-checks after a restore waiting to be queued again; model list unreadable; AI budget or spending state unreadable; daily budget used up; background AI paused after an outage; an archive is being verified; restore state unreadable; checks waiting more than 15 minutes; decisions waiting to be signed (or paused during a restore).
- A fact that cannot be read is shown as unknown, never as "all clear".

Known gap: an AI outage that affects real edits (every call failing, checks falling back to rules) produces no notice, because those failures are not counted; each check is still labelled *Rule-based check* with the reason, and the logs show `ai.call_failed`. Only the background breaker appears (*background AI paused*).

The box shows codes and counts only: no work-item text, keys, prompts, AI output, email addresses or account IDs.

## Local test evidence
- `app/test/operations.test.mjs`: 45 tests covering every scenario above. They run the real handler logic (`src/backend/handlers/runtime.js`) and services over in-memory repositories, with a Forge queue stand-in (`app/test/forge-queue.mjs`) that applies the documented push limits, delays, retries and retention window.
- `app/test/sql/fresh-install.sql-integration.mjs`: an empty TiDB database. The real repositories report the missing schema, the events are deferred, the real DDL is applied, and each work item ends in one screening. It also checks that a daily AI place is given back in SQL and that every reconciler step runs on the real tables. Run in both the text and the prepared-statement protocol.

## Development-site validation (not yet done)
Use a development environment and a test site only, with synthetic work items. Never production, and no paid AI calls unless you approve them: keep `A25_AI_ENABLED` unset for steps 1–4.

1. **Fresh install.** On a site where Article25 was never installed, run `forge deploy -e development`, then `forge install`, and create a work item in the **first** minute. Expected in `forge logs -e development`: `trigger.deferred` (if the schema was not ready), `migrations.applied`, then `trigger.recovered` and `consumer.done`. The panel shows a result within a few minutes.
2. **Retries and their context.** Make Jira reads fail for one work item, for example with a temporary permission change on a test project. Check that `screening.failed` retries arrive with an increasing `count`, then end in `SCREENING_FAILED`. Check Settings shows *could not be checked*.
3. **Reconciler.** Wait for two runs (10 minutes). Expect no `reconcile.failed` lines. Check that `reconcile.gate_events_purged` and `reconcile.transfers_purged` appear when there is something to purge.
4. **Restore.** Export, uninstall, reinstall, restore the archive, and check:
   - re-check logs per restored work item (`trigger.queued` from the maintenance consumer);
   - the gate allows approved, unchanged items again;
   - the record verifies.
5. **Migration concurrency key (needs the background migration).** While a text migration is owed, confirm in the logs that background checks run one at a time (no two `screening.done` lines with `reason` `text-migration` overlapping). Forge's documentation does not say whether a **retried** event keeps its concurrency key; check one retried migration job.
6. **Refused AI requests are not billed (needs owner approval: a few real calls).** With AI on and a small cap, trigger an HTTP 4xx, for example by exceeding the Forge LLM request rate on a test site. Compare the developer console's LLM usage with Article25's recorded spend.
7. **AI model validation (no paid call).** Set `A25_AI_ENABLED=true`, a small `A25_AI_SPEND_CAP_USD`, and `A25_AI_MODEL=claude-does-not-exist`, then deploy. Settings should show *model not offered*, and no `costMicros` should appear in the logs. Remove the variables afterwards.

Record the date, the Forge CLI version and the outcome of each step.
