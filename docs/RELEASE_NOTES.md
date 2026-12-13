# Article25 1.1.0: release notes

**Privacy review that actually enforces the decision.** This is the Codegeist 2026 release: a Forge app for Jira.

*This file is also the body of the GitHub Release `v1.1.0`, created on the commit deployed to production. Version 1.1.0 is the first production release; 1.0.0 (merged to `main` on 23 Nov 2026) was only ever installed on the development site.*

## What's in it
- **Detect.**
  - New and changed work items are checked in the background.
  - A versioned rules engine sets the outcome, and every finding quotes the exact words it is based on.
  - Optional AI-assisted extraction (Atlassian's Forge LLM) can add findings, but only with verbatim quotes, within a daily limit and a spending cap per installation.
  - Each result says whether it was AI-assisted or rule-based.
- **Review and decide.**
  - An Inbox and a margin-style review workspace.
  - Four decisions: approve, approve with conditions, request information, reject.
  - Each decision is bound to the exact text the reviewer saw.
  - Separation of duties is on by default.
- **Enforce.**
  - The *Article25 privacy gate* is a Jira workflow validator for any transition, with **Monitoring** (records what it would block) and **Enforcing** (blocks, failing closed).
  - Approvals are invalidated when the text gains new privacy signals, when an edit after an AI-assisted approval could only be checked rule-based, when the text grows past what Article25 checks, when content it cannot read as text is added, or when an updated check of the same text finds something new.
  - An edit after which the re-check finds nothing new carries the approval over, with the reason in History. An AI-assisted re-check can list a signal it did not list before, even for a small wording change; the approval is then invalidated and History names the signal (fail closed).
  - Verified coverage shows which transitions carry the gate.
- **Record, verify and recover.**
  - Ed25519-signed decision records in a hash chain.
  - Whole-record verification, and a signed archive that can be verified offline, without Jira or secrets (`app/scripts/verify-archive.mjs`, [guide](VERIFY_ARCHIVE.md)).
  - **Verified** (exit code 0) needs the fingerprint and the site ID saved from Settings. Without them the verifier says *not verified* (exit 3), never *valid*.
  - Empty, malformed or repeated options are refused (exit 2).
  - Records beyond 5,000 are read, verified, exported and restored in full. Reads are paged by size to stay within Forge SQL's per-query memory and response limits, tested on TiDB with those limits applied.
  - Archive fields are checked for their exact form before anything is printed, so a crafted archive cannot paint a false result on screen.
  - A verified two-step restore after a reinstall.
- **Findings at a glance.** The panel's *Key signals* chips show high-severity findings and sharing. A recipient is marked *New to this project* only when an approved-vendor list is configured and the recipient is not on it. The Inbox counts findings the same way as the panel (open questions are listed separately).
- **Get started.** A live setup checklist for administrators that never claims protection the workflow scan didn't find.
- **Clear next steps.** The issue panel summarises the review status, what a protected transition does right now, and the next step: the same sentence Jira shows when it refuses the transition. Reviewers get **Review in Article25** as the main action. A decision is shown as *recorded and signed*, or as *signature pending* while its record is still being written; it is never shown as complete before it is signed. Settings opens with what needs attention, grouped by whether an administrator must act.
- **Operations.** Jira events that arrive before the database is ready (a fresh install or an upgrade) are kept and screened once it is. Each scheduled maintenance step runs on its own, so one failure no longer skips the others. Re-checks after a restore are queued in batches and retried if queueing fails. An AI model that Forge does not offer is never called or charged. Settings shows what needs attention and whether it recovers by itself.

## Permissions
- Read-only Jira scopes: `read:jira-work`, `read:jira-user` and `read:workflow:jira`.
- The Forge LLM module, for the optional AI-assisted checks.
- No egress: no external network access.
- Data is stored in Forge SQL. Work-item text is never stored or logged; only excerpts of 120 characters or fewer.
- Email addresses, phone, card and other long numbers, and IPv4 addresses are detected by pattern and replaced with markers in everything Article25 derives from the text or the AI, before it is stored or shown. This covers excerpts, recipient and destination names, retention periods, purposes, questions and the signals kept with decisions. The AI's free-text list of data subjects is no longer kept. See [privacy-data-inventory.md](privacy-data-inventory.md).

## Quality
- 411 backend tests, 140 UI tests with axe accessibility checks, and 30 real-browser colour-contrast checks (Atlassian light and dark tokens).
- SQL integration tests that run the real repositories against TiDB v8.5.1 with Forge SQL's per-query limits (run separately; see `app/test/sql/`).
- Lint, a permission-freeze guard and bundle budgets, all in CI.
- Live testing on a development site with synthetic data, including uninstall → reinstall → restore → verify in an isolated environment, and the full 13-step judge journey on the production release on a new Jira Cloud site (14 Dec 2026). See [CLEAN_SITE_REHEARSAL.md](CLEAN_SITE_REHEARSAL.md) and `submission/FINAL_VERIFICATION_REPORT.md`.

## Known limitations
- **Rule-based checks have limited recall**, and they are labelled as such. AI-assisted checks find more, but no accuracy claim is made: the evaluation set is small and synthetic.
- **Restoring an older, genuine archive** after an uninstall cannot be detected. Restored approvals still count only for unchanged text.
- **Archives are complete as of export, not proven current.** The offline verifier proves integrity, origin (pinned key) and site, but a genuine older export verifies too. To know whether an archive is the latest, compare its head seq and digest with Settings.
- **The offline verifier is not an independent implementation.** It needs no Jira, Forge or secrets, but it runs Article25's own verification code, so a bug there would affect both.
- **The gate controls only the transitions an administrator protects.** Get started and Settings show which ones.
- **Some descriptions cannot be approved.** A description longer than Article25 checks (400 blocks or 32,000 characters), or one containing images, files, macros, synced content or other content that cannot be read as text, can be rejected or sent back for more information but never approved. The fix is to shorten or split the work item, or to describe the content in text. After an update from 1.0.0, already-approved items with such content (a screenshot, for example) are blocked at their next protected transition until this is done and a reviewer approves again.
- **Background re-checks after an update are slower by design.** They use at most half of the daily AI budget and of the spending limit, and stop at 75% of total spend, so new edits keep priority. Settings shows their progress.
- **Hidden characters are refused in new decisions.** A rationale, condition or question that contains control characters or bidirectional override characters (usually from pasting) is refused with a message asking for plain text. Decisions recorded earlier are not changed.
- **One stored row must fit one database response.** Rows written by Article25 are far smaller (a decision record is at most about 20 KB). A row whose response would exceed Forge SQL's 4 MiB limit could only come from outside the app or a much older version. Measured on TiDB, that starts at about 0.7 MB for text made of raw control characters, about 2 MB for text full of quotes, and about 4 MB for plain text. Reading it stops with error code `ROW_TOO_LARGE` in the logs rather than skipping it.
- **Names are not detected.** Identifier removal is pattern-based. Names, postal addresses and personal data written in ordinary words can remain in excerpts and AI wording. Reviewers' rationales, conditions and questions are stored as written.
- **Recipients written as an email address or a number are re-reviewed after each edit.** Article25 does not keep the address or number, so it cannot tell whether such a recipient or destination changed: it counts as new, and the approval is invalidated by the next edit. Vendor names compare as before. Right after the update, the one-time re-check of each approved 1.0.0 work item also invalidates approvals whose recipient or destination was written as an email address or a number, even without an edit; the history says why.
- **Older data is not rewritten.** Screening results and decision signals stored before this version are cleaned when shown or copied, but the stored rows are not changed.
  - Older screening results are removed with their work item.
  - Older decision signals stay until the app is uninstalled, and signed archives export them as stored.
- **Settings does not flag an AI outage that affects real edits.** Each such check is labelled rule-based with the reason, and the logs show it; Settings lists only the background breaker, the budget, the spending limit and the model.
- **Live Forge behaviour of the recovery paths is not yet verified.** Deferred events, retries, the reconciler and post-restore re-checks were tested locally with a stand-in for Forge queues and, for the fresh install, real SQL. The development-site procedure is in [OPERATIONS_VALIDATION.md](OPERATIONS_VALIDATION.md).
- **A failed AI call still counts against the spending limit.** A call that times out or fails with a server or network error may have been billed. Its worst-case cost stays reserved, and it keeps its place in the daily budget, so the daily budget bounds an outage. A request the service refused (HTTP 4xx) costs nothing.
- **Screening is assistive.** It doesn't replace a privacy professional's judgement or give legal advice.

## Install
- **Judges:** `docs/JUDGE_INSTALL.md` (the installation link is added there when the production release is shared).
- **Developers:** the *Develop and run* section of the README.
