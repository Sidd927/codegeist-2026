# Article25: product overview, judge journey and verification checklist

## Article25 in one minute

Teams describe new features in Jira long before anyone asks whether they process personal data. Article25 reads each new or changed work item, says what it found and quotes the words it relied on. It sends the items that need a decision to a privacy reviewer. It can stop a protected workflow transition (for example *To Do → In Progress*) until a reviewer's approval covers the **current** text, and it keeps a signed record of every decision.

**What it is not:** it gives no legal advice and does not make anyone compliant.
- Rule-based checks find fewer signals than AI-assisted ones.
- An automatic "no concern found" is never an approval.
- Identifier redaction is pattern-based, so names and postal addresses can remain.

**Where things are in Jira:**

| Surface | Who uses it | What it is for |
|---|---|---|
| *Article25 privacy* panel, on every work item | Everyone who can see the work item | What was found, the review status, what a protected transition does now, and the next step |
| *Apps → Article25 → Overview* | Admins | Get started: each setup step, with what Article25 found just now |
| *Inbox* | Reviewers | Work items that need a decision, filtered by outcome, project and reviewer |
| Review workspace (*Inbox → a work item*) | Reviewers | The text with highlighted evidence, the findings, the gate preview and the decision form |
| *Record* | Everyone (decisions on work items they can see) | Every decision, with its signed record |
| *Settings* | Jira admins | **Needs attention** (what an admin must do, and what recovers by itself), the workflow gate, the decision record (verify, export, restore), review and AI settings |

## How to read the panel

1. **The outcome** (for example *DPIA likely*) and one sentence saying why.
2. **How it was checked**: *AI-assisted · every quotation verified against the text*, or *Rule-based check (limited recall)* with the reason AI was not used.
3. **The status box**, three rows:
   - **Review**: the review status, the latest decision and the reviewer.
   - **Protected transitions**:
     - *Blocked now* or *Allowed now* when the gate is enforcing;
     - *Would be blocked* or *Would be allowed* while it is monitoring, marked *Monitoring: nothing is blocked yet*.
   - **Next step**: the same sentence Jira shows when it refuses the transition. While the gate is monitoring, it starts with *When the gate enforces:*.
4. **Key signals** (high-severity findings, sharing, and anything new to this project's approved-vendor list) and the numbered findings, each with its quote and whether rules or AI found it. *New to this project* appears only when an approved-vendor list is configured and the recipient is not on it.
5. **Review in Article25** (the main button, for reviewers) or **Open in review desk** (for everyone else), and **Re-check**.

## Judge journey checklist

Set-up, timings and test texts are in [JUDGE_INSTALL.md](JUDGE_INSTALL.md). Each row lists the screen and the expected result. The last column says how this was verified:
- **live (production)**: the production release (1.1.0) installed through the public Sharing link on a new Jira Cloud site that had never had Article25, on 14 Dec 2026. The full log is in [CLEAN_SITE_REHEARSAL.md](CLEAN_SITE_REHEARSAL.md);
- **automated**: unit, UI or CLI tests in `npm run check`.

| # | Step | Screen | Expected | Verified |
|---|---|---|---|---|
| 1 | Understand the product | README, this page, *Overview* | The loop Detect → Review → Decide → Enforce → Record, with an example review | live (production) |
| 2 | Install | Install link, permission screen | Three read-only Jira scopes (*View Jira issue data*, *View user profiles*, *View workflows*); nothing is written to Jira | live (production) |
| 3 | Set up | *Overview → Get started* | Reviewer group *You are a member*; signing *Configured*; *Protect a workflow transition* shows *Not protected* until the gate is added, then *Protected*. *Settings → Needs attention* lists anything else to fix. In the first minute after install it can briefly show *Not ready*; reload | live (production) |
| 4 | Create a work item | Jira, using the test text | — | live (production) |
| 5 | See the screening | Panel | **DPIA likely**, quoted findings for health data, systematic monitoring and behavioural data; *Review: Awaiting review*; *Protected transitions: Blocked now* (enforcing) or *Would be blocked* (monitoring). AI-assisted findings vary a little between runs; the outcome comes from the rules | live (production) |
| 6 | Understand the findings | Panel → *How this was decided* | The rule that fired (R-SENS-2) and the rules version; rules, not the AI, set the outcome | live (production) |
| 7 | Open the review | Panel → **Review in Article25**, or *Inbox* | The workspace header shows *Check: DPIA likely* and *Review: Awaiting review*. Selecting a finding highlights its words. With separation of duties on, the person who reported the work item sees *Another reviewer must decide* | live (production) |
| 8 | Decide | Workspace → *Approve*, rationale → **Record decision** | *Decision recorded and signed*; History shows the decision with *Signed record · Ed25519*. If signing is still pending it says *signature pending*, and an enforcing gate keeps refusing the transition | live (production, signed); automated (pending) |
| 9 | Transition blocked without approval | Jira, enforcing, before step 8 | Jira refuses with *"Article25: This work item needs a privacy review…"* | live (production) |
| 10 | Transition allowed after approval | Jira, after step 8 | Allowed. The panel shows *Allowed now* and *Next step: Nothing to do…* | live (production) |
| 11 | Change the text | Jira: move the work item back to *To Do*, then add the email sentence | The panel shows *Approval invalidated*, with *Contact details* new, usually within about 30 s; the gate blocks again | live (production, about 30 s) |
| 12 | Inspect the signed record | *Record* | Both decisions (*Approved*, then *Approval invalidated* by Article25), each with its Ed25519 key ID | live (production) |
| 13 | Export and verify | *Settings → Decision record and recovery* → **Verify the whole record**, **Download signed archive**; then the offline command | *Verified*; the CLI prints `RESULT: VALID and complete` with exit code 0 only when both `--fingerprint` and `--site` are given. A tampered copy gives exit 1; no pinned fingerprint gives exit 3 | live (production); automated (the CLI test suite) |

## Verification checklist by area

Levels used:
- **Source**: inspected in the code.
- **Automated**: unit, UI or SQL tests.
- **Browser**: the real frontend in Chromium against the real services, on in-memory data and a simulated Jira (a local tool, not part of the repository).
- **Live**: the production release on a new Jira Cloud site (14 Dec 2026, [CLEAN_SITE_REHEARSAL.md](CLEAN_SITE_REHEARSAL.md)), and a Forge development site in earlier stages.

| Area | What must hold | Levels |
|---|---|---|
| Screening | Results quote the text. Rule-based results are labelled with the reason. A failed or missing check is never "clean" | Automated, Browser |
| Review and decision | Decisions are bound to the text the reviewer saw. A conflict or stale evidence is an alert with **Reload**. A failed decision is never shown as recorded | Automated, Browser |
| Carry-over and invalidation | An edit that adds signals invalidates the approval. An edit after which the re-check finds nothing new carries it over, with the reason in History. The AI-assisted re-check can list a signal it did not list before, even for a small wording change; the approval is then invalidated and History names the signal (fail closed) | Automated, Live (both outcomes) |
| Enforcement | Only a verified human approval of the current text is allowed. Monitoring never blocks and is always labelled | Automated, Browser (verdicts), Live |
| Signing | Every decision gets an Ed25519 record. An unsigned decision is shown as *signature pending* and does not open the gate | Automated, Live (signed records) |
| Export and offline verification | Exit code 0 only with a pinned fingerprint and site. Freshness is never claimed | Automated, Live |
| Restore and recovery | The gate stays closed during and after an incomplete restore. Re-checks after a restore are queued and retried | Automated, Browser (restore notice) |
| AI failure | A failed call is stored as rule-based with the reason; Settings lists budget and model problems | Automated, Browser (rule-based label) |
| Privacy handling | Logs and notices carry codes and counts only; excerpts are redacted | Automated |
| Operational notices | Grouped by *Needs an administrator* and *Recovers automatically*. *No operational problems found* appears only when the server read every fact and found nothing | Automated, Browser |
| Accessibility | WCAG 2.2 AA (axe) in light and dark themes, a visible focus ring on every tab stop, no horizontal overflow at 320, 390 and 1280 px | Automated (jsdom axe, real-browser contrast), Browser (full axe, keyboard walk) |

## Troubleshooting (first use)

| What you see | What it means | What to do |
|---|---|---|
| *Article25 is setting up* | The database is being prepared, in the first minute after install | Wait, then **Try again** |
| Panel: *Not checked yet* | Checks run when a work item is created or edited | Wait a minute, or choose **Check now** |
| Panel: *Check failed* | The check failed several times. It is not treated as clean; an enforcing gate refuses protected transitions | **Re-check**; if it fails again, ask your Jira administrator (the Inbox lists it under *Needs attention*) |
| *Rule-based check (limited recall)* | AI was off, unavailable, over a limit, or the model is not offered | Expected without AI. *Settings → Needs attention* says if an admin must act |
| *Would be blocked · Monitoring: nothing is blocked yet* | The gate is monitoring | *Settings → Workflow gate → Start enforcing* when ready |
| *Another reviewer must decide* | Separation of duties: you reported or are assigned to the work item | For a one-person trial, turn it off in *Settings → Review* (audited) |
| *Decision recorded; signature pending* | The signed record is still being written | Wait a few minutes (scheduled maintenance runs every five); an enforcing gate keeps refusing until it is signed |
| *Settings → No operational problems found* | Signing, AI budget and spending, queued checks, unsigned decisions and restore state were read and need nothing | Nothing. It says nothing about which transitions are protected: see *Settings → Workflow gate* |
| *A restore did not finish* | The gate is closed until the restore completes | Verify the same archive again in *Settings → Decision record* |
