# Devpost submission: Article25 (copy for every field)

Written against the Codegeist 2026 rules (https://codegeist2026.devpost.com/rules). The key requirements:
- the deadline is **22 Dec 2026, 12:00 PT** (Devpost shows 23 Dec 2026, 1:30 am IST);
- a demo video under 5 minutes, **public on YouTube**;
- an **installation link** with setup instructions;
- five equally weighted criteria: Technological Implementation, Design, Potential Impact, Innovation/Idea and Presentation.

Every claim below was checked against the code and the evidence in this repository on 14 Dec 2026:
- [FINAL_VERIFICATION_REPORT.md](FINAL_VERIFICATION_REPORT.md);
- [CLEAN_SITE_REHEARSAL.md](../docs/CLEAN_SITE_REHEARSAL.md);
- [JUDGE_JOURNEY.md](../docs/JUDGE_JOURNEY.md).


---

## 1. Project name
```
Article25
```

## 2. Elevator pitch (200 characters or fewer; this one has 196)
```
Privacy review that actually enforces the decision: quoted evidence from every Jira work item, a human approval bound to the exact text, a workflow gate, and a signed record you can check offline.
```

## 3. Category: Apps for Software Teams
**Why:**
- Article25 works on the software delivery workflow itself. It reads the work items that describe what a team is about to build, and its gate refuses workflow transitions, such as *To Do → In Progress*, until the right decision exists.
- The team that experiences the product every day is the software team.
- The problem it solves is *privacy by design*: privacy considered while a feature is being designed, before the work starts.

**Considered:**
- *Apps for Business Teams* (which lists legal teams): the privacy reviewers are often legal or compliance staff. But they review software work, in the software team's Jira project, and the enforcement happens in that team's workflow.
- *Apps for Specialized Industries*: Article25 is not specific to any industry.

## 4. Bonus prizes: none
| Bonus | Eligible? | Why |
|---|---|---|
| Rovo agents | No | No Rovo module. One was not added just to qualify |
| Atlassian MCP | No | No MCP module |
| Teamwork Graph | No | It neither reads from nor writes to the Teamwork Graph |
| Marketplace (published or submitted) | No | No Marketplace listing has been submitted. The app is distributed through a Forge Sharing link |

## 5. Short description (gallery card)
```
Article25 checks new and changed Jira work items for planned processing of personal data and quotes the exact words behind every finding. A privacy reviewer decides in the review desk, and the approval is bound to that exact text. A Jira workflow gate lets the work move only when a reviewer's approval covers the current text. Every decision is signed into a record that can be checked offline.
```

## 6. About the project (paste as Markdown)

### Inspiration
Many privacy-relevant product decisions begin as an ordinary Jira work item: *"add session replay to checkout"*, *"send shopper email addresses to an SMS vendor"*.

Article 25 of the GDPR asks for data protection *by design and by default*. Design happens in Jira, but the privacy review usually happens somewhere else: a form, an email, a meeting. That gap causes four failures:
- **The review is optional.** Nothing in the workflow requires it.
- **It is informal.** An approval is not tied to what was approved.
- **It goes stale.** When the plan changes (new data, a new vendor), yesterday's "yes" still looks valid.
- **There is no trustworthy record** of who decided what, about which version of the text.

We wanted to close that gap inside Jira: not another warning, but a review that the workflow actually enforces.

### What it does
1. **Detect.** Every created or edited work item is checked in the background.
   - Every finding quotes the exact words it is based on.
   - A versioned rules engine sets the outcome: *No concern found*, *Known processing*, *Needs information*, *Review required* or *DPIA likely*.
   - Optional AI-assisted extraction (Atlassian's Forge LLM, within a daily budget and a spending cap) can add findings. Each AI quotation must be found in the text, or the finding is dropped. The rule-based check always runs as a floor: the AI can add evidence but cannot remove what the rules found, and when the rules alone reach *Needs information* or higher, the outcome cannot drop below that.
   - Each result says whether it was AI-assisted or rule-based.
2. **Review.** Members of a Jira reviewer group get an Inbox and a review workspace: the text with numbered evidence on one side, the findings and the decision form on the other.
3. **Decide.** Approve, approve with conditions, request information, or reject.
   - The decision is bound to a fingerprint of the exact text the reviewer saw.
   - Stale evidence and concurrent decisions are refused, not overwritten.
   - **Separation of duties** (on by default; turning it off is audited) stops people deciding on work items they reported or are assigned to.
4. **Enforce.** The *Article25 privacy gate* is a Jira workflow validator that administrators add to any transition.
   - **Monitoring** records what it would block; **Enforcing** blocks.
   - The gate allows a move only when a human approval covers the **current** text (directly, or carried over by a re-check that found nothing new) and its signed record verifies. Anything it cannot verify is refused, with a clear reason in Jira.
   - An approval with conditions keeps the gate closed until a reviewer confirms the conditions by recording *Approve*.
   - Settings shows which workflows really carry the gate.
5. **Re-check.** When the text changes, Article25 checks it again and compares what it detects with what the reviewer approved.
   - If the re-check detects anything new (a data category, a recipient, a transfer, a high-risk criterion, or a more severe outcome), the approval is invalidated and the gate closes.
   - If it detects nothing new, the approval is carried over, and the Record lists the carry-over as an automatic entry after the reviewer's decision. History says which, and why.
   - The comparison covers detected signals only: a changed purpose or retention period, or something both checks missed, is carried over. The README lists this under Limitations.
6. **Record and verify.** Every decision is an Ed25519-signed entry in a hash chain.
   - Administrators verify the whole record and export a signed archive.
   - Anyone can verify the archive offline with one script, against a key fingerprint and site ID pinned outside Jira. This proves the archive was signed with Article25's production key and not changed since. That key is held by the developer, so it does not rule out a record signed by the key holder.
   - After a reinstall, a two-step verified restore rebuilds the record.

### How we built it
- **Forge-native, no egress.**
  - Custom UI (React 18) for the issue panel and the review desk.
  - Resolvers, product triggers, queue consumers and a scheduled reconciler on the Node.js 24 runtime.
  - Forge SQL with 17 additive migrations.
  - A Jira workflow validator that reads one SQL snapshot and checks the signature.
  - Three read-only Jira scopes, and the Forge LLM module.
- **A deterministic core.** The text extraction, rules, review state, gate policy and ledger are pure modules with no Forge imports, unit-tested in depth. The panel's and the desk's gate preview and the gate itself use the same evaluation function, so what they show and what Jira does cannot disagree.
- **Evidence integrity.** Every quotation is verified against the source text. Stored excerpts are 120 characters or fewer, with identifiers such as email addresses and phone numbers replaced by markers. The work-item text itself is never stored or logged.
- **Trust model.**
  - The signing key is an encrypted Forge environment variable. A key found only in the database is never trusted.
  - Keys rotate through signed succession statements.
  - A restore lock keeps the gate closed until a restore completes.
- **AI with hard limits.** A daily check budget and a spending cap per installation are reserved atomically in SQL before each call. Settings shows the spend against the cap. Without a cap, no AI call is made.
- **Quality, all in CI on every pull request:**
  - 411 backend tests;
  - 140 UI tests with axe accessibility checks;
  - 30 real-browser colour-contrast checks against Atlassian's light and dark tokens;
  - lint, a copy lint, a permission-freeze guard and bundle budgets (panel 95.6 KB, desk 116.6 KB gzip).

### Challenges we ran into
- **Uninstalling a Forge app deletes its data.** A record you can trust had to live outside the app: a signed archive, and a restore that verifies every entry before trusting any of it.
- **Time limits versus large restores.** Restores write in small batches within Forge's invocation limits and resume safely, with the gate held closed until they finish.
- **AI that sounds right but isn't.** Every AI finding must quote the text verbatim, and the rules always run as a floor. A signal the model leaves out (including because of a prompt injection in the work item) cannot lower an outcome that the rules alone already rate *Needs information* or higher.
- **AI variance on re-checks.** An AI-assisted re-check of a lightly edited text can name a signal it did not name before. We chose to fail closed: that invalidates the approval and a reviewer looks again. We document it as a limitation rather than tune it away.
- **Honest setup.** Installing an app protects nothing until a workflow transition carries the gate. Getting started had to say *Not protected* truthfully, which meant scanning workflows for the gate.

### Accomplishments that we're proud of
- **Approvals that stop covering work when a re-check finds new privacy signals**, automatically, enforced by a real Jira gate.
- **A record that can be checked outside Jira**: signed, chained, exportable and verifiable offline. Change one rationale in an exported archive and the verifier says NOT VALID.
- **AI that can add evidence but never decide**, with spending limits enforced on the server.
- **Live-tested on the production release, on a new Jira Cloud site** (14 Dec 2026). That run covered:
  - install;
  - the first-run checklist;
  - screening;
  - the gate in Monitoring and Enforcing;
  - review and approval;
  - invalidation and carry-over;
  - separation of duties;
  - the signed record;
  - offline verification, including tamper detection.

  Restore after an uninstall was tested live earlier, in an isolated environment.

### What we learned
- **The hard part of compliance tooling is not detection; it is making the decision stick.** Binding approvals to the exact text made everything else (the gate, invalidation, the record) fall into place.
- **Fail closed, but roll out gently.** Monitoring mode lets a team see what would be blocked before anything is.
- **Say what you don't know.** Labelling every result as AI-assisted or rule-based, and refusing to call a workflow protected without proof, makes the product more trustworthy, not less.
- **Forge's constraints are good design pressure.** No egress, time limits and data deleted on uninstall each pushed us towards a simpler, more verifiable architecture.

### What's next for Article25
- An approved-vendor list and a per-project data inventory, so a new recipient stands out from a known one.
- Checking comments and custom fields, not only the summary and description.
- Per-project gate policies.
- A Marketplace listing.
- A larger, independent evaluation set before any accuracy claim.

## 7. How does your project meet the technology requirement?
```
Article25 is an Atlassian Forge app for Jira on the Node.js 24 runtime, distributed with a Forge Sharing installation link. It uses:
- jira:issuePanel: the "Article25 privacy" panel on every work item;
- jira:globalPage: the review desk (Overview, Inbox, review workspace, Record, Settings);
- jira:workflowValidator: the "Article25 privacy gate", added to any transition in Jira's workflow editor;
- product triggers for work-item and app-lifecycle events, queue consumers, and a scheduled trigger that runs a reconciler every five minutes;
- Forge SQL for all data, with additive migrations;
- the Forge LLM module for optional AI-assisted extraction within a daily budget and a spending cap.
The Jira scopes are read-only (read:jira-work, read:jira-user, read:workflow:jira), it writes nothing to Jira, and it has no external network access.
```

## 8. Built with
```
atlassian-forge, jira, forge-sql, forge-llm, custom-ui, react, javascript, node.js, ed25519, vite, vitest, playwright, axe-core, github-actions
```

## 9. Installation link and instructions
**Installation link:**
```
https://developer.atlassian.com/console/install/a2030a0d-5fd0-4ace-8ff5-7cdbfdba0cd1?signature=AYABeN5GTDqN9d%2Fax8uX77%2FqjW8AAAADAAdhd3Mta21zAEthcm46YXdzOmttczp1cy13ZXN0LTI6NzA5NTg3ODM1MjQzOmtleS83MDVlZDY3MC1mNTdjLTQxYjUtOWY5Yi1lM2YyZGNjMTQ2ZTcAuAECAQB4CxqLTo9l4lqXuFjNim1xJM%2Bp%2F3TVP9xHS2BrU5DRRucBClMAmkR2XTTixmaDNOhQgwAAAH4wfAYJKoZIhvcNAQcGoG8wbQIBADBoBgkqhkiG9w0BBwEwHgYJYIZIAWUDBAEuMBEEDKWp1L1pwUmNJWXE1wIBEIA7deh6jmwG1Bpnw%2FW0FoqN335yhaeojh74uyUfAEw%2BnhBx9oMAW66f7CUVNDNuy0Ojcy%2FQ2Rkqf%2FNEGj4AB2F3cy1rbXMAS2Fybjphd3M6a21zOmV1LXdlc3QtMTo3MDk1ODc4MzUyNDM6a2V5LzQ2MzBjZTZiLTAwYzMtNGRlMi04NzdiLTYyN2UyMDYwZTVjYwC4AQICAHi9bVMAkme4qVQX1fQHo6ePw3H40A7cGfz7yrmSfBWMXgEOs%2FYNpIBoiH%2BWaOMnUn%2FpAAAAfjB8BgkqhkiG9w0BBwagbzBtAgEAMGgGCSqGSIb3DQEHATAeBglghkgBZQMEAS4wEQQMXK4%2BN2I%2BybPba10fAgEQgDufvjbo0ooAvm0ubfLEAQ2gV%2FtWjqhfXyTk5T7idDcc555ab0K0fIs777jeEJgQRmRamu6LL0yhJTxewQAHYXdzLWttcwBLYXJuOmF3czprbXM6dXMtZWFzdC0xOjcwOTU4NzgzNTI0MzprZXkvNmMxMjBiYTAtNGNkNS00OTg1LWI4MmUtNDBhMDQ5NTJjYzU3ALgBAgIAeDYASx0XCjkny4iLV6vz%2BKtEGSGT6kdt0QRpkn6D%2FlVEAcFzClltWnoX5ZsaYb%2FPiAMAAAB%2BMHwGCSqGSIb3DQEHBqBvMG0CAQAwaAYJKoZIhvcNAQcBMB4GCWCGSAFlAwQBLjARBAxtU3lnYDqd%2F0y8X94CARCAO7Df5DeZajecrPIhoaI3wETedIy6HX%2FTgdQZsYivLTvI7D6TWhTtUqprzPZP7Bq4%2Fn1GfQi0kuhLSYXRAgAAAAAMAAAQAAAAAAAAAAAAAAAAAED0CzIXM5oE%2BDfcV67Vj1H%2F%2F%2F%2F%2FAAAAAQAAAAAAAAAAAAAAAQAAADKkNCkBzlQWo5dRMNpz3RvRZfVQgufXWM6znGv0JtqzEMyF%2F48%2BrEPbsgywWKACW0qrxcGhdBTaXsJiJbP5DWQfAE8%3D&product=jira
```

**Instructions (paste):**
```
Install Article25 with the link above, on a Jira Cloud site where you are a site admin. The full guide, about 10 minutes, is https://github.com/Sidd927/codegeist-2026/blob/main/docs/JUDGE_INSTALL.md

1. Install, choose your site, and accept the permissions: three read-only Jira scopes. Article25 has no external network access; its optional AI-assisted checks run on Atlassian's Forge LLM.
2. Create the group article25-reviewers (admin.atlassian.com → Directory → Groups) and add yourself.
3. If you are the only tester, open Apps → Article25 → Settings → Review → Separation of duties and choose Turn off, so you can decide on a work item you reported. The change is audited; turn it back on afterwards.
4. Add the gate to one transition. For a team-managed project: Space settings → Work types → Task → Edit workflow → select the transition into In Progress → Validate details → Article25 privacy gate → Add → Update workflow.
5. Open Apps → Article25 → Settings → Workflow gate. Check that the workflow is listed as Complete, then choose Start enforcing.
6. Create a work item with the test text from the guide. Within about 30 seconds the Article25 privacy panel shows the outcome and quoted findings.
7. Try to move it to In Progress: Jira refuses, with Article25's reason.
8. Open it from Apps → Article25 → Inbox, choose Approve (not Approve with conditions, which keeps the gate closed until the conditions are confirmed), add a rationale and record the decision. Move it again: it is allowed.
9. Move it back to To Do, then add the sentence from the guide that sends email addresses to a vendor: the approval is invalidated and Jira refuses the move to In Progress again.
10. Settings → Decision record and recovery → Verify the whole record, then Download signed archive. The guide shows how to verify it offline.

Every screen and its expected result: https://github.com/Sidd927/codegeist-2026/blob/main/docs/JUDGE_JOURNEY.md
Privacy policy: https://github.com/Sidd927/codegeist-2026/blob/main/docs/privacy-policy.md
```

**Permissions judges will see:**
- `read:jira-work`: read the work-item text to check it, and for the gate;
- `read:jira-user`: reviewer-group membership and names;
- `read:workflow:jira`: show which transitions carry the gate.

The optional AI-assisted checks use Atlassian's Forge LLM (no external network access), within a daily budget and a spending cap. The install screen lists only the three Jira scopes.

## 10. Video demo link
```
https://youtu.be/X1BcYe5Xxeg
```
Public since 14 Dec 2026; 4:23, with English captions and chapters.

## 11. Try-it-out links
- Repository (public): https://github.com/Sidd927/codegeist-2026
- Judge guide: https://github.com/Sidd927/codegeist-2026/blob/main/docs/JUDGE_INSTALL.md
- Demo video: https://youtu.be/X1BcYe5Xxeg

## 12. Image gallery
Upload the nine images in `submission/assets/devpost/` in order: `01-cover.png` to `09-inbox.png`. Use `01-cover.png` as the thumbnail. Captions and sources are in [`submission/assets/devpost/MANIFEST.md`](assets/devpost/MANIFEST.md).

## 13. Honesty notes (keep in mind while editing)
- No claims about users, adoption, certification, compliance or accuracy. Article25 is not legal advice.
- "Article25" is a product name, not a claim of GDPR compliance.
- Data stays in Forge SQL. There is no egress, and work-item text is never stored or logged.
- An AI-assisted re-check can invalidate an approval after a harmless edit (fail closed). Do not claim that harmless edits always keep the approval.
- Carry-over compares detected signals only. Do not claim that every change to a work item needs a new approval.
- The production signing key is held by the developer. Do not claim the record is independent of the developer.
- The film's product scenes are rendered outside Jira, except the live Jira refusal; its verifier scene predates the `--site` requirement.
- Only the summary and description are checked.
- There is no approved-vendor list yet, so recipients are never marked as new or known to a project.
