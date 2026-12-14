# YouTube upload kit: the Codegeist 2026 film

**Published 14 Dec 2026, Public:** https://youtu.be/X1BcYe5Xxeg (title, description, chapters, thumbnail, English captions, tags, language, category, "not made for kids", no paid promotion, and AI use: Yes).

This kit is for the final film. The earlier film (3:59, `build/article25-demo-final.mp4`) is kept unchanged and is not uploaded.

## Files
The film and its captions live in the film project, not in this repository, because they are too large.

| File | Details |
|---|---|
| `article25-film-2026/deliverables/ARTICLE25_CODEGEIST_2026_FINAL.mp4` | The film: 4:23, 1920 × 1080, 30 fps, H.264 + AAC, 45.7 MB |
| `article25-film-2026/deliverables/ARTICLE25_CODEGEIST_2026.en.srt` | English captions, 52 cues |
| `submission/assets/youtube-thumbnail.png` (this repository) | Thumbnail: 1920 × 1080 PNG, 324 KB (YouTube's limit is 2 MB) |

## Title (100 characters or fewer; this one has 77)
```
Article25 — Privacy Review That Actually Enforces the Decision | Codegeist 2026
```

## Description
```
Article25 is a Jira app, built on Atlassian Forge, that makes a privacy review part of the workflow and enforces it.

When a work item describes new processing of personal data, Article25 finds it and quotes the exact words. It then routes the item to a privacy reviewer, and binds the reviewer's approval to that exact text. A Jira workflow gate refuses the transition until an approval covers the current text. If the text changes and the re-check finds new privacy signals, the approval is invalidated and the gate closes again; if it finds nothing new, the approval is carried over. Every decision is signed into a hash chain, and an exported archive can be checked offline.

- Detect: new and changed work items are checked in the background. A versioned rules engine sets the outcome; optional AI-assisted extraction can add evidence, and every quotation is verified against the text.
- Review and decide: an Inbox and a review workspace for a Jira reviewer group, with separation of duties.
- Enforce: a Jira workflow validator on the transitions an admin chooses. Start in Monitoring, then switch to Enforcing.
- Record and verify: Ed25519-signed decisions in a hash chain, a signed archive export, and an offline verifier.

Chapters
0:00 The problem
0:44 Article25
1:01 Detect
1:21 Rules, AI and people
1:35 Jira refuses the transition
1:51 Review
2:04 Decide
2:25 Conditions, then allowed
2:37 Monitoring, then Enforcing
2:54 When the plan changes
3:17 A signed record
3:31 Verify offline
3:45 Built on Forge
4:00 Close

About this video
- All people, vendors, work items and data are synthetic and invented.
- The product scenes show Article25's own interface components rendering its real services on synthetic data, outside Jira. One scene, Jira refusing the transition, is a live capture from the Jira Cloud development site (23 Nov 2026).
- The verifier scene was recorded before version 1.1.0, which also needs --site. The current command is in docs/JUDGE_INSTALL.md in the repository.
- The narration is a synthetic voice (Gemini TTS), the music is AI-generated (Lyria), and the background office footage is AI-generated. The end card says so too.
- Article25 helps teams run their own privacy reviews. It is not legal advice and does not make anyone compliant with any law.

Built for Atlassian Codegeist 2026.
Source code and documentation: https://github.com/Sidd927/codegeist-2026
```

## Settings
| Setting | Value |
|---|---|
| Visibility | **Public**, which the rules require. You can upload as Unlisted first, check it, then switch to Public |
| Audience | "No, it's not made for kids" |
| Category | Science & Technology |
| Tags | Atlassian, Jira, Forge, Codegeist, Codegeist 2026, privacy, privacy review, DPIA, data protection, workflow |
| Language and caption language | English |
| Captions | Upload `ARTICLE25_CODEGEIST_2026.en.srt` (*Subtitles → Add language → English → Upload file → With timing*) |
| Altered or synthetic content | **Yes.** The narration is a synthetic voice and the background footage is generated. Answering Yes is the honest choice |
| Paid promotion | No |
| Licence | Standard YouTube License |
| Comments | Your choice |

## Upload checklist
- [ ] Watch and listen to the whole film once at normal speed. No person has done this yet; the automated QC is in `article25-film-2026/deliverables/QC_REPORT.md`.
- [x] Upload `ARTICLE25_CODEGEIST_2026_FINAL.mp4`. The file is larger than the browser tool's 10 MB upload limit, so you select it in YouTube Studio's file picker.
- [x] Paste the title and description, set the thumbnail and upload the captions.
- [x] Answer the altered or synthetic content question: Yes.
- [ ] Wait for HD processing (1080p available).
- [ ] Open the link signed out, in a private window: it plays, the captions show, and the chapters appear.
- [x] Set it to **Public**.
- [x] Add the URL to Devpost (*Video demo link*), the README (*Demo video*) and `submission/DEVPOST_FINAL_SUBMISSION.md`.
