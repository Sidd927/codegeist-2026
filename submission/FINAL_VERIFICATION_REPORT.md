# Final verification report (release 1.1.0, 14 Dec 2026)

**Scope:**
- the code on `main`;
- the Forge production release;
- the production rehearsal on a new Jira Cloud site;
- the claims made in the README, the judge guides, the film and the Devpost copy.

The report for 1.0.0 (23 Nov 2026) is in the git history of this file.

**Status labels used below:**

| Label | Meaning |
|---|---|
| Passed live | Done by hand, in Jira, with synthetic data. "Production" means the production release on the new site `article25-judge-2026` (14 Dec). Earlier live runs were on the development site or in an isolated environment (23 Nov) |
| Passed automatically | Covered by the automated tests only |
| Simulated only | Shown in a local browser or in the film from real components and services, not in Jira |
| Not tested | Not exercised |
| Blocked | Could not be exercised |

## 1. Build and checks
| Check | Result |
|---|---|
| `npm run check` (Node 24, 14 Dec, branch `release/v1.1.0-submission`) | Exit 0 |
| Lint, copy lint, permission-freeze guard (3 scopes, 9 module types) | Passed |
| Backend tests (`node:test`) | 411 / 411 |
| UI tests (Vitest, Testing Library, axe) | 140 / 140 |
| Real-browser colour contrast (Chromium, Atlassian light and dark tokens) | 30 / 30 |
| Bundles (gzip, all files) | Panel 95.6 KB (budget 200 KB); desk 116.6 KB (budget 400 KB) |
| CI (GitHub Actions) | Runs the same `npm run check` on every pull request and every push to `main`. PRs #11, #12 and #13 were green before merging. `npm run check` on `main` at `90e83cb`: exit 0 |
| `npm audit` | 7 moderate advisories, all reached only through `@forge/manifest` (via `cheerio`/`css-what`, `glob` and `minimatch`). These are manifest-parsing and file-matching libraries that are never given user input. `npm audit fix` would change Forge's own dependency tree, so it was not applied. **Accepted risk**, to be re-checked when Forge publishes updates |

## 2. Production release
| Item | State |
|---|---|
| Forge environment | `production`, deployed from `main` at `90e83cb` (Forge version 2.2.0, 14 Dec 2026; the rehearsal ran on `e72e57a`, version 2.1.0). The install on the rehearsal site is up to date. Release `v1.1.0` is tagged on `90e83cb` |
| Distribution | Forge Sharing link (in the README, `docs/JUDGE_INSTALL.md` and the Devpost copy). It installs into production only |
| Record signing | Production key `k9620d032c9c3ef19`, fingerprint `9620 d032 c9c3 ef19 26b7 4ef9 6a9f c5d6 de98 8fef 5b18 9d76 0ea0 7927 9d15 b821`. The private key is an encrypted Forge variable; it was never printed or committed |
| AI | On, model `claude-haiku-5-5`, 300 checks a day and a USD 5 spending cap per installation |
| Privacy policy | `docs/privacy-policy.md` on `main`, contact `sidtheone007.hak@gmail.com` (given by the owner) |
| Development site | Not changed during this release |

## 3. Claim verification
Every product claim used in the README, the judge guides, the film or the Devpost copy is listed here.

| Proposed claim | Implementation evidence | Test or demonstration evidence | Allowed in submission? |
|---|---|---|---|
| New and edited work items are checked in the background | `manifest.yml` triggers (created, updated) → `a25-screening` queue → consumer; `core/screening-text.js` (summary and description) | Backend tests; passed live (production, scenario d) | **Yes** |
| Every finding quotes the exact words; AI quotations are verified against the text | `core/evidence.js`, `verifySignals` in `core/analyse.js` | Tests; passed live: *every quotation verified against the text* | **Yes** |
| A versioned rules engine sets the outcome; the AI cannot remove what the rules found or lower an outcome of *Needs information* or higher | `core/rules.js` (rules `r1.1.0`); `core/analyse.js` `mergeFloor` and `boundByFloor` (`FLOOR_BOUND_FROM = NEEDS_INFO`) | Pipeline tests; passed live: *R-SENS-2 … Rules r1.1.0* | **Yes, as worded here.** Below *Needs information* the AI's change type can move *Known processing* to *No concern found* (`R-NEUTRAL`), so "the AI can never lower an outcome" is **No** |
| Every approval starts with a named reviewer; Article25 only carries an approval over or invalidates it | `review.js` (human decisions need a reviewer); system entries are only `APPROVAL_INVALIDATED` or `APPROVAL_RECONFIRMED` | Tests; passed live. The Record lists a carry-over as *Approved*, decided by *Article25 (automatic)* | **Yes, as worded here.** "Nothing is approved automatically" is **No** without that explanation |
| The decision is bound to the exact text the reviewer saw | Content fingerprint in the decision ID; stale and concurrent decisions refused | Tests; passed live (decision shows *Content c6972f7e*) | **Yes** |
| Separation of duties, on by default, audited | `review.js` `SOD_BLOCKED`; settings events | Tests; passed live (scenarios g, h, m) | **Yes** |
| Jira refuses a protected transition until an approval covers the current text (directly or carried over); approval with conditions keeps it closed until a reviewer records *Approve* | `jira:workflowValidator` → `core/gate.js` `evaluateGate` (`ALLOW_APPROVED`, `ALLOW_APPROVED_CARRIED`, `CONDITIONS_OUTSTANDING`) | Tests; passed live (production, scenarios f, h, i, j) | **Yes** |
| Monitoring records what it would block; Enforcing blocks | `core/gate.js` `applyMode` | Tests; passed live (production, scenarios e, f) | **Yes** |
| New privacy signals invalidate the approval and close the gate | `recheckVerdict`: anything added, or a more severe outcome | Tests; passed live (production, scenario i) | **Yes** |
| A re-check that finds nothing new carries the approval over | `recheckVerdict` → *Approval carried over* | Tests; passed live (production, scenario j, second work item: *the visitor's* → *each visitor's*) | **Yes, with the AI-variance caveat** |
| An approval covers one version of the text; any change needs a new approval | – | False: `materialChange` compares categories, criteria, recipients, transfers and the outcome only. A changed purpose, retention period or safeguard, or a signal both checks miss, is carried over | **No.** Listed as a limitation |
| A harmless edit always keeps the approval | – | Contradicted live: two small edits on the test text were invalidated by AI-assisted re-checks | **No** |
| Ed25519-signed decisions in a hash chain; whole-record verification | `core/ledger.js`, `core/chain-core.js` | Tests; passed live (*8 signed records … verified*) | **Yes** |
| Anyone can verify an exported archive offline; one change fails it | `app/scripts/verify-archive.mjs` | Passed live on the production archive: exit 0; changed rationale exit 1; wrong site exit 1; no pin exit 3. Re-run from a fresh clone with no `npm install`: exit 0 | **Yes** |
| The record does not depend on trusting the developer | – | False: the developer holds the production signing key | **No.** Say "can be checked outside Jira"; the key holder is listed as a limitation |
| Restore after a reinstall | Two-step verified restore; restore lock | Tests; passed live in an isolated environment (23 Nov) | **Yes**, as "tested in an isolated environment" |
| Key rotation with signed successions | `core/ledger.js` | Passed automatically | **Yes, as implementation only** (not as "tested live") |
| AI within a daily budget and a spending cap, reserved atomically | `usage` and `spend` repositories (conditional SQL updates) | Concurrency tests (20 parallel against the cap, 12 against the budget); passed live: *$0.02 of $5.00 used* | **Yes** |
| Three read-only Jira scopes, no egress, nothing written to Jira | `manifest.yml`; permission-freeze guard | CI guard; install page lists three read-only permissions | **Yes** |
| Work-item text is never stored or logged; excerpts of 120 characters or fewer with identifiers replaced | `db/schema.js`; `core/redact.js`; logger allow-list | Tests; `docs/privacy-data-inventory.md` | **Yes** ("pattern-based"; names and postal addresses are not detected) |
| Accessible UI | axe checks in light and dark themes; focus ring; reflow at 320, 390 and 1280 px | 140 UI tests; 30 contrast tests | **Yes**, as "checked with axe", not as certified |
| Works in team-managed and company-managed projects | `analyseCoverage` handles both | Team-managed passed live in production; company-managed passed live on the development site (23 Nov) | **Yes** |
| GDPR compliance, legal advice, zero risk, perfect detection, accuracy figures | – | – | **No** |
| The AI decides approvals | – | False by design | **No** |
| Protection across every Jira workflow | The gate protects only the transitions an admin adds it to | – | **No** |
| An approval stays valid after the approved text changes | – | False by design: it holds only if a re-check finds nothing new | **No** |
| Released to Forge production and validated on a new Jira Cloud site | Section 2 | `docs/CLEAN_SITE_REHEARSAL.md` Part 0 | **Yes** |
| Marketplace, Rovo, MCP or Teamwork Graph | None used | – | **No** |

## 4. Live vs automated, by area
| Area | Status |
|---|---|
| The 13-step judge journey (install, Get started, gate set-up, screening, Monitoring, Enforcing, separation of duties, approval, invalidation, carry-over, record, verification, offline check) | **Passed live** (production, 14 Dec) |
| AI-assisted screening and the spending line | **Passed live** (production) |
| AI limits under concurrency; daily budget exhausted; cap reached; fallback labels | **Passed automatically** |
| Uninstall → reinstall → restore → verify → re-check | **Passed live** in an isolated environment (23 Nov); passed automatically |
| Killed and large restores; key rotation and loss | **Passed automatically** |
| Company-managed workflows | **Passed live** (development site, 23 Nov) |
| The film's product scenes | **Simulated only**: real components and services with synthetic data, rendered outside Jira, plus one live Jira capture (development site, 23 Nov). Its verifier scene predates the `--site` requirement; that command now exits 3 |
| A second human reviewer; a site run by someone other than the developer; load during judging | **Not tested** |
| Nothing | **Blocked** |

## 5. Security and privacy review
| Area | Finding | Status |
|---|---|---|
| Resolver authorisation | Admin resolvers call `requireAdmin()` server-side and fail closed. Reviewer resolvers check the reviewer group. The actor always comes from the Forge context | Passed |
| As-user access | The workspace, panel and Inbox read Jira as the user before showing stored data | Passed |
| SQL | Every value is parameterised. The only dynamic parts are integer limits, placeholder lists and constant names | Passed |
| Rendering | No `dangerouslySetInnerHTML`, `innerHTML`, `eval` or `new Function` in app code | Passed |
| Egress | None declared; the CI guard enforces it | Passed |
| Secrets | No keys, tokens or site IDs in the repository. The outgoing diff of every PR was scanned before push. The install link is public by design | Passed |
| Logs | Content-free (allow-listed fields only) | Passed |
| Prompt injection | The work-item text is data; the output must be a schema-valid tool call; the rules floor still applies | Passed |
| Dependencies | See `npm audit` in section 1 | Accepted risk |
| Privacy policy vs code | Data rows and retention periods match the schema: gate checks purged after 30 days, transfer chunks after 1 hour, screenings removed with the work item | Passed |

## 6. Known limitations
These are listed in the README:
- Carry-over compares detected signals only.
- AI-assisted re-checks can vary.
- Only the summary and description are checked.
- Redaction is pattern-based.
- There is no approved-vendor list or inventory editor.
- One record key signs each environment, and the developer holds it.
- English only, Jira Cloud only.
- Article25 is not legal advice.

## 7. Independent judge review and refinement (14 Dec 2026)
A separate reviewer with read-only access to the repository scored the submission against the five Codegeist criteria, then checked its claims against the code.

| Criterion | Score (out of 10) |
|---|---|
| Technological implementation | 9 |
| Design | 8 |
| Potential impact | 7 |
| Innovation / idea | 8 |
| Presentation | 8 |

Findings confirmed in the code, and what changed:

| Finding | Evidence | Change |
|---|---|---|
| "An approval covers one content fingerprint" contradicts carry-over | `core/review.js` `materialChange`, `recheckVerdict` | README, Devpost copy and gallery 06 now say the approval covers the privacy signals the reviewer saw. A new Limitations bullet says carry-over compares detected signals only |
| The gate wording ignored carry-over and approval with conditions | `core/gate.js` `ALLOW_APPROVED_CARRIED`, `CONDITIONS_OUTSTANDING` | README, Devpost copy and gallery 05 name both |
| "Nobody and nothing approves automatically" while the Record shows *Approved · Article25 (automatic)* | `services/review.js` writes `APPROVAL_RECONFIRMED`; `Register.jsx` labels it *Approved* | README explains the automatic entries; gallery 07 caption added |
| "The AI cannot lower the outcome" is too strong | `core/analyse.js` `FLOOR_BOUND_FROM`; `core/rules.js` `R-NEUTRAL` | Reworded to "cannot lower an outcome of *Needs information* or higher" |
| "A record you don't have to trust us for" | The developer holds the production key | Now "a record that can be checked outside Jira"; key holder added to Limitations |
| `workflow.svg`: "Nothing can be edited" | Edits are detected, not prevented | Now "Edits are detected" |
| README step 1: Fernwick is found only with AI on | Rule-based extraction has no vendor list | Reworded |
| The film's verifier command now exits 3; its product scenes are rendered outside Jira | `verify-archive.mjs` needs `--site` | README demo-video note says both |
| JUDGE_INSTALL: step 4 offered *Approve with conditions*, then expected the move to be allowed; step 6 started from *In Progress*; §4 pinned the fingerprint from Settings; no clone command; carry-over had no exact text | Gate reasons above; rehearsal | Plain *Approve*; move back to *To Do*; the published fingerprint, `git clone`, the Node warning; the exact rehearsal text (KAN-2) |
| The Devpost instructions omitted separation of duties and listed Forge LLM as a permission | Install page lists three scopes | Fixed |

Also checked and **not** an issue: the AI-assisted merge does not drop rule-found transfers, because the rule-based extractor does not detect transfers at all (`core/extraction/fallback.js`).
