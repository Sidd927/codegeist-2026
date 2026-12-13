# Article25: Privacy Policy

_Last updated: 14 December 2026_

**Scope.** This policy covers the Article25 app for Atlassian Jira, built on Atlassian Forge and distributed for Atlassian Codegeist 2026 testing and judging. It covers nothing else.

## Who we are
**The developer.** Article25 is built by an individual developer, Siddhant Patil. It is not offered by a company, and it comes with no service-level commitment.

**Contact for privacy questions and deletion requests:** sidtheone007.hak@gmail.com. Please don't send personal data through public issue trackers.

**What the name means.** "Article25" is a product name. It is **not** a statement that the app, or anyone who uses it, complies with GDPR Article 25 or any other law. We hold no security or privacy certifications, and this policy makes no statement about anyone's legal role under any data-protection law.

## What the app does
Article25 runs entirely on Atlassian's Forge platform, hosted by Atlassian. It:
- reads the text of new and changed Jira work items, in the projects an administrator has in scope, to look for planned processing of personal data;
- lets members of a Jira group (the reviewer group) record privacy decisions;
- can block workflow transitions that a Jira administrator has chosen to protect, until a reviewer has approved the current text;
- keeps a signed record of decisions that administrators can export and verify.

**Article25 writes nothing to Jira.** Its permissions are read-only:
- `read:jira-work`;
- `read:jira-user`;
- `read:workflow:jira`.

## What Article25 reads
- **The work item's summary and description**, as text. This includes:
  - link addresses;
  - the display names in @mentions;
  - status and date text;
  - image alternative text;
  - macro fallback text.

  Article25 cannot read images, attached files or macro settings. It reports that they are present.
- The work item's key, project, reporter and assignee (for separation of duties), status and type.
- Group membership and display names of users, to check permissions and show names.
- Workflow configuration, to show which transitions carry the gate.

**None of this is stored**, except as described below.

## Data the app stores
| Data | Source | Kept? | Why |
|---|---|---|---|
| Work-item summary and description | Jira | **Not stored.** Read in memory for each check | Screening |
| Work-item tracking: work-item ID and key, project key, processing state and outcome | Jira / derived | Yes, until the work item is deleted | Know what to check and show its state |
| Screening results: outcome, rule explanations, a one-way content fingerprint (SHA-256), versions; and findings with **short excerpts (120 characters or fewer)** of the text that triggered them, with structured identifiers removed (see below) | Derived from the text, by rules and, when on, AI | Yes, until the work item is deleted. Earlier results for the same work item are kept too | Explain why a work item was flagged; detect later edits |
| AI-written wording in screening results: recipient and destination names, retention periods, purpose descriptions and open questions, with structured identifiers removed | AI (when on) | As above | Shown to reviewers next to the verified excerpt, labelled as AI wording |
| Review decisions: work-item ID, decision, the reviewer's rationale, conditions or questions, the **reviewer's Atlassian account ID**, timestamps, the fingerprint of the reviewed text, and the privacy signals the decision covered (data-category codes, risk criteria, recipient and destination names with structured identifiers removed) | Reviewers / derived | Yes | Accountability; workflow protection |
| Reviewer assignments: the assignee's and assigner's account IDs, timestamps | Reviewers | Yes | Routing |
| Signed decision records: decision ID, work-item ID, decision, conditions, the reviewer's account ID, timestamps, signature and chain hash | Derived | Yes | Tamper-evident history |
| Audited settings changes: the administrator's account ID, value, optional note, timestamp | Administrators | Yes | Accountability |
| Workflow-gate checks: work-item ID, project key, transition status IDs, result, reason code, a short content reference (16 hex characters of the fingerprint) | Derived | **30 days** | Show what the gate did |
| Record activity (export, verify, restore, adopting a previous signing key) and restore sessions: the administrator's account ID, result, archive digest, a hash of the one-time restore token | Derived | Yes | Accountability |
| Usage counters: per day, the number of checks, AI calls, rule-based checks and tokens; the installation's total AI spend | Derived | Yes | Enforce the daily AI budget and the spending cap. **No text and no account IDs** |
| Background re-check progress after an update: work-item IDs, fingerprints, states, counters | Derived | Yes | Finish re-checks after an update. **No text** |
| Archive transfers in progress | Administrators | **About 1 hour** | Chunked export and restore |

## What Article25 removes, and what it cannot
**Structured identifiers are removed before anything derived from the text, or written by the AI, is stored or shown.** Article25 replaces them with markers. The markers are `[email]`, `[phone]`, `[card]` (payment-card numbers), `[number]` (other numbers of 7 or more digits) and `[ip]` (IPv4 addresses). To keep evidence readable, some number forms are kept on purpose: dates; date, year and number ranges; a year written next to other numbers; version numbers after the word "version" or "v"; short decimals; counts written with commas; and codes where the digits are joined to letters (such as a ticket ID). This covers:
- excerpts;
- recipient and destination names;
- retention periods;
- purpose descriptions;
- open questions;
- the signals stored with decisions.

The identifier is found in the full text first, so it is removed whole even where an excerpt is cut. The check runs more than once: when the text is first processed, again on the finished result, again before anything is copied into a decision, and again whenever a result is shown. Results stored by earlier versions of the app are cleaned the same way whenever they are shown, or copied into a new decision.

The check can err on the side of hiding. When a number sits right next to letters, a date or a year, Article25 may hide more than the identifier (for example a ticket-style code that runs on into further digit groups), because leaving a real number visible is the worse mistake.

**Article25 does not detect names, postal addresses, or other personal data written in ordinary words.** This includes the display names in @mentions. An excerpt, an AI-written description or a reviewer's text can therefore still contain such data. Article25 does not claim to anonymise anything. Reviewers see excerpts only for work items they can open in Jira.

**Not redacted, deliberately:**
- Reviewers' **rationales, conditions and questions** are stored exactly as written.
  - They are part of the permanent decision record.
  - Each decision's ID is a hash over them, and the signed record contains the conditions.
  - When an approval is carried over to edited text, its conditions are copied into the new record.
  - The decision form says they are stored, exported and not redacted, and asks reviewers to leave out personal data.
- Administrators' **settings notes** are stored exactly as written in the audited settings history and included in exports. The note field says so.
- Article25 has **no function to delete or edit an individual decision**. Decision records are append-only, so tampering can be detected.

**Not kept:** the list of "data subjects" the AI may describe (for example "shoppers") is discarded. The structured data-category codes carry that signal.

**Data stored by earlier versions.** An installation used before this version may hold screening results and decision signals with identifiers in them. Article25 cleans them whenever it shows them, or copies them into a new decision, but does not rewrite them.
- Older **screening results** are removed when their work item is deleted, or by uninstalling.
- Older **decision signals** stay in the decision history until the app is uninstalled, as all decisions do.
- **Signed archives** contain the decision history as stored, so an archive can include such older signals, and a restore brings them back.

## Where data is stored
**In the app's storage.** All stored data is in **Forge SQL storage for your installation**, hosted by Atlassian. Nothing is stored on your Jira site, in Confluence, or on any server operated by the developer.
- The app has **no external network access**: the manifest declares no egress.
- Atlassian processes data as the platform provider under its own terms: https://www.atlassian.com/legal/privacy-policy.
- We make **no claim about data residency**. Where your data is hosted is determined by Atlassian's platform, not by Article25.

**In operational logs.** Logs are kept by Atlassian. The developer can see them in Atlassian's developer console when Atlassian's platform allows log access for your site.
- Article25 writes only an allow-listed set of fields: event names, error codes, durations, numeric work-item IDs, outcome codes and counts.
- **It never logs** work-item text, excerpts, AI prompts or responses, rationales or account IDs.
- For unexpected errors, it logs only the error's class and code, the database error number, and up to five plain words from its message, taken before any quoted value.
  - Words containing digits, at signs or other symbols are left out, so email addresses, numbers and IDs are not logged.
  - A plain word, such as a name written in the message, is not detected.

## AI processing
**In the published build, AI-assisted checks are on, within limits set by the developer:** a daily number of AI checks and a total spending cap per installation, both enforced on the server. If AI is unavailable, over its daily budget or over the cap, screening falls back to deterministic rules only, and the result says so. The limits are **300 AI-assisted checks a day** and **USD 5 of AI usage in total per installation**. Administrators see spend against the cap in Settings.

**When AI-assisted checks run:**
- the work item's summary and description, as Article25 reads them (see *What Article25 reads*), are sent to **Atlassian's Forge LLM service**, which runs within Atlassian's platform, to extract possible privacy signals. **The text sent is not redacted:** the check needs the original text to quote it;
- every signal must quote the text verbatim, or it is discarded;
- a rules engine, not the AI, sets the outcome;
- what the AI writes is stored only as described above, with structured identifiers removed;
- that processing is governed by Atlassian's own terms and documentation for the Forge platform and Forge LLM (https://developer.atlassian.com/platform/forge/manifest-reference/modules/llm/). We make no statement about it beyond what Atlassian publishes;
- each result shows whether it came from AI-assisted or rule-based checks.

## Retention and deletion
- **While installed:** decisions, assignments and signed records are kept for the life of the installation, for accountability. This includes decisions about work items that are later deleted.
- **Deleted work items:** their screening data is removed, including earlier results.
- **Workflow-gate checks:** removed after 30 days.
- **Archive transfers:** removed about 1 hour after they start.
- **Uninstalling Article25 deletes all of its stored data.** We verified this on a test installation.
- **Signed archives** that an administrator downloads are files you control. They contain:
  - decisions, with rationales, conditions, questions and the signals they covered;
  - reviewers' and administrators' account IDs;
  - assignments;
  - settings notes.

  Store and delete them according to your own policies.
- **The record signing key** belongs to the app's Forge environment, held by the developer. It contains no personal data. It lets a restored archive verify after a reinstall.

## Security
**Access:**
- Only Jira administrators can open Settings, change the gate mode or separation of duties, export, verify or restore the record. This is checked on the server for every request.
- Only members of the configured reviewer group can record decisions, also checked on the server. Separation of duties (on by default) stops people from deciding on work items they reported or are assigned to.

**Integrity:**
- Decisions are signed (Ed25519) and chained. Edits, deletions, reordering and replays are detectable.
- Restoring an **older**, genuine archive after an uninstall cannot be detected. Every restored approval is re-checked against the current text of its work item.

**Limits:**
- **The gate fails closed** when enforcing. If Article25 cannot verify an approval, protected transitions are blocked. Transitions that an administrator has not protected are not controlled by Article25.
- **Screening is assistive.** It can miss processing of personal data, or flag it wrongly. It does not replace a privacy professional's judgement.
- **Identifier removal is pattern-based and not guaranteed to find everything.** It finds the formats listed above, and it is tested on samples, not proven for every possible input. It can miss an identifier written in an unusual way (for example spelled out in words, split across lines, or written to look like a date, a range or a version number), and it can mask a number that was not personal (for example a long reference number).

## Your choices
Site administrators can:
- choose which workflow transitions carry the gate, and switch between Monitoring and Enforcing;
- switch separation of duties off or on (audited);
- export, verify and restore the decision record;
- uninstall the app at any time.

For questions about this policy, or about data about you, use the contact above.
- Data held by Article25 sits in your site's installation. Article25 has no function that lets the developer read or delete it, and no function to delete an individual decision.
- Your site administrator can remove all of it by uninstalling the app.

## Changes
We will update this page and its date if the app's data handling changes.
