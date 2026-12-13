# Article25: privacy data inventory (Stage B)

What Article25 reads, derives, stores, signs, exports and logs, traced through the code on the Stage B branch. It is the source for [`privacy-policy.md`](privacy-policy.md). If the two disagree, the code is right and both documents need fixing.

**Origin of each value:**
- **Jira**: original work-item text or Jira metadata.
- **AI**: written by the Forge LLM model.
- **Rules**: produced by the rule-based extractor or the rules engine.
- **Reviewer** or **Admin**: typed by a person in Article25.
- **System**: generated metadata.

**Redaction** means `core/redact.js`. It replaces structured identifiers with markers:
- `[email]` for email addresses;
- `[phone]` for phone numbers;
- `[card]` for payment-card numbers;
- `[number]` for other numbers of 7 or more digits;
- `[ip]` for IPv4 addresses.

**Kept on purpose**, so evidence stays readable (the full list is in the header of `core/redact.js`):
- dates, and date and year ranges;
- ascending number ranges with an en dash or a spaced dash (not ones written like a phone number);
- a year beside dates, years or 5+ digit numbers;
- short decimals, and comma-grouped counts up to 12 digits;
- dotted version numbers after the word "v" or "version";
- 7–12 digits joined to letters (codes such as `INC0012345`; only that group, so `eth0 192.168.1.10` is still masked).

An identifier deliberately written in one of these shapes is not caught.

**Masked more than needed, on purpose.** Letters glued to digits that run on through spaces, dashes or dots into more digit groups (`x7169377 1687 241h`, `INC60149567 - 260792`) look like one long number and are masked with their digits (`x[number]h`). A code beside a date or a short number stays readable (`INC0012345 2026-12-10`); a long number beside a code is masked and the code is not (`INC0012345 [number]`). A glued phone number is labelled `[phone]`, not `[card]` (`Tel1 [phone] 2x`). The rule is that a real number left visible is the worse mistake.

**How many times the check runs.** A single scan is the first layer. The scan repeats until its output stops changing, at most 8 times. The finished result is scanned again by `sanitizeResult`, again by the review hook before values are copied into a decision, and again on every read path. A single scan is not always enough: in rare layouts of a code beside long digit runs the first scan leaves a group visible and the second masks it, which is why the scan repeats until stable. Scanning a settled result again changed nothing in the tests. That is a tested property on samples, not a proof: the code does not claim that every possible input settles.

It does **not** detect names, postal addresses or other free-form personal data.

## 1. Reading and processing (not stored)
| Data | Origin | Where it goes | Stored? |
|---|---|---|---|
| Summary and description (ADF), read as text by `core/text.js` (including link addresses, @mention display names, status and date text, media alt text, macro fallback text) | Jira | In memory, for screening and the gate. Shown to a viewer who can open the work item in Jira | No |
| The same text, inside `<ITEM>…</ITEM>` | Jira | Forge LLM (`adapters/llm.js`), only when AI checks are on and within the budget and cap | Not by Article25. Atlassian's terms govern Forge LLM |
| Raw AI tool-call output | AI | `schema.js` validation, then `verify.js`. Never logged; discarded after the check | No |
| Reviewer and user display names, group membership | Jira | Permission checks and display | No |
| Workflow configuration | Jira | Settings coverage view | No |
| Queue messages | System | Forge queue: issue ID, sequence number, reason code, migration kind | No content |

## 2. Screening results (`screenings.result`, `screenings.quality`)
| Field | Source | Transformation | Persisted location | Redaction | Privacy treatment |
|---|---|---|---|---|---|
| `findings[].evidence.excerpt` | Jira (span located by an AI or rules quote) | Up to 120 characters of the quoted span | `screenings.result` | **Stage B:** redacted before cutting. Identifiers are found in the whole text, so one that crosses the span edge or the cut is replaced whole. Re-redacted on read, including cut fragments stored by earlier builds | Needed: shows the reviewer why a work item was flagged |
| `findings[].evidence.start/end/source` | System | Offsets into the current text | `screenings.result` | n/a (numbers) | Highlights the text in the viewer's own Jira view |
| `findings[].signal` for `external_sharing` (recipient name) | AI, or rules (known vendor list) | Validated, at most 80 characters | `screenings.result`; copied to `decisions.signal_set` and `detail.added` | **Stage B:** redacted at validation, again in `sanitizeResult`, and on read | Vendor names stay readable. A recipient written as an address becomes `[email]` |
| `findings[].signal` for `international_transfer` (destination) | AI | Validated, at most 80 characters | Same as recipients | **Stage B:** redacted | As above |
| `findings[].signal` for `retention` (period) | AI | Validated, at most 80 characters | `screenings.result` | **Stage B:** redacted | Shown to reviewers |
| `findings[].question` (open question) | AI; the rules use one fixed sentence | Validated, at most 200 characters | `screenings.result` | **Stage B:** redacted | Shown to reviewers |
| `findings[].signal` for other kinds | AI or rules | Enum codes | `screenings.result` | n/a | Codes only |
| `purposes[].description` | AI | Validated, at most 200 characters. Shown only next to a verified excerpt, labelled as AI wording | `screenings.result` | **Stage B:** redacted | Kept because it is shown |
| `purposes[].evidence.excerpt` | Jira | As for findings | `screenings.result` | **Stage B:** redacted before cutting | As for findings |
| `dataSubjects` | AI (up to 8 × 80 characters) | Was copied unchanged | Was in `screenings.result` | **Stage B: no longer stored.** Removed when results are read, so older rows are not shown or copied | Never displayed or used. The structured category codes (`employee`, `children`, …) carry the needed signal |
| `reasons`, `trace`, `criteria`, `outcome`, `changeType`, `truncated`, `unsupported`, versions | Rules / system | Codes, counts, booleans | `screenings.result` | n/a | No free text |
| `quality` | System | Counts and reason codes | `screenings.quality` | n/a | No free text |
| `fp` | System | SHA-256 of the screened text (domain-separated) | `screenings`, `work_items`, `decisions`, `text_migration` | One-way | Detects edits |
| `model`, tokens, timings | System | Numbers and model ID | `screenings` | n/a | |

**Retention:** every screening of a work item, including ones superseded by later edits or pipeline versions, is kept until the work item is deleted (`onIssueDeleted`) or the app is uninstalled. An older design note (`product/DATA_AND_SECURITY_MODEL.md`) proposed purging superseded screenings after 90 days. That purge is **not implemented**; see §7.

## 3. Decisions and the signed record
| Field | Source | Persisted location | Bound by decision ID / signature? | Redaction | Privacy treatment |
|---|---|---|---|---|---|
| `rationale`, `questions` | Reviewer | `decisions` | Decision ID (SHA-256 over every reviewer field) | **Not redacted, deliberately** | Signed human evidence. The form says it is stored, exported, not redacted, and asks reviewers to leave out personal data |
| `conditions` | Reviewer | `decisions`; the signed v3 chain record | Decision ID **and** Ed25519 signature | **Not redacted, deliberately** | As above |
| `decided_by` | System (Atlassian account ID) | `decisions`; chain record | Both | n/a | Accountability |
| `signal_set` (categories, criteria, recipients, transfers, outcome) | Derived from the screening | `decisions` | **Neither** | **Stage B:** redacted when created (`signalSetOf`), including from reused older screenings and carried-over sets | Material-change detection. A redacted value always counts as new, so approvals of items with such recipients are re-reviewed after every edit (fail safe) |
| `detail` (`added`, reason codes, versions) | System, from the re-check | `decisions` | Neither | **Stage B:** `added` comes from redacted values; older rows are redacted when shown | Explains invalidations |
| Screening ID, fingerprint, pipeline version, outcome, timestamps | System | `decisions`; chain | Decision ID | n/a | Evidence binding |
| Chain record (`chain.record`) | System | `chain` | Signed | n/a | Contains conditions and the account ID; never rewritten |
| Carried-over approval (system row `APPROVAL_RECONFIRMED`) | System | `decisions` plus a new chain record | Decision ID and signature | Conditions **copied unchanged** from the approval; `signal_set` copied **redacted** | The reviewer's conditions appear again in each carry-over record |


**Retention:** decisions and chain records are append-only. They are kept for the life of the installation, including after the work item is deleted, and there is no function to delete or edit one.

## 4. Other stored data
| Table | Contents | Personal data | Retention |
|---|---|---|---|
| `work_items` | Issue ID and key, project key, state, outcome, screening ID, fingerprint, counters, error code | Issue key only (not personal) | Until the work item is deleted |
| `assignments` | Assignee and assigner account IDs, times | Account IDs | Life of the installation |
| `settings_events` | Setting, value, admin account ID, **optional free-text note** (at most 300 characters) | Account ID; the note is admin-written and **not redacted** (the field label says so) | Life of the installation; exported; covered by the archive signature, not by chain records |
| `gate_events` | Issue ID, project key, status IDs, verdict, reason, 16-hex content reference | None beyond IDs | 30 days |
| `ledger_events` | Type, admin account ID, outcome, head, digest, counts | Account ID | Life of the installation |
| `recovery_sessions` | Admin account ID, a hash of a one-time token, archive digest, times | Account ID | Kept after expiry (10 minutes) for audit |
| `transfer_chunks` | Archive text during export and restore | Everything in an archive | Purged about an hour later (reconciler, every 5 minutes) |
| `record_keys`, `key_successions`, `checkpoints` | Public keys, signatures | None | Life of the installation |
| `text_migration`, `ai_breaker`, `usage_daily`, `ai_spend` | States, fingerprints, counts, money | None | Life of the installation |

## 5. Exports
- **Signed archive** (`buildArchive`), contents:
  - records and keys;
  - checkpoints;
  - **decision rows as stored** (including `signal_set` and `detail`);
  - assignments;
  - settings events (with notes).
- **New decisions** in an archive carry only redacted derived values.
- **Rows written by earlier builds** are exported unchanged, so the archive matches the database and restores exactly. See §7 for an export-only redaction that was investigated, and why it needs owner approval.
- **Single-decision bundle** (`decisionRecord`): the decision row with `signal_set` and `detail` redacted for display. These fields are not in the decision ID or the record, so the bundle verifies exactly like the stored row.

## 6. Logs
`lib/logger.js` writes only allow-listed fields with safe values:
- numbers;
- numeric issue IDs;
- strings matching `[A-Za-z0-9_.:\-/]{1,64}` (no `@`, spaces or `+`).

**Never logged:**
- work-item text;
- AI prompts and responses;
- excerpts;
- rationales;
- account IDs.

**Stage B change to error messages:** an unexpected error's message is now reduced to at most five plain words taken from the part before its first quote (`errKind`). Any word holding digits, `@`, dots inside it or other symbols is dropped whole, so no part of an email address, number or ID reaches the log. A plain word that happens to be a name could still pass. Driver messages put values in quotes, which are cut. `errno` is taken only from the driver's own error-number field, or from a message that starts "Error NNNN", never from a number elsewhere in the message.

## 7. Historical data written before Stage B (not changed)
Stage B redacts everything it **creates**, and redacts older data whenever it is **read, shown or copied**. It does **not** rewrite rows already in the database. On an installation used before Stage B:

| Data | Older content that may hold identifiers | Shown or copied redacted? |
|---|---|---|
| `screenings.result` | Excerpts cut before redaction (fragments), unredacted recipient, destination, retention, purpose and question text, `dataSubjects` | Yes (presenter, inbox, review hook, decisions) |
| `decisions.signal_set` | Unredacted recipients and transfers | Yes, in record bundles. A carried-over set is redacted. Archives export the row as stored |
| `decisions.detail.added` | Same | Yes, in history and bundles. Archives export as stored |

**Recommended one-off remediation (needs owner approval; not performed):**
- **What changes:** a reconciler job rewrites `screenings.result` with `sanitizeResult`, and `decisions.signal_set` and `detail` with `sanitizeSignalSet` and `sanitizeDecisionDetail`, on existing rows.
- **Decision IDs:** **unchanged.** `decisionIdOf` covers neither `signal_set` nor `detail`, nor any screening content.
- **Signatures and chain:** **still valid.** The v3 record signs decision ID, issue, state, conditions, account and time, not these fields.
- **Archives:** archives exported **before** the remediation stay valid on their own (their digest covers their own content). New exports contain the redacted rows. Restoring an older archive brings the older rows back.
- **Approvals:** stored approvals with an unredacted recipient would compare as redacted afterwards. The next edit therefore invalidates them (fail safe), which happens anyway once the screening is redacted.
- **Reversible?** **No**, unless the database is exported first: redaction discards the original values by design. Take a signed archive export before running it, and keep it according to your own policy.
- **Append-only rule:** `decisions` is append-only by design, with no UPDATE path. The remediation would add the first one, limited to these two derived columns. That is a design change to approve explicitly.

**Alternative investigated in Stage C: redact older rows in EXPORTS only (database unchanged). Not implemented; needs owner approval.** The owner decision stands: no rewrite of database rows, signed records or decision IDs. The question was whether an archive could carry the redacted form (`sanitizeSignalSet`, `sanitizeDecisionDetail`) of older `signal_set` and `detail` values, while the database keeps the original.

*What was checked.* It was run end to end on the in-memory repositories: an older-style approval with an email address in `signal_set`, exported raw and exported redacted, then verified, wiped, restored, re-checked and given a harmless edit. A vendor-name recipient was run as the control.

| Property | Raw export (today) | Export redacted |
|---|---|---|
| Decision IDs, `decisionIdOf` | Unchanged | Unchanged: neither field is an input |
| Ed25519 records, signatures, chain | Unchanged | Unchanged: neither field is in `canonicalV3` |
| Archive signature and digest | Valid | Valid: the digest covers the archive as exported, whatever it contains |
| Offline verifier and restore check | `complete` | `complete` |
| Restore outcome | `restored_verified` | `restored_verified`: the post-check compares the chain, not these fields |
| Gate right after restore and re-check | `ALLOW_APPROVED` | `ALLOW_APPROVED`: same text, so no materiality comparison runs |
| A later harmless edit | Vendor-name recipient: approval carried over (`APPROVAL_RECONFIRMED`). Recipient written as an address: approval invalidated, because the current screening holds `[email]` and a redacted value always counts as new | Same in both cases. A stored value that held an identifier can never equal a current value, because current values are always redacted, and a redacted current value always counts as new. Vendor names are not changed by redaction. Redacting the stored copy therefore changes no materiality outcome (`core/review.js` `materialChange`) |
| Identifier in the archive file | **Yes** | No |
| Restore reproduces the database exactly | Yes | **No**: the restored rows hold the redacted form, and the original values are gone from that restore |

*Assessment.* It is safe for integrity, signatures, decision IDs, recovery and the approval logic, and it is privacy-positive: archive files often travel further than the database. The one real cost is that it **changes what a backup is**. A restore from such an archive is no longer a byte-exact copy of those two derived columns, and the original values exist only in the database they came from. Nothing needed to decide, verify or carry over an approval is lost. `detail.added` is display-only, and history already shows it redacted.

*Proposal, if the owner approves.* Make it explicit, not silent:
1. Add a body field such as `redaction: { decisionDerivedFields: "redacted-at-export" }`. The digest covers it, so it cannot be removed or added afterwards. Older verifiers ignore it; the format version stays 1.
2. The verifier and the restore report print it.
3. Settings says that exports redact older derived fields.
4. No option to export raw: an unredacted copy stays only in the database.

*Regression requirements.*
- Decision IDs and records are byte-identical between a raw and a redacted export of the same database.
- Both verify as `complete` in the app and in the offline CLI (exit 0 with pin and site).
- A redacted archive restores as `restored_verified`, and the gate allows unchanged approved text after the re-check.
- A harmless edit after the restore gives the same decision as from a raw export: carried over for a vendor recipient, invalidated for a recipient written as an address (as in the release notes). An edit that adds a recipient written as an address invalidates.
- No raw identifier appears in the archive. The database row is unchanged after export.
- Archives exported before the change still verify and restore exactly as before.
- Removing the redaction marker invalidates the archive digest.

**Superseded screenings:** purging screenings that no work item points to, and no decision references, would minimise further. It needs care: Stage A's evidence check (`hasCurrentExtraction`) reads them, and so does the reuse of an identical earlier screening when a text edit is reverted. It is recommended for a later stage, with its own tests.
