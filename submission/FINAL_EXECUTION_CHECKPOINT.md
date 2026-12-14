# Final execution checkpoint

The working log for the final release and submission phase. It is updated as each stage completes, so an interrupted session can resume without repeating work.

**Started:** 14 Dec 2026. **Deadline:** 22 Dec 2026, 12:00 PT.

## Baseline (verified 14 Dec 2026, before any change)

| Item | State |
|---|---|
| Local repository | `/Users/siddhant_patil/Projects/codegeist-2026`, remote `origin` = `github.com/Sidd927/codegeist-2026` (public) |
| Branch | `stage-a-evidence-preservation`, at the same commit as `origin/main` (`a356246`, the v1.0.0 merge) |
| Uncommitted work | 76 entries: 58 modified tracked files (+2,600 / −485 lines) and 18 untracked paths (24 files): the Stage A–E hardening. Backed up in `.git/a25-backup-2026-12-14/` (patch and tarball, not tracked) |
| Open PRs | #9 (draft): final privacy policy, waiting for contact email and date |
| Merged PRs | #1–#8, #10. CI on `main` green (run 45262115977) |
| Tags and releases | none |
| Repository metadata | description is the old research-phase text; no topics, no website, no licence |
| Forge CLI | 15.1.0 on Node 24.22.3, signed in as the owner |
| Forge `production` | last deployed 22 Nov 2026 (an early build); **no variables; no installations** |
| Forge `development` | last deployed 23 Nov 2026 (1.0.0); one installation (version 6) on the development site. **Stage A–E has never been deployed** |
| Final film | `article25-film-2026/deliverables/ARTICLE25_CODEGEIST_2026_FINAL.mp4`: 263.4 s (4:23.4), 1920×1080, H.264 30 fps, AAC 48 kHz stereo, 45.7 MB |
| Browser (Chrome) | YouTube Studio signed in; Devpost and Atlassian were signed out (the owner is signing in) |
| Devpost | not yet inspected (signed out) |

## Owner inputs

| Input | Answer | Date |
|---|---|---|
| Privacy contact email | `sidtheone007.hak@gmail.com` | 14 Dec |
| Clean judge-rehearsal site | `article25-judge-2026.atlassian.net`, new, never had Article25. "Do not modify my original development site." | 14 Dec |
| Devpost and Atlassian sign-in in Chrome | done by the owner | 14 Dec |

## Stages

| # | Stage | Status | Evidence |
|---|---|---|---|
| 0 | Inventory and baseline | done | this file |
| 1 | Code, docs and claims audit | done | `submission/FINAL_VERIFICATION_REPORT.md` §3 (claim verification), §5 (security and privacy) |
| 2 | Verification suite | done | `npm run check` exit 0: 411/411 backend, 140/140 UI, 30/30 contrast, budgets (panel 95.6 KB, desk 116.6 KB gzip) |
| 3 | Production config, deploy and rehearsal | done | PR #11 merged; production variables set (key `k9620d032c9c3ef19`, AI 300 a day and USD 5); Sharing link; 13/13 scenarios passed live on the new site (`docs/CLEAN_SITE_REHEARSAL.md` Part 0); fixes in PR #12, merged; `e72e57a` deployed as Forge 2.1.0 |
| 4 | README and judge docs | done, in PR | README rebuilt (20 sections less the video, added once it is public); `docs/DEVELOPMENT.md`; original diagrams `docs/assets/*.svg`; 12 production screenshots |
| 5 | Film review and YouTube | done: public at https://youtu.be/X1BcYe5Xxeg | No material issue in the film. Kit: `submission/video/YOUTUBE_UPLOAD_KIT.md`; thumbnail `submission/assets/youtube-thumbnail.png`. The 45.7 MB file exceeds the browser tool's 10 MB upload limit, so the owner selects it in YouTube Studio |
| 6 | Devpost gallery | done | `submission/assets/devpost/` (9 images, 3000 × 2000) and `MANIFEST.md` |
| 7 | Devpost copy | done | `submission/DEVPOST_FINAL_SUBMISSION.md` (category: Apps for Software Teams; bonus: none) |
| 8 | Devpost form | done up to the owner's fields | The owner joined Codegeist 2026 and solved the CAPTCHAs on 14 Dec. Project 1348486 created (no duplicate). Overview, details (story, tags, links, gallery 01–09 with captions, video) and the non-personal *Additional info* fields saved and checked on the public page. Left for the owner: country, province, organisation, two rating scales, three eligibility statements, the Terms checkbox and Submit (`FINAL_HANDOVER.md`) |
| 9 | Commit, PR, CI, merge, deploy, tag | done | PR #13 merged with CI green (`main` = `90e83cb`); `npm run check` on `main` exit 0; deployed to production as Forge 2.2.0, rehearsal install *Up-to-date*; release `v1.1.0` on `90e83cb` |
| 10 | Judge review and handover | done | Scores 9/8/7/8/8; confirmed findings fixed in README, judge guides, Devpost copy, diagram, gallery and YouTube description (`FINAL_VERIFICATION_REPORT.md` §7); `FINAL_HANDOVER.md` |

## Unresolved issues

- The film has been checked automatically but not yet watched and heard at normal speed by a person. Its product scenes are rendered outside Jira (except the live refusal) and its verifier command predates `--site`; both are disclosed.
- The install page shows the app name in lower case (*article25*). The owner can rename the app in the developer console.
- No licence has been chosen: the README says all rights are reserved until the owner decides.

## Commits and pushes

| PR | Commits | State |
|---|---|---|
| #11 Release 1.1.0 | Stage A–E hardening, privacy policy, production release | merged 13 Dec (UTC) |
| #12 Production rehearsal fixes and judge guide | `e91f76a`, `51fd0d0`, `151cc5a` | merged 13 Dec (UTC), `main` = `e72e57a` |
| #13 Submission: README, diagrams, screenshots, Devpost copy and gallery | `437fab0`, `f4a5482`, `3d70d60`, `d2277cc`, `9bd2265` | merged 14 Dec, `main` = `90e83cb`, tagged `v1.1.0` |
