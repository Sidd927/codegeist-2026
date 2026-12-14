# Devpost gallery: manifest

Nine images for the Devpost image gallery, in upload order. Every image is 3000 × 2000 px (3:2, rendered at 2× from a 1500 × 1000 layout), PNG, under 750 KB.

**Sources.** Each image is made from:
- the real screenshots in `docs/assets/screenshots/` (production release 1.1.0, Jira Cloud test site, synthetic work items, 14 Dec 2026);
- the original diagrams `docs/assets/workflow.svg` and `docs/assets/architecture.svg`;
- real output of `app/scripts/verify-archive.mjs`.

No generated imagery, stock images or AI artwork. The site ID is withheld in the verifier output.

| # | File | Shows | Built from | Caption (paste if Devpost asks) |
|---|---|---|---|---|
| 1 | `01-cover.png` | Name, tagline, the six steps, and the privacy panel | `panel-blocked.png` | Article25: privacy review that actually enforces the decision. |
| 2 | `02-workflow.png` | Detect → Review → Decide → Enforce → Record → Verify, with the re-check loop | `workflow.svg` | Six steps inside Jira. A change to the text sends the work item back for a re-check. |
| 3 | `03-detect-panel.png` | The panel: outcome, key signals, quoted findings, gate state | `panel-blocked.png` | Every finding quotes the words it is based on. |
| 4 | `04-review.png` | Review workspace: text with numbered evidence, and the findings | `review-workspace-text.png`, `review-workspace-findings.png` | Reviewers see the evidence where it appears in the text. |
| 5 | `05-enforce.png` | Jira refusing the transition; Settings in Enforcing with coverage and recent gate checks | `jira-transition-refused.png`, `settings-workflow-gate.png` | Jira itself refuses the transition until a reviewer's approval covers the current text. |
| 6 | `06-invalidation.png` | History: approval invalidated by new signals; approval carried over | `history-invalidated.png`, `history-carried-over.png` | An approval covers the privacy signals a reviewer saw. New signals invalidate it; an edit with nothing new carries it over. |
| 7 | `07-record-verify.png` | Signed decision record; offline verifier: exit 0 on the real archive, exit 1 after one changed rationale | `record.png`, verifier output | A record you can check without Jira. Automatic entries mark approvals carried over or invalidated by a re-check. |
| 8 | `08-architecture.png` | Jira Cloud, Article25 on Forge, the Forge platform, and the offline verifier | `architecture.svg` | Built entirely on Atlassian Forge: three read-only Jira scopes, no egress. |
| 9 | `09-inbox.png` | The reviewer Inbox, with views, counts, separation of duties and concurrency | `inbox.png` | An Inbox for the privacy team. |

**Suggested Devpost thumbnail:** `01-cover.png`.

**YouTube thumbnail:** `../youtube-thumbnail.png`: 1920 × 1080 PNG, 324 KB (YouTube's limit is 2 MB). It is built from `panel-blocked.png`.

**Rebuilding.** The images were rendered with Playwright (Chromium) from HTML layouts that place the files above. To change one, replace the screenshot in `docs/assets/screenshots/` and re-render at 1500 × 1000 CSS px, device scale factor 2.
