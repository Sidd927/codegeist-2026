# Clean-site rehearsal: report and script

## Part 0: production rehearsal on a new site (14 Dec 2026)

**What was run:** the production release (Article25 1.1.0, Forge production environment, AI on with `claude-haiku-5-5`, 300 checks a day, USD 5 cap), installed through the public Sharing link on a **new Jira Cloud site** that had never had Article25 or its reviewer group. One person (the developer) did every step, with synthetic work items in a new team-managed space. Times are UTC on 13 Dec (14 Dec in India).

**Result:** all 13 scenarios of the judge journey passed live. Three friction points were fixed in code (below). One behaviour is now documented rather than changed.

| # | Scenario | Result | How verified |
|---|---|---|---|
| a | Install from the Sharing link; first load | Passed. The install page lists the three read-only permissions and *Siddhant Patil (Individual developer)*. The desk opened on the Overview with no setup wait | Live (production) |
| b | Get started | Passed after creating `article25-reviewers`: *You are a member*, signing *Configured*, *Not protected*, Monitoring, separation of duties on, AI on. In the first minute *Protect a workflow transition* briefly said *Not ready*; a reload cleared it (now in JUDGE_INSTALL) | Live |
| c | Add the gate to a team-managed workflow | Passed: *Space settings → Work types → Task → Edit workflow*, the *Any → In Progress* transition, *Validate details → Article25 privacy gate*. *Settings → Workflow gate*: the workflow is **Complete**, 4 workflows checked | Live |
| d | Screening of the test text | Passed: **DPIA likely**, *AI-assisted · every quotation verified against the text*, 7 findings and open questions, *Would be blocked · Monitoring* | Live |
| e | Monitoring | Passed: the move to *In Progress* was allowed; *Recent gate checks* shows *Would block · Needs a privacy review* | Live |
| f | Enforcing | Passed: Jira refused with *"Article25: This work item needs a privacy review. A reviewer must approve it in Article25 before it can move on."* | Live |
| g | Approving your own work item | Passed: *Another reviewer must decide* instead of the form (separation of duties) | Live |
| h | Approve; move again | Passed after turning separation of duties off (audited): *Decision recorded and signed*, *Signed record · Ed25519 · k9620d032c9c3ef19*; the move was allowed under Enforcing | Live |
| i | Material change | Passed: after adding *Send shopper email addresses to Tidepost for follow-up texts.* the panel showed *Approval invalidated by a change to the text* within about 30 s, and History *New since the approval: Contact details, Combining datasets, Shared with Tidepost*. Jira refused the move: *"…the earlier approval no longer applies…"* | Live |
| j | Harmless edit | Passed on a second work item (newsletter sign-up form, Mailjet): *"Approval carried over: the text changed but no new privacy signals were found (Approved)"*, and the move was allowed under Enforcing. **On the signal-dense test text, two small wording edits both led to re-review**: the AI-assisted re-check listed *Innovative technology*, then *Online identifiers*, which it had not listed before. Article25 invalidated the approval and named the signal each time (fail closed, by design) | Live |
| k | Verify, export, offline check | Passed: *8 signed records … verified*. The archive passed `verify-archive.mjs` with the pinned fingerprint and site: **exit 0, VALID and complete**. One changed rationale: exit 1 (*row changed*). Wrong `--site`: exit 1. No fingerprint or site: exit 3 (*not verified*) | Live + offline CLI |
| l | AI spending | Passed: *$0.02 of $5.00 used*, 6 AI checks, 0 rule-based | Live |
| m | Restore defaults | Passed: separation of duties on again, gate back to Monitoring with a reason; both audited | Live |

**Production record key:** `k9620d032c9c3ef19`, fingerprint `9620 d032 c9c3 ef19 26b7 4ef9 6a9f c5d6 de98 8fef 5b18 9d76 0ea0 7927 9d15 b821`. Auditors pin this fingerprint, plus the site ID that each site's *Settings* shows.

**Friction found and what was done:**

| Found | Change |
|---|---|
| The Inbox said *12 findings* where the panel said *7*: it counted open questions as findings | Fixed: the Inbox counts findings with quoted evidence, as the panel and workspace do (test added) |
| After an invalidation, the *What's new* chips repeated signals that had already been approved, and *Fernwick* carried a *New* badge although no approved-vendor list exists | Fixed: the chips are now *Key signals* (no claim that they are new). The badge reads *New to this project* and only appears when an approved-vendor list is configured and the recipient is not on it. What changed since an approval stays in History, which compares against the approved signal set (tests added) |
| AI-assisted re-checks of a reworded, signal-dense text can surface a signal that was not listed before, which invalidates the approval | Not changed: failing closed is intended. JUDGE_INSTALL and JUDGE_JOURNEY now say so, and suggest a plain text to see the carry-over |
| *Protect a workflow transition: Not ready* for the first minute | Documented in JUDGE_INSTALL |
| The summary row kept showing *Monitoring* right after *Start enforcing* until the page was reloaded | Not changed (cosmetic; the gate itself enforced at once) |
| The install page shows the app name in lower case (*article25*) | Owner action: rename the app in the developer console |
| `verify-archive.mjs` prints a Node *MODULE_TYPELESS_PACKAGE_JSON* warning before its result | Harmless; documented in VERIFY_ARCHIVE |

**Not covered:** a second human account (separation of duties was exercised by refusal, then turned off for the single-person run); a site administered by someone other than the developer.

## Part 1: earlier rehearsal in an isolated environment (23 Nov 2026)
A genuinely clean *site* needs a second Atlassian site, which you create. The closest safe substitute is a **fresh installation in an isolated Forge environment** (`recovery`). It has its own storage, keys and installation, and was installed on the development site without touching the development installation.

| Check | Result |
|---|---|
| Fresh install (`forge install -e recovery`) | Installed with the three read-only scopes |
| First page load after install | Get started rendered; no error. The "setting up" state covers the first-minute migration window (self-heal measured at 3.5 s) |
| Get started on a fresh install | *You are a member*, *Configured* (signing), **Not protected**, with the exact Jira path to add the gate. Workflows protected by the *development* environment were correctly **not** counted (environment-specific coverage) |
| Uninstall → reinstall → restore → verify → re-check → gate | Passed live, twice (final readiness audit §5) |
| Tampered archive | Refused live |
| Clean-up | Recovery installation uninstalled; the empty environment is kept for re-runs |

**Not covered here:**
- **the judge's sharing link** (production + Sharing; your approval);
- **a site with no prior Article25 groups or data** (the reviewer group already existed on this site);
- **a second human account** for real separation of duties.

## Part 2: the script (for re-runs)
**Prerequisites:**
- a new Atlassian Cloud developer site with Jira, no Article25 history;
- production deployed with Sharing on ([PRODUCTION_RUNBOOK.md](../product/PRODUCTION_RUNBOOK.md));
- optionally, a second user account for the reviewer role.

| # | Step (time-box) | Pass condition |
|---|---|---|
| 1 | Open the sharing link and install on the clean site (2 min) | Three read-only scopes listed; install completes |
| 2 | *Admin → Groups*: create `article25-reviewers` and add yourself (1 min) | — |
| 3 | *Apps → Article25*: read Get started (1 min) | *Choose who decides* shows *You are a member*; *Protect a workflow transition* shows *Not protected* |
| 4 | Create a test project (team-managed); add the gate to *To Do → In Progress* (3 min) | Get started → *Protected*; Settings shows the workflow as **Complete** |
| 5 | Create the work item from `docs/JUDGE_INSTALL.md` §3 | The panel shows **DPIA likely** (health, systematic monitoring, behavioural), labelled AI-assisted if AI is on; check that AI findings quote the text |
| 6 | Try *In Progress* in **Monitoring** | Allowed; Settings → Recent gate checks shows *Would block* |
| 7 | Start enforcing; try again | Jira refuses: "This work item needs a privacy review…" |
| 8 | Approve your own item | Refused with *Another reviewer must decide* (you are the reporter). Turn separation of duties **off** (audited) and approve |
| 9 | Move to *In Progress* | Allowed |
| 10 | Add the sentence from `JUDGE_INSTALL.md` §3 step 6 (*Send shopper email addresses to Tidepost…*) | Within about 30 s: *Approval invalidated* (new: contact data); the transition is blocked again |
| 11 | Record → Settings → *Verify the whole record*, then *Download signed archive* | *verified*; file saved |
| 12 | `node app/scripts/verify-archive.mjs <file> --fingerprint "<from Settings>" --site <site ID from Settings>` | VALID and complete, exit code 0 (without `--site`: exit 3, not verified) |
| 13 | Switch separation of duties back on and return the mode to Monitoring | Audited in the change history |
| 14 | Note every friction point with a timestamp | Record it in Part 0 |

**Target:**
- Steps 1–4 in at most 10 minutes;
- the whole script in at most 25 minutes;
- zero steps needing knowledge outside `JUDGE_INSTALL.md`.
