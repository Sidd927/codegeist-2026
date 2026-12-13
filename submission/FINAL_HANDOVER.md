# Article25: final handover (Codegeist 2026)

**Date:** 14 Dec 2026. **Deadline:** 22 Dec 2026, 12:00 PT (Devpost shows 23 Dec, 1:30 am IST).

**Read with:**
- [FINAL_VERIFICATION_REPORT.md](FINAL_VERIFICATION_REPORT.md): the evidence and the claim table;
- [FINAL_EXECUTION_CHECKPOINT.md](FINAL_EXECUTION_CHECKPOINT.md): the working log;
- [SUBMISSION_CHECKLIST.md](SUBMISSION_CHECKLIST.md): the Devpost fields.

## Verdict
**The product is released and verified. The submission needs three things only you can do:**
1. **Devpost: join Codegeist 2026.** Joining means accepting the rules and the eligibility terms, which is your personal attestation. Every field is then ready to fill from [DEVPOST_FINAL_SUBMISSION.md](DEVPOST_FINAL_SUBMISSION.md).
2. **YouTube: watch the final film once, then select it in YouTube Studio.** The file is 45.7 MB, above the browser tool's 10 MB upload limit, and no person has yet watched it at normal speed. The title, description, chapters, thumbnail, captions and settings are ready in [video/YOUTUBE_UPLOAD_KIT.md](video/YOUTUBE_UPLOAD_KIT.md).
3. **Devpost: the final attestations and Submit.** These are the originality and ownership statements and the submit button.

## Code
| Item | State |
|---|---|
| Version | Article25 1.1.0 |
| Checks | `npm run check` exit 0: 411/411 backend, 140/140 UI, 30/30 contrast, lint, copy lint, permission guard, build, budgets |
| Fixes from the production rehearsal | Inbox finding count; *Key signals* chips; *New to this project* badge (PR #12). *1 workflow checked* pluralisation (this release branch) |
| Known limitations | README *Limitations*; FINAL_VERIFICATION_REPORT §6 |
| Dependencies | 7 moderate `npm audit` advisories through `@forge/manifest`, accepted (report §1) |

## GitHub
| Item | State |
|---|---|
| Repository | https://github.com/Sidd927/codegeist-2026 (public) |
| `main` | `e72e57a` (PR #12). The submission branch `release/v1.1.0-submission` adds the README, diagrams, screenshots, gallery, Devpost copy and the pluralisation fix |
| README | 20 sections, including the demo video |
| Licence | **Not chosen.** The README says all rights are reserved and gives the contact email. Choose one (for example MIT or Apache-2.0) if you want others to reuse the code |
| Release tag | `v1.1.0`, created only after the submission branch is merged and verified on `main` |

## Deployment
| Item | State |
|---|---|
| Forge production | Deployed from `main`; AI on (`claude-haiku-5-5`, 300 checks a day, USD 5 cap) |
| Record key | `k9620d032c9c3ef19`, fingerprint `9620 d032 c9c3 ef19 26b7 4ef9 6a9f c5d6 de98 8fef 5b18 9d76 0ea0 7927 9d15 b821` |
| Install link | Forge Sharing link (README, `docs/JUDGE_INSTALL.md`, Devpost §9) |
| Rehearsal | 13/13 scenarios passed live on `article25-judge-2026`, a new site. That site is left in Monitoring with separation of duties on |
| Development site | Not changed |
| App name | The install page shows *article25* in lower case. You can rename the app to *Article25* in the developer console (*Distribution* or *App details*) |

## Media
| Item | State |
|---|---|
| Final film | `article25-film-2026/deliverables/ARTICLE25_CODEGEIST_2026_FINAL.mp4`: 4:23, 1080p, 45.7 MB. Reviewed: no material issue, so it was not redesigned. The earlier film is kept unchanged |
| Captions | `ARTICLE25_CODEGEIST_2026.en.srt`, 52 cues |
| Thumbnail | `submission/assets/youtube-thumbnail.png`, 1920 × 1080 |
| Disclosures | Synthetic voice, generated music and background footage; invented names and data. On the end card and in the description |
| YouTube | **Public** since 14 Dec: https://youtu.be/X1BcYe5Xxeg (title, description, chapters, thumbnail, English captions; AI use disclosed) |

## Devpost
| Item | State |
|---|---|
| Account | Signed in. Not yet joined to Codegeist 2026. No Article25 project exists, so creating one is not a duplicate |
| Copy | Every field in `DEVPOST_FINAL_SUBMISSION.md` |
| Category | Apps for Software Teams (reasoning in §3) |
| Bonus prizes | None |
| Gallery | Nine images in `submission/assets/devpost/`, with `MANIFEST.md` |
| Submitted | **No** |
