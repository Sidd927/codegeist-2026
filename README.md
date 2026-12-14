# Article25

**Privacy review that actually enforces the decision.**

Article25 is an Atlassian Forge app for Jira. It reads new and changed work items for planned processing of personal data and sends the ones that need a decision to a privacy reviewer. It can refuse a workflow transition until a reviewer's approval covers the **current** text. Every decision is signed, and an exported record can be checked outside Jira.

**[Install on your Jira site](https://developer.atlassian.com/console/install/a2030a0d-5fd0-4ace-8ff5-7cdbfdba0cd1?signature=AYABeN5GTDqN9d%2Fax8uX77%2FqjW8AAAADAAdhd3Mta21zAEthcm46YXdzOmttczp1cy13ZXN0LTI6NzA5NTg3ODM1MjQzOmtleS83MDVlZDY3MC1mNTdjLTQxYjUtOWY5Yi1lM2YyZGNjMTQ2ZTcAuAECAQB4CxqLTo9l4lqXuFjNim1xJM%2Bp%2F3TVP9xHS2BrU5DRRucBClMAmkR2XTTixmaDNOhQgwAAAH4wfAYJKoZIhvcNAQcGoG8wbQIBADBoBgkqhkiG9w0BBwEwHgYJYIZIAWUDBAEuMBEEDKWp1L1pwUmNJWXE1wIBEIA7deh6jmwG1Bpnw%2FW0FoqN335yhaeojh74uyUfAEw%2BnhBx9oMAW66f7CUVNDNuy0Ojcy%2FQ2Rkqf%2FNEGj4AB2F3cy1rbXMAS2Fybjphd3M6a21zOmV1LXdlc3QtMTo3MDk1ODc4MzUyNDM6a2V5LzQ2MzBjZTZiLTAwYzMtNGRlMi04NzdiLTYyN2UyMDYwZTVjYwC4AQICAHi9bVMAkme4qVQX1fQHo6ePw3H40A7cGfz7yrmSfBWMXgEOs%2FYNpIBoiH%2BWaOMnUn%2FpAAAAfjB8BgkqhkiG9w0BBwagbzBtAgEAMGgGCSqGSIb3DQEHATAeBglghkgBZQMEAS4wEQQMXK4%2BN2I%2BybPba10fAgEQgDufvjbo0ooAvm0ubfLEAQ2gV%2FtWjqhfXyTk5T7idDcc555ab0K0fIs777jeEJgQRmRamu6LL0yhJTxewQAHYXdzLWttcwBLYXJuOmF3czprbXM6dXMtZWFzdC0xOjcwOTU4NzgzNTI0MzprZXkvNmMxMjBiYTAtNGNkNS00OTg1LWI4MmUtNDBhMDQ5NTJjYzU3ALgBAgIAeDYASx0XCjkny4iLV6vz%2BKtEGSGT6kdt0QRpkn6D%2FlVEAcFzClltWnoX5ZsaYb%2FPiAMAAAB%2BMHwGCSqGSIb3DQEHBqBvMG0CAQAwaAYJKoZIhvcNAQcBMB4GCWCGSAFlAwQBLjARBAxtU3lnYDqd%2F0y8X94CARCAO7Df5DeZajecrPIhoaI3wETedIy6HX%2FTgdQZsYivLTvI7D6TWhTtUqprzPZP7Bq4%2Fn1GfQi0kuhLSYXRAgAAAAAMAAAQAAAAAAAAAAAAAAAAAED0CzIXM5oE%2BDfcV67Vj1H%2F%2F%2F%2F%2FAAAAAQAAAAAAAAAAAAAAAQAAADKkNCkBzlQWo5dRMNpz3RvRZfVQgufXWM6znGv0JtqzEMyF%2F48%2BrEPbsgywWKACW0qrxcGhdBTaXsJiJbP5DWQfAE8%3D&product=jira)** · [Demo video (4:23)](https://youtu.be/X1BcYe5Xxeg) · [Judge guide (10 minutes)](docs/JUDGE_INSTALL.md) · [What to expect on each screen](docs/JUDGE_JOURNEY.md) · [Privacy policy](docs/privacy-policy.md)

![Article25 workflow: Detect, Review, Decide, Enforce, Record, Verify](docs/assets/workflow.svg)

Version 1.1.0, released to Forge production on 14 Dec 2026 and run end to end on a new Jira Cloud site ([rehearsal](docs/CLEAN_SITE_REHEARSAL.md)). Built for Codegeist 2026.

---

## The problem

GDPR Article 25 asks for *data protection by design*: consider privacy while a feature is being designed, not after it ships. In most teams that moment happens in Jira. A work item says *"add session replay to checkout"* or *"send shopper email addresses to a vendor"*, and the work starts.

The privacy review usually lives somewhere else: a form, a spreadsheet, an email thread. That causes three gaps:

- **Nobody is asked.** Reviewers find out about new processing late, if at all.
- **The approval goes stale.** The ticket text changes after the review, and nobody notices that the approval no longer covers what will be built.
- **Nothing is enforced.** Work moves to *In Progress* whether or not anyone approved it, and the record of who approved what is easy to edit after the fact.

## What Article25 does

| | |
|---|---|
| **Detects** | Checks the summary and description of every created or edited work item in the background. A versioned rules engine sets the outcome (*No concern found*, *Known processing*, *Needs information*, *Review required*, *DPIA likely*). Every finding quotes the exact words it is based on. |
| **Routes** | Items that need a decision appear in an Inbox for members of a Jira reviewer group, with the evidence highlighted in the text. |
| **Decides** | A reviewer approves, approves with conditions, requests information or rejects. The decision is bound to a fingerprint of the exact text the reviewer saw. Separation of duties stops people deciding on work items they reported or are assigned to. |
| **Enforces** | The *Article25 privacy gate* is a Jira workflow validator. On the transitions an admin protects, it allows the move only when a human approval covers the current text: directly, or carried over by a re-check that found nothing new. An approval with conditions opens the gate only after a reviewer confirms the conditions by recording *Approve*. *Monitoring* records what it would block; *Enforcing* blocks, and fails closed. |
| **Records** | Every decision becomes an Ed25519-signed entry in a hash chain. Admins can verify the whole record, export a signed archive, and restore it after a reinstall. |
| **Verifies** | A command-line verifier checks an exported archive without Jira, network access or secrets, against a fingerprint and site ID pinned outside Jira. |

## Who it is for

- **Privacy and data-protection teams** (DPOs, privacy engineers, counsel) who review product changes and want to be asked at the right time.
- **Product and engineering teams** who plan work in Jira and want the review to happen where the work is, without a separate tool.
- **Jira administrators** who need to show which transitions are protected and what the gate did.
- **Auditors** who need to check a decision record without access to the Jira site.

## What makes it different

Most privacy tools document a decision. Article25 makes the decision **binding on the work it approved**:

1. **The approval belongs to the text, not the ticket.** It is bound to a fingerprint of the text the reviewer saw. When the text changes, Article25 checks it again and compares what it detects with what the reviewer approved. If the re-check detects anything new (a data category, recipient, transfer or high-risk criterion, or a more severe outcome), the approval is invalidated and the gate closes. If it detects nothing new, the approval is carried over. Either way, History says which and why. The comparison covers detected signals only, so some edits are carried over that a person might want to see again (see [Limitations](#limitations)).
2. **Jira enforces it.** The gate runs inside Jira's own workflow engine, on the transitions an admin chooses. It refuses anything it cannot verify.
3. **The record can be checked outside Jira.** Decisions are signed and chained. An exported archive is checked offline against a key fingerprint and a site ID that you saved outside Jira. Exit code 0 means the archive was signed with that key and has not been changed since; anything else means it was not verified.
4. **AI supplies evidence; rules and people decide.** AI-assisted extraction may add findings, but only with quotations that are verified against the text. A deterministic rules engine sets the outcome, and every approval starts with a named reviewer. Article25 itself only carries an existing approval over or invalidates it.

## End-to-end workflow

1. A product manager creates *Add session replay to checkout with Fernwick*. Within about 30 seconds the **Article25 privacy** panel shows **DPIA likely**, with quoted findings for health data and systematic monitoring and, with AI-assisted checks on, sharing with Fernwick.
2. A developer tries to move it to *In Progress*. With the gate enforcing, Jira refuses: *"Article25: This work item needs a privacy review…"*
3. A reviewer opens it from the Inbox, reads the highlighted evidence, and approves with a rationale. The decision is recorded and signed.
4. The move is now allowed.
5. Someone adds *"Send shopper email addresses to Tidepost for follow-up texts."* The approval is invalidated (*new since the approval: Contact details, Combining datasets, Shared with Tidepost*) and the gate closes again until a reviewer decides on the new text.
6. Later, an auditor downloads the signed archive and runs the offline verifier: `RESULT: VALID and complete`, exit code 0.

Every step above was run live on the production release on 14 Dec 2026: [CLEAN_SITE_REHEARSAL.md](docs/CLEAN_SITE_REHEARSAL.md).

## Demo video

[![Article25 demo video on YouTube: privacy review that actually enforces the decision](submission/assets/youtube-thumbnail.png)](https://youtu.be/X1BcYe5Xxeg)

**[Watch on YouTube (4:23)](https://youtu.be/X1BcYe5Xxeg)**, with English captions and chapters. The people, vendors and data in it are synthetic. The narration voice, the music and the background office footage are AI-generated.

- **Product scenes** show Article25's own interface components rendering the output of its real services on synthetic data, outside Jira. One scene, Jira refusing the transition, is a live capture from the Jira Cloud development site (23 Nov 2026).
- **The verifier scene** was recorded before version 1.1.0. The 1.1.0 verifier also needs `--site`; without it, it exits with 3 (*not verified*). The current command is in [JUDGE_INSTALL.md](docs/JUDGE_INSTALL.md#4-check-the-record-yourself-optional-needs-nodejs-2019-or-227-and-the-repository).

## Screenshots

All screenshots are from the production release on a Jira Cloud test site, with synthetic work items.

| The issue panel | Jira refuses the transition |
|---|---|
| ![Article25 privacy panel: DPIA likely, approval invalidated, blocked now, key signals and quoted findings](docs/assets/screenshots/panel-blocked.png) | ![Jira shows Transition failed with the Article25 reason after the text changed](docs/assets/screenshots/jira-transition-refused.png) |

| Review workspace: evidence in the text | Review workspace: findings |
|---|---|
| ![Work item text with numbered highlighted evidence](docs/assets/screenshots/review-workspace-text.png) | ![Findings with quotations, certainty and provenance](docs/assets/screenshots/review-workspace-findings.png) |

| History: approval invalidated | History: approval carried over |
|---|---|
| ![History entry: approval invalidated, new since the approval: Contact details, Combining datasets, Shared with Tidepost](docs/assets/screenshots/history-invalidated.png) | ![History entry: approval carried over, no new privacy signals were found](docs/assets/screenshots/history-carried-over.png) |

| Workflow gate and recent gate checks | Signed decision record |
|---|---|
| ![Settings, Workflow gate: Enforcing, protected workflow Complete, recent gate checks](docs/assets/screenshots/settings-workflow-gate.png) | ![Record: decisions with Ed25519 signatures and backup status](docs/assets/screenshots/record.png) |

More: [Inbox](docs/assets/screenshots/inbox.png) · [Overview](docs/assets/screenshots/overview.png) · [Separation of duties](docs/assets/screenshots/separation-of-duties.png) · [Record integrity](docs/assets/screenshots/record-integrity.png)

## Features

- **Background screening** of new and edited work items, with quoted evidence, a rule trace (*How this was decided*) and open questions for the reporter.
- **AI-assisted extraction** on Atlassian's Forge LLM, within a daily check budget and a spending cap per installation, with automatic fallback to rule-based checks. Each result says which mode produced it.
- **Inbox** with views (needs attention, awaiting review, changed, information requested, decided), filters, summary counts and assignment.
- **Review workspace** with the text and numbered evidence side by side, the gate preview and the decision form.
- **Four decisions**, each bound to the text the reviewer saw. Stale evidence and concurrent decisions are refused, not overwritten.
- **Separation of duties**, on by default. Turning it off is an audited admin action.
- **Workflow gate** for any transition in company-managed or team-managed projects, with *Monitoring* and *Enforcing* modes and verified coverage (which workflows carry the gate).
- **Approval invalidation and carry-over** when the text changes, with the reason in History.
- **Signed decision record**: Ed25519 signatures in a hash chain, whole-record verification, signed archive export, offline verification and a two-step restore.
- **Get started** checklist for admins, and a **Needs attention** summary in Settings that says what an admin must fix and what recovers by itself.
- **Accessible UI**: WCAG 2.2 AA checks (axe) in light and dark themes, a visible focus ring on every tab stop, and no horizontal overflow at 320, 390 and 1280 px.

## Architecture

![Article25 architecture on Atlassian Forge](docs/assets/architecture.svg)

- **Screening is asynchronous.** Jira events go through a Forge queue to a consumer that builds the text, runs extraction and the rules engine, and stores the result. A scheduled reconciler re-queues stuck checks every five minutes.
- **The gate is synchronous and small.** It reads one SQL snapshot of the work item, its latest decision and that decision's signature, compares the fingerprint with the current text, and allows or refuses. Anything it cannot verify is refused.
- **The ledger is append-only.** Each decision is signed and chained to the one before. Assignments and setting changes are kept append-only too, and exported archives carry all of them under the archive's own signature. Unsigned decisions never open the gate; the reconciler signs them.

Design documents: [system architecture](product/SYSTEM_ARCHITECTURE.md) · [data and security model](product/DATA_AND_SECURITY_MODEL.md) · [frontend architecture](product/FRONTEND_ARCHITECTURE.md).

## Technology

| Layer | Technology |
|---|---|
| Platform | Atlassian Forge: Custom UI, resolvers, product triggers, queues and consumers, scheduled trigger, Jira workflow validator, Forge SQL, Forge LLM |
| Runtime | Node.js 24 (`nodejs24.x`), ES modules |
| Frontend | React 18, Vite, Atlassian Design System tokens (light and dark), `@forge/bridge` |
| AI | Forge LLM with `claude-haiku-5-5`, tool-call output validated against a schema; every quotation verified against the source text |
| Cryptography | Node `crypto`: Ed25519 signatures, SHA-256 hash chain and content fingerprints |
| Tests | `node:test` (backend), Vitest with Testing Library and axe (UI), Playwright Chromium (colour contrast), TiDB (SQL integration) |
| CI | GitHub Actions runs `npm run check` on every pull request and on pushes to `main` |

## Jira and Forge integration

| Forge module | Used for |
|---|---|
| `jira:issuePanel` | The *Article25 privacy* panel on every work item |
| `jira:globalPage` | The review desk: Overview, Inbox, Record, Settings |
| `jira:workflowValidator` | The *Article25 privacy gate* on protected transitions |
| `trigger` | Work item created, updated and deleted; app installed and upgraded |
| `consumer` | The `a25-screening` and `a25-maintenance` queues |
| `scheduledTrigger` | The reconciler, every five minutes |
| `sql` | All storage (Forge SQL, additive migrations) |
| `llm` | Optional AI-assisted extraction |

**Permissions:** three read-only Jira scopes: `read:jira-work` (work-item text), `read:jira-user` (reviewer-group membership and names) and `read:workflow:jira` (which transitions carry the gate). Article25 writes nothing to Jira, has no egress, and does not use Confluence. A CI guard fails the build if the scopes or module types change.

## AI-assisted and deterministic processing

| | Deterministic (always) | AI-assisted (optional) |
|---|---|---|
| What it does | Extracts signals with rules, then **sets the outcome** with a versioned rules engine (for example `R-SENS-2`, rules `r1.1.0`) | Extracts additional signals and open questions from the text |
| Can it change the outcome by itself? | Yes: it is the only thing that does | No. It can only add evidence, which the rules then judge. When the rules alone reach *Needs information* or higher, the outcome never drops below that. Below it, the AI's reading of the change type (a bug fix, refactoring or configuration change) can lead the rules from *Known processing* to *No concern found* |
| Evidence | Quotes the text | Every quotation is checked against the text (normalised match); unverified findings are dropped |
| Limits | None | Daily check budget (300 in production) and a spending cap per installation (USD 5), reserved atomically before each call |
| When unavailable | n/a | The check is rule-based and labelled *Rule-based check (limited recall)* with the reason |

Article25 never grants an approval. An automatic *No concern found* is not an approval and does not open the gate. When the re-check of an approved work item finds nothing new, Article25 records that the reviewer's approval is carried over: the Record lists that entry as *Approved*, decided by *Article25 (automatic)*, after the reviewer's own decision. An approval granted on AI-assisted evidence is never carried over by a rule-based re-check.

## Privacy and security model

- **Data minimisation.** Work-item text is never stored or logged. Article25 keeps excerpts of up to 120 characters, with email addresses, phone, card and other long numbers, and IPv4 addresses replaced by markers. Field by field: [privacy-data-inventory.md](docs/privacy-data-inventory.md).
- **No egress.** No external network access. AI runs on Atlassian's Forge LLM.
- **Least privilege.** Three read-only Jira scopes; reviewer rights come from a Jira group.
- **Integrity.** The signing key is an encrypted Forge environment variable; it is never logged or returned. Keys stored in the database are never trusted for that reason alone. The public key's fingerprint is shown in Settings for pinning.
- **Fail closed.** An enforcing gate refuses when the record, the signature, the database or the text cannot be verified, during an incomplete restore, and for content Article25 cannot read as text.
- **Audit.** Changes to the gate mode and to separation of duties are recorded with who, when and an optional reason, and are included in exported archives.
- **Privacy policy:** [docs/privacy-policy.md](docs/privacy-policy.md).

## Install and try it

**Judges:** [Install Article25](https://developer.atlassian.com/console/install/a2030a0d-5fd0-4ace-8ff5-7cdbfdba0cd1?signature=AYABeN5GTDqN9d%2Fax8uX77%2FqjW8AAAADAAdhd3Mta21zAEthcm46YXdzOmttczp1cy13ZXN0LTI6NzA5NTg3ODM1MjQzOmtleS83MDVlZDY3MC1mNTdjLTQxYjUtOWY5Yi1lM2YyZGNjMTQ2ZTcAuAECAQB4CxqLTo9l4lqXuFjNim1xJM%2Bp%2F3TVP9xHS2BrU5DRRucBClMAmkR2XTTixmaDNOhQgwAAAH4wfAYJKoZIhvcNAQcGoG8wbQIBADBoBgkqhkiG9w0BBwEwHgYJYIZIAWUDBAEuMBEEDKWp1L1pwUmNJWXE1wIBEIA7deh6jmwG1Bpnw%2FW0FoqN335yhaeojh74uyUfAEw%2BnhBx9oMAW66f7CUVNDNuy0Ojcy%2FQ2Rkqf%2FNEGj4AB2F3cy1rbXMAS2Fybjphd3M6a21zOmV1LXdlc3QtMTo3MDk1ODc4MzUyNDM6a2V5LzQ2MzBjZTZiLTAwYzMtNGRlMi04NzdiLTYyN2UyMDYwZTVjYwC4AQICAHi9bVMAkme4qVQX1fQHo6ePw3H40A7cGfz7yrmSfBWMXgEOs%2FYNpIBoiH%2BWaOMnUn%2FpAAAAfjB8BgkqhkiG9w0BBwagbzBtAgEAMGgGCSqGSIb3DQEHATAeBglghkgBZQMEAS4wEQQMXK4%2BN2I%2BybPba10fAgEQgDufvjbo0ooAvm0ubfLEAQ2gV%2FtWjqhfXyTk5T7idDcc555ab0K0fIs777jeEJgQRmRamu6LL0yhJTxewQAHYXdzLWttcwBLYXJuOmF3czprbXM6dXMtZWFzdC0xOjcwOTU4NzgzNTI0MzprZXkvNmMxMjBiYTAtNGNkNS00OTg1LWI4MmUtNDBhMDQ5NTJjYzU3ALgBAgIAeDYASx0XCjkny4iLV6vz%2BKtEGSGT6kdt0QRpkn6D%2FlVEAcFzClltWnoX5ZsaYb%2FPiAMAAAB%2BMHwGCSqGSIb3DQEHBqBvMG0CAQAwaAYJKoZIhvcNAQcBMB4GCWCGSAFlAwQBLjARBAxtU3lnYDqd%2F0y8X94CARCAO7Df5DeZajecrPIhoaI3wETedIy6HX%2FTgdQZsYivLTvI7D6TWhTtUqprzPZP7Bq4%2Fn1GfQi0kuhLSYXRAgAAAAAMAAAQAAAAAAAAAAAAAAAAAED0CzIXM5oE%2BDfcV67Vj1H%2F%2F%2F%2F%2FAAAAAQAAAAAAAAAAAAAAAQAAADKkNCkBzlQWo5dRMNpz3RvRZfVQgufXWM6znGv0JtqzEMyF%2F48%2BrEPbsgywWKACW0qrxcGhdBTaXsJiJbP5DWQfAE8%3D&product=jira) on a Jira Cloud site where you are a site admin, then follow [docs/JUDGE_INSTALL.md](docs/JUDGE_INSTALL.md). It takes about 10 minutes: create the `article25-reviewers` group, add the gate to one transition, create the test work item, and walk through blocking, approval, invalidation and verification. [docs/JUDGE_JOURNEY.md](docs/JUDGE_JOURNEY.md) lists every screen and the expected result.

**Developers:** build, configure, deploy and operate your own copy with [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md).

## Testing

Requirements: Node.js 24 (`.nvmrc`). The contrast tests need `npx playwright install chromium` once.

```bash
cd app && npm ci && npm ci --prefix frontend
```

```bash
npm run check
```

`npm run check` runs ESLint, the copy lint, the permission-freeze guard, the backend tests, the UI tests (including axe), the real-browser contrast tests, the production build and the bundle budgets. The SQL integration tests in `app/test/sql/` need a local TiDB; see [OPERATIONS_VALIDATION.md](docs/OPERATIONS_VALIDATION.md).

## Verification evidence

| Claim | Evidence |
|---|---|
| The test suite passes | `npm run check`, 14 Dec 2026: backend 411/411, UI 140/140, contrast 30/30 (light and dark), exit code 0. CI runs the same on every pull request |
| Bundles are small | Panel 95.6 KB gzip, desk 116.6 KB gzip, within budgets of 200 KB and 400 KB |
| It works in Jira, not only in tests | The 13-step judge journey, run on the production release on a new Jira Cloud site: [CLEAN_SITE_REHEARSAL.md](docs/CLEAN_SITE_REHEARSAL.md) |
| Exported archives verify offline | Live archive: exit 0, *VALID and complete*. One changed rationale: exit 1. No pinned fingerprint: exit 3. [VERIFY_ARCHIVE.md](docs/VERIFY_ARCHIVE.md) |
| What was tested live, and what only automatically | [JUDGE_JOURNEY.md](docs/JUDGE_JOURNEY.md#verification-checklist-by-area) and [FINAL_VERIFICATION_REPORT.md](submission/FINAL_VERIFICATION_REPORT.md) |

Production record key: `k9620d032c9c3ef19`, fingerprint `9620 d032 c9c3 ef19 26b7 4ef9 6a9f c5d6 de98 8fef 5b18 9d76 0ea0 7927 9d15 b821`.

## Limitations

Article25 helps teams run their own privacy reviews. It is honest about what it does not do:

- **It is not legal advice** and does not make anyone compliant with GDPR or any other law. Its findings are prompts for a human decision.
- **Detection is not complete.** Rule-based checks find fewer signals than AI-assisted ones, and the AI can miss signals or word them differently between runs.
- **Carry-over compares detected signals only.** A re-check compares data categories, recipients, transfers, high-risk criteria and the outcome with what the reviewer approved. A new purpose or retention period, a removed safeguard, or a signal that both checks missed does not invalidate the approval: it is carried over, and History says so.
- **AI-assisted re-checks can vary.** After a small wording change, a re-check can list a signal that was not listed before. The approval is then invalidated and a reviewer has to look again. This is deliberate (fail closed), but it means a harmless edit does not always keep an approval.
- **Only the summary and description are checked.** Comments, attachments and custom fields are not. Content in the description that Article25 cannot read as text (images, files, macros) cannot be approved: the reviewer can only ask for information or reject until it is described in text.
- **Redaction is pattern-based.** Names and postal addresses are not detected.
- **The gate protects only the transitions an admin adds it to**, and only while it is enforcing. A Jira admin can remove it.
- **No inventory editor yet.** There is no approved-vendor list or per-project data inventory, so every recipient is shown as *no approved-vendor list yet*.
- **One record key per environment, held by the developer.** In production one key, an encrypted Forge environment variable that Article25's developer controls, signs every installation's records, so auditors pin both the fingerprint and the site ID. A valid archive shows that it was signed with that key and has not been changed since; it cannot rule out a record signed by whoever holds the key. The offline verifier runs Article25's own verification code; it is not an independent reimplementation.
- **English only**, Jira Cloud only.

## License

No open-source licence has been granted yet: the code is published for Codegeist 2026 judging and review. All rights reserved by the author. Contact sidtheone007.hak@gmail.com about other use.

## Documentation

| For | Documents |
|---|---|
| Judges | [Install guide](docs/JUDGE_INSTALL.md) · [Judge journey and verification checklist](docs/JUDGE_JOURNEY.md) · [Clean-site rehearsal](docs/CLEAN_SITE_REHEARSAL.md) · [Verifying an archive](docs/VERIFY_ARCHIVE.md) |
| Privacy | [Privacy policy](docs/privacy-policy.md) · [Data inventory](docs/privacy-data-inventory.md) · [Policy review](docs/privacy-policy-review.md) |
| Developers and operators | [Development and operations](docs/DEVELOPMENT.md) · [Operations validation](docs/OPERATIONS_VALIDATION.md) · [Production runbook](product/PRODUCTION_RUNBOOK.md) · [Permissions matrix](product/PERMISSIONS_MATRIX.md) · [Release notes 1.1.0](docs/RELEASE_NOTES.md) |
| Architecture | [System architecture](product/SYSTEM_ARCHITECTURE.md) · [Data and security model](product/DATA_AND_SECURITY_MODEL.md) · [Frontend](product/FRONTEND_ARCHITECTURE.md) · [Approval validity](product/APPROVAL_VALIDITY_INVESTIGATION.md) · [AI production decision](product/AI_PRODUCTION_DECISION.md) |
| Product | [Vision](product/PRODUCT_VISION.md) · [Requirements](product/PRODUCT_REQUIREMENTS.md) · [MVP scope](product/MVP_SCOPE.md) · [User journeys](product/USER_JOURNEYS.md) · [UX spec](product/UX_DESIGN_SPEC.md) |
| Release and submission | [Release checklist](submission/RELEASE_CHECKLIST.md) · [Final verification report](submission/FINAL_VERIFICATION_REPORT.md) · [Final readiness audit](product/FINAL_READINESS_AUDIT.md) · [Devpost text](submission/DEVPOST_FINAL_SUBMISSION.md) |
| History | Milestone results ([M1](product/STAGE3_FOUNDATION_RESULTS.md), [M2](product/M2_DETECT_RESULTS.md), [M3](product/M3_REVIEW_RESULTS.md), [M4](product/M4_ENFORCE_RESULTS.md), [M5](product/M5_RECORD_RESULTS.md), [P1](product/P1_EXPERIENCE_RESULTS.md)) · `research/` and `spikes/` hold the Stage 1 research and Forge spikes, kept as written at the time |

### Repository layout

| Path | Contents |
|---|---|
| `app/` | The Forge app: `manifest.yml`, backend (`src/`), Custom UI (`frontend/`), tests (`test/`), scripts (`scripts/verify-archive.mjs`) |
| `app/src/core/` | Pure logic with no Forge imports: text extraction, rules, review state, gate policy, ledger |
| `docs/` | Judge guides, privacy policy, release notes, operations, diagrams and screenshots |
| `product/` | Requirements, architecture, UX, roadmap and milestone results |
| `submission/` | Release checklist, verification report, Devpost copy and gallery, film notes |
| `research/`, `spikes/` | Historical: Stage 1 research and Forge spikes |
