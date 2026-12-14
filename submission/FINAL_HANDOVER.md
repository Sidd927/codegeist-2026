# Article25: final handover (Codegeist 2026)

**Date:** 14 Dec 2026. **Deadline:** 22 Dec 2026, 12:00 PT (Devpost shows 23 Dec, 1:30 am IST).

**Read with:**
- [FINAL_VERIFICATION_REPORT.md](FINAL_VERIFICATION_REPORT.md): the evidence, the claim table and the judge review (§7);
- [FINAL_EXECUTION_CHECKPOINT.md](FINAL_EXECUTION_CHECKPOINT.md): the working log;
- [SUBMISSION_CHECKLIST.md](SUBMISSION_CHECKLIST.md): the Devpost fields.

## Verdict
**The product is released, tagged and verified. Every Devpost field that does not need your personal knowledge is filled. The entry is not submitted.** What is left is yours alone.

### On Devpost, *Additional info* (project 1348486)
| Field | What to enter |
|---|---|
| Submitter Country of Residence | Your country |
| If you or any team members reside in Canada, the province | The province, or what the form accepts if you do not live in Canada |
| Organization Name | Your organisation, or what the form accepts for an individual |
| How much did this hackathon help you develop new skills | Your answer |
| How likely are you to use Forge and/or Atlassian products again | Your answer |
| The three eligibility statements | Age of majority; eligible country; not an employee of the Promotion Entities. These are personal declarations: tick them only if each is true |

**Check what I filled for you:**
- *Submitter Type: Individual.* The Devpost team has one member, and the Forge install page names *Siddhant Patil (Individual developer)*.
- *Start date: November 21, 2026* and *New*. The first commit in the repository is dated 21 Nov 2026, after the 27 Oct cut-off.
- *Your experience building with Forge* and *AI tools*: drafted from the project's documented challenges and the film's attribution file. They are written as "we"; reword them in your own voice if you prefer.

### On Devpost, *Submit*
Tick *I, and all of my team members, have read and agree to be bound by the Official Rules and the Devpost Terms of Service*, then **Submit project**. You can still edit until the deadline.

### Before the deadline (recommended)
- Watch the film once at normal speed, with sound. It has been checked frame by frame, but no person has yet watched it straight through.
- Choose a licence if you want others to reuse the code. The README says all rights are reserved.
- Optionally rename the app to *Article25* in the developer console. The install page shows *article25*.

## Code
| Item | State |
|---|---|
| Version | Article25 1.1.0 |
| Checks on `main` (`90e83cb`) | `npm run check` exit 0: 411/411 backend, 140/140 UI, 30/30 contrast, lint, copy lint, permission guard, build, budgets (panel 95.6 KB, desk 116.6 KB gzip) |
| Fixes after the production rehearsal | Inbox finding count; *Key signals* chips; *New to this project* badge (PR #12). *1 workflow checked* pluralisation (PR #13) |
| Known limitations | README *Limitations*; FINAL_VERIFICATION_REPORT §6 |
| Dependencies | 7 moderate `npm audit` advisories through `@forge/manifest`, accepted (report §1) |

## GitHub
| Item | State |
|---|---|
| Repository | https://github.com/Sidd927/codegeist-2026 (public), with description and 10 topics |
| `main` | `90e83cb`: PR #13 merged with CI green (README, diagrams, screenshots, gallery, Devpost copy, judge-review refinements, the pluralisation fix) |
| Release | [`v1.1.0`](https://github.com/Sidd927/codegeist-2026/releases/tag/v1.1.0) on `90e83cb`, the commit deployed to production |
| README | 20 sections, including the demo video and the limitations found in the judge review |
| Licence | **Not chosen** (see above) |

## Deployment
| Item | State |
|---|---|
| Forge production | `90e83cb` deployed as Forge version 2.2.0 on 14 Dec. The rehearsal site's installation is *Up-to-date*. AI on (`claude-haiku-5-5`, 300 checks a day, USD 5 cap) |
| Record key | `k9620d032c9c3ef19`, fingerprint `9620 d032 c9c3 ef19 26b7 4ef9 6a9f c5d6 de98 8fef 5b18 9d76 0ea0 7927 9d15 b821` |
| Install link | Forge Sharing link (README, `docs/JUDGE_INSTALL.md`, Devpost) |
| Rehearsal | 13/13 scenarios passed live on `article25-judge-2026`, a new site. That site is left in Monitoring with separation of duties on |
| Development site | Not changed |

## Media
| Item | State |
|---|---|
| Final film | `article25-film-2026/deliverables/ARTICLE25_CODEGEIST_2026_FINAL.mp4`: 4:23, 1080p, 45.7 MB. The earlier film is kept unchanged |
| YouTube | **Public**: https://youtu.be/X1BcYe5Xxeg. Title, chapters, thumbnail, English captions, AI use disclosed. The description was corrected on 14 Dec to match the judge-review wording and to say which scenes are rendered outside Jira |
| Known film limits | Its product scenes are rendered outside Jira, except the live Jira refusal (23 Nov). Its verifier command predates `--site` and would now exit 3. Both are disclosed in the README and the YouTube description |

## Devpost
| Item | State |
|---|---|
| Project | *Article25*, submission 1348486 in Codegeist 2026, joined by you on 14 Dec. One project; the unrelated *Untitled* draft in your portfolio was not touched |
| Project overview | Name, the 196-character pitch, thumbnail `01-cover.png`: saved |
| Project details | Story, 14 *Built with* tags, two *Try it out* links, nine gallery images in order 01–09 with captions, the YouTube video: saved and checked on the public page |
| Additional info | Saved: submitter type, start date, new project, install link, testing instructions, app ID, technology requirement, category (*Apps for Software Teams*) and reason, Forge experience, AI tools. Bonus prize left empty. **Your fields are listed above** |
| Submitted | **No** |
