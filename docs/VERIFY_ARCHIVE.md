# Verifying an Article25 archive offline

An Article25 archive is the signed export from *Settings → Decision record and recovery → Download signed archive*. `app/scripts/verify-archive.mjs` checks one without Jira, Forge, network access, credentials or any secret.

## What you need
Write these two values down when you set Article25 up, and keep them somewhere outside Jira:
- the **fingerprint** of the record key;
- the **site ID**.

Both are under *Settings → Decision record and recovery → Signing*. You also need a copy of the repository and Node.js 20.19 or later in the 20 line, or 22.7 or later (tested with Node 24). Older versions cannot load the app's shared modules and fail with a syntax error.

## Command
From the repository root:
```bash
node app/scripts/verify-archive.mjs article25-record-<date>-seq<N>.json \
  --fingerprint "<fingerprint from Settings>" \
  --site <site ID from Settings>
```
- The fingerprint may be typed with or without its spaces or colons, in any case.
- A byte-order mark at the start of the file (some editors add one) is ignored.
- Options can come in any order, as `--option value` or `--option=value`.
- `--legacy-key-env VAR` reads the legacy HMAC key from environment variable `VAR`. It is only needed for records made before Ed25519 signing that no signed checkpoint covers.
- Node may first print a `MODULE_TYPELESS_PACKAGE_JSON` warning about `app/src/core/ledger.js`. It is harmless and does not change the result; add `--no-warnings` after `node` to hide it.

## Exit codes
Use the exit code to decide whether an archive is verified. **Only 0 means verified.**

Every run prints exactly one line that starts with `RESULT:`. Only the verifier writes that line. An archive cannot add a line of its own, and it cannot make the words of a result appear at the start of a screen row:
- Before anything is printed, every field the verifier prints or names is checked against the exact form Article25 writes. Examples: work-item IDs are 1 to 20 digits, key IDs are `k` and 16 hexadecimal digits, timestamps are ISO 8601 UTC, and the site ID is 1 to 64 characters from `A–Z a–z 0–9 . _ : -` that do not include the letter sequences `result`, `valid`, `verif` or `complete` in any case (Atlassian cloud IDs are UUIDs, so they never do; the same rule applies to `--site`). On a terminal narrower than about 78 columns, a site ID that spells such a word with look-alike characters (`RE5ULT`) can still start a row, so always read the verdict from the last `RESULT:` line and the exit code. An archive with any other value there is NOT VALID (exit 1), and the message names the field only by its position, such as `decisions[3].issue_id`.
- Free text from the archive (rationales, conditions, notes) is never printed.
- Key IDs are derived from the public keys themselves, not taken from the archive.
- As a last safeguard, control, format and line-separator characters are escaped, and runs of three or more spaces are shortened, so padding cannot push text onto a line of its own at any terminal width.

| Exit code | `RESULT:` line | Meaning |
|---|---|---|
| **0** | `RESULT: VALID and complete` (or `RESULT: VALID; N decision(s) were not yet anchored at export time`), followed by the `COMPLETE AS OF EXPORT` (or `AS OF EXPORT`) and `FRESHNESS NOT PROVEN` lines | The archive's integrity, its origin (the pinned key) and its site (`--site`) all check out |
| **1** | `RESULT: NOT VALID` (last line) | Tampered, forged, internally inconsistent, malformed, not an archive, or signed for another key or site |
| **2** | `RESULT: NOTHING VERIFIED` (the only line on standard output, except after `--help`, which prints the usage first; the reason for an error is on standard error) | Usage error, so nothing was checked. Causes: an option is missing a value, a value is empty or malformed, an option is repeated or unknown, or the file is missing or unreadable |
| **3** | `RESULT: NOT VERIFIED — …` (last line) | The archive is consistent, but its origin (no `--fingerprint`) or its site (no `--site`) was not checked. **Never treat 3 as success** |

Some mistakes are refused on purpose rather than quietly worked around:
- An empty or missing fingerprint never switches off pinning. `--fingerprint ""` exits 2: an unset shell variable must not turn a check into a weaker one.
- A key ID (`k…`) is not a fingerprint and is refused.
- Repeating an option is refused, even with the same value.

## What a result proves, and what it does not
| Fact | Checked? | How |
|---|---|---|
| **Integrity** | Yes | Every Ed25519 signature, hash link, checkpoint, count and decision row is checked. Each decision's ID is recomputed from its row. One changed character makes the archive invalid |
| **Origin** | Only with `--fingerprint` | The archive must be signed by the pinned key, or by an older key that the pinned key vouches for through a signed succession (key rotation). Keys inside the archive are never trusted just because they are there. Without a pin, anyone could build a consistent archive with their own key, so the result is exit 3 and the archive's key is shown as `named by the archive itself (not pinned)` |
| **Site** | Only with `--site` | Article25 signs the records of every installation with one record key. A matching fingerprint therefore shows that Article25 signed the archive, but not for which installation. Every record, key entry and archive signature names its site, so an archive from another installation fails (exit 1) and cannot be relabelled |
| **Completeness as of export** | Yes | Every signed record and decision row up to the head, as it was when the archive was exported. The output says so: `COMPLETE AS OF EXPORT — HEAD SEQ N (exported …, digest …)` |
| **Freshness** | **No** | A genuine older export verifies just as well as the latest one. The output says `FRESHNESS NOT PROVEN`. To know whether an archive is current, compare its head seq and digest with *Settings → Decision record* or with a newer export you trust. Restoring an older genuine archive after an uninstall cannot be detected from the file alone |

### After a key rotation
- **Archive exported after the rotation:** pin the current key. Older records signed by the previous key are accepted through the signed succession, and the output says whether the previous key co-signed the handover.
- **Archive exported before the rotation:** pin the key that was current then. Settings lists every key of the record with its fingerprint.
- **Previous key pinned, but the archive is signed by its successor:** the archive is refused. Trust runs backwards only, from a key you pinned to the keys it vouches for.

### The command in the demo film
The demo film and some older checklists show the verifier with `--fingerprint` only. They were recorded before the site check was added, and their output is unchanged. Today the same command without `--site` exits 3 (*not verified*), because the fingerprint alone does not identify the installation. Use the command above.

## How independent is it?
The verifier has no runtime dependency on Article25, so neither Article25 nor its operators have to be trusted at verification time. The only inputs are:
- the archive file;
- this script;
- the fingerprint and site ID you saved.

It is **not** an independently implemented verifier:
- It runs Article25's own verification code (`app/src/core/ledger.js` and `app/src/core/review.js`) on Node's built-in `crypto` module.
- A bug in that shared code would affect the app and the verifier alike.
- An auditor who needs more can reimplement the checks. The format is plain JSON, with SHA-256 hashes and Ed25519 signatures over the canonical JSON arrays defined in `app/src/core/ledger.js` (`canonicalV3`, the key, succession, checkpoint and archive statements).

## Size
The verifier reads the whole archive into memory. On the development machine (Apple M5, Node 24), verifying 20,000 records takes about 1 second (`cd app && npm run bench -- 20000`).

The app reads its decision record in pages, so a record longer than 5,000 entries is verified, exported and restored in full. Each page is sized by the bytes its rows hold, not by a row count, to stay within Forge SQL's per-query limits (16 MiB of memory, a 4 MiB response, 5 seconds). It was tested on TiDB v8.5.1, the database engine Forge SQL runs on, with those limits applied: 5,300 records made of long runs of the largest rows Article25 accepts (about 18.5 KB each), in both the text and the prepared-statement protocol. Reading the whole record and all decisions took 73 queries and about 0.4 seconds. No query was cancelled, even with a quarter of the memory limit, and with the limit cut to 256 KiB the reads still completed through their fallbacks. The test is `app/test/sql/memory-quota.sql-integration.mjs`. Live Forge SQL has not been measured.
