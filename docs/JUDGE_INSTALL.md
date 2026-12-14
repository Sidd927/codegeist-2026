# Installing and trying Article25 (judges)

This guide was run end to end with the production release (1.1.0) on a new Jira Cloud site on 14 Dec 2026: see [CLEAN_SITE_REHEARSAL.md](CLEAN_SITE_REHEARSAL.md). A step-by-step checklist with the exact screens and expected results is in [JUDGE_JOURNEY.md](JUDGE_JOURNEY.md). The test texts below were checked with the app's own rules engine; AI-assisted checks may add findings to the ones listed.

**Time:** about 10 minutes.

**You need:**
- an Atlassian Cloud site with **Jira**, on which you are a **site admin**;
- a test project, with test data only.

Confluence is not needed.

## 1. Install
1. Open the install link: **[Install Article25 on your Jira site](https://developer.atlassian.com/console/install/a2030a0d-5fd0-4ace-8ff5-7cdbfdba0cd1?signature=AYABeN5GTDqN9d%2Fax8uX77%2FqjW8AAAADAAdhd3Mta21zAEthcm46YXdzOmttczp1cy13ZXN0LTI6NzA5NTg3ODM1MjQzOmtleS83MDVlZDY3MC1mNTdjLTQxYjUtOWY5Yi1lM2YyZGNjMTQ2ZTcAuAECAQB4CxqLTo9l4lqXuFjNim1xJM%2Bp%2F3TVP9xHS2BrU5DRRucBClMAmkR2XTTixmaDNOhQgwAAAH4wfAYJKoZIhvcNAQcGoG8wbQIBADBoBgkqhkiG9w0BBwEwHgYJYIZIAWUDBAEuMBEEDKWp1L1pwUmNJWXE1wIBEIA7deh6jmwG1Bpnw%2FW0FoqN335yhaeojh74uyUfAEw%2BnhBx9oMAW66f7CUVNDNuy0Ojcy%2FQ2Rkqf%2FNEGj4AB2F3cy1rbXMAS2Fybjphd3M6a21zOmV1LXdlc3QtMTo3MDk1ODc4MzUyNDM6a2V5LzQ2MzBjZTZiLTAwYzMtNGRlMi04NzdiLTYyN2UyMDYwZTVjYwC4AQICAHi9bVMAkme4qVQX1fQHo6ePw3H40A7cGfz7yrmSfBWMXgEOs%2FYNpIBoiH%2BWaOMnUn%2FpAAAAfjB8BgkqhkiG9w0BBwagbzBtAgEAMGgGCSqGSIb3DQEHATAeBglghkgBZQMEAS4wEQQMXK4%2BN2I%2BybPba10fAgEQgDufvjbo0ooAvm0ubfLEAQ2gV%2FtWjqhfXyTk5T7idDcc555ab0K0fIs777jeEJgQRmRamu6LL0yhJTxewQAHYXdzLWttcwBLYXJuOmF3czprbXM6dXMtZWFzdC0xOjcwOTU4NzgzNTI0MzprZXkvNmMxMjBiYTAtNGNkNS00OTg1LWI4MmUtNDBhMDQ5NTJjYzU3ALgBAgIAeDYASx0XCjkny4iLV6vz%2BKtEGSGT6kdt0QRpkn6D%2FlVEAcFzClltWnoX5ZsaYb%2FPiAMAAAB%2BMHwGCSqGSIb3DQEHBqBvMG0CAQAwaAYJKoZIhvcNAQcBMB4GCWCGSAFlAwQBLjARBAxtU3lnYDqd%2F0y8X94CARCAO7Df5DeZajecrPIhoaI3wETedIy6HX%2FTgdQZsYivLTvI7D6TWhTtUqprzPZP7Bq4%2Fn1GfQi0kuhLSYXRAgAAAAAMAAAQAAAAAAAAAAAAAAAAAED0CzIXM5oE%2BDfcV67Vj1H%2F%2F%2F%2F%2FAAAAAQAAAAAAAAAAAAAAAQAAADKkNCkBzlQWo5dRMNpz3RvRZfVQgufXWM6znGv0JtqzEMyF%2F48%2BrEPbsgywWKACW0qrxcGhdBTaXsJiJbP5DWQfAE8%3D&product=jira)**. The page names the developer as *Siddhant Patil (Individual developer)*.
2. Choose your site and **Jira**.
3. Review the permissions and accept:

   | Permission | Why Article25 needs it |
   |---|---|
   | View Jira issue data (`read:jira-work`) | Read the text of new and changed work items to check them, and read the current text when a protected transition runs |
   | View user profiles (`read:jira-user`) | Check membership of the reviewer group and show reviewers' names |
   | View workflows (`read:workflow:jira`) | Read-only: show which workflow transitions carry the Article25 gate |

   - Article25 **writes nothing to Jira** and sends nothing outside Atlassian.
   - AI-assisted checks run on Atlassian's Forge LLM, within a daily limit and a spending cap.
   - Every AI finding must quote the text it relies on, and a rules engine sets the outcome.
   - If AI is unavailable or over a limit, checks fall back to rules only. The panel says which mode produced each result.

## 2. Set up (site admin, about 5 minutes)
1. **Reviewer group.** In Atlassian Administration (*admin.atlassian.com → Directory → Groups*), create the group **`article25-reviewers`** and add yourself.
2. **Open the desk.** *Apps → Article25*. As a site admin you see **Get started**: each required step, what Article25 found just now, and a link to the exact setting.
   - If a page says *"Article25 is setting up"*, wait a few seconds and choose **Try again**.
   - In the first minute after installing, *Protect a workflow transition* can briefly say *Not ready (database or signing key is missing)*. Reload the page; it then shows *Not protected* until you add the gate.
3. **Single-person trial: separation of duties.** It is on by default: nobody can decide on a work item they reported or are assigned to.
   - If you are the only tester, you will be the reporter of your test work item.
   - In that case, go to *Settings → Review → Separation of duties → Turn off*. The change is audited.
   - Turn it back on afterwards.
4. **Protect a transition.** In your **test** project's workflow:
   - **Team-managed space** (the default for a new site): *Space settings → Work types →* a work type such as *Task* *→ Edit workflow*. Select the transition into *In Progress* (on a new board it is the *Any* transition), choose **Validate details → Article25 privacy gate → Add**, then **Update workflow**. Jira asks whether to apply it to all work types that use the workflow.
   - **Company-managed project:** open the workflow, select the transition into *In Progress* and choose **Rules → Validate details → Marketplace rules → Article25 privacy gate**, then **Update workflow**.

   Then check *Settings → Workflow gate*: the workflow should be listed as **Complete**.
5. **Choose the mode.** The gate starts in **Monitoring**: it records what it would block but blocks nothing.
   - To see it block, choose **Start enforcing** in *Settings → Workflow gate*. This is audited, and you can switch back at any time.
   - Before enforcing, check which transitions are listed: enforcing affects every transition that carries the gate.

## 3. Try it (about 3 minutes)
The names in these texts are invented.

1. **Create a work item** in the test project.
   - **Summary:** *Add session replay to checkout with Fernwick*
   - **Description:** *Record checkout sessions to understand where shoppers drop off. Group shoppers who abandon carts containing prescription items for a follow-up campaign.*
2. **Open the panel.** *Article25 privacy* appears below the description; if it does not, use the apps icon under the work item's title and choose **Article25 privacy**. It usually shows a result within 30 seconds; if not, choose **Re-check**.
   - Expected: **DPIA likely**, with quoted findings for *health data*, *systematic monitoring* and *behavioural data*.
   - The status box under the outcome shows three rows:
     - **Review:** *Awaiting review*;
     - **Protected transitions:** *Blocked now* (enforcing), or *Would be blocked · Monitoring: nothing is blocked yet*;
     - **Next step:** the sentence Jira will show if the transition is refused.
   - With AI on, the recipient *Fernwick* is usually found as well.
   - How to read each part of the panel: [JUDGE_JOURNEY.md](JUDGE_JOURNEY.md#how-to-read-the-panel).
3. **Try to move it to In Progress.**
   - Enforcing: Jira refuses with *"Article25: This work item needs a privacy review…"*.
   - Monitoring: the move succeeds, and *Settings → Workflow gate → Recent gate checks* shows *Would block*.
4. **Review it.**
   - In the panel, choose **Review in Article25**, or open *Apps → Article25 → Inbox* and then the work item.
   - Select a finding to see its words highlighted.
   - Choose **Approve**, give a short rationale and choose **Record decision**.
   - Expected: *Decision recorded and signed*. If it says *signature pending*, wait a minute: the gate stays closed until the record is signed.
   - If you see *Another reviewer must decide* instead of the form, you reported this work item: turn off separation of duties (Set up, step 3).
   - *Approve with conditions* keeps protected transitions closed until a reviewer confirms the conditions by recording **Approve**. Use plain **Approve** for this walkthrough.
5. **Move it to In Progress again.** It is allowed, because the approval covers the current text.
6. **Change the text.**
   - Move the work item back to *To Do* first. The gate protects the move into *In Progress*, so this lets you try that move again.
   - Add this sentence to the description: *Send shopper email addresses to Tidepost for follow-up texts.*
   - Within about 30 seconds the approval is **invalidated**: contact data and a new recipient are new. History lists what is new since the approval.
   - Try to move it to *In Progress*: with the gate enforcing, Jira refuses again until a reviewer approves the new text.
7. **See an approval carried over (optional).** When an edit leaves the re-check with nothing new, the approval is **carried over** and History says why. A short, plain text shows this most reliably. This is the text used in the rehearsal:
   - Create a second work item. **Summary:** *Add a newsletter sign-up form to the footer*. **Description:** *Collect the visitor's email address in a footer form and add it to the Mailjet newsletter list.*
   - Approve it as in step 4.
   - Change *the visitor's* to *each visitor's*.
   - Expected: History shows *Approval carried over: the text changed but no new privacy signals were found*, and the move to *In Progress* is allowed.
   - On a text with many signals, an AI-assisted re-check can list a signal it did not list before, even after a small wording change. The approval is then invalidated and History names that signal.
   - The re-check compares data categories, recipients, transfers, high-risk criteria and the outcome. A changed purpose or retention period is carried over: see *Limitations* in the [README](../README.md#limitations).
8. **See the record.**
   - *Record* lists every decision with its signature.
   - *Settings → Decision record and recovery* → **Verify the whole record**, then **Download signed archive**.

## 4. Check the record yourself (optional, needs Node.js 20.19+ or 22.7+ and the repository)

The verifier needs no `npm install`:

```bash
git clone https://github.com/Sidd927/codegeist-2026.git
```

```bash
cd codegeist-2026
```

```bash
node app/scripts/verify-archive.mjs article25-record-<date>-seq<N>.json --fingerprint "9620 d032 c9c3 ef19 26b7 4ef9 6a9f c5d6 de98 8fef 5b18 9d76 0ea0 7927 9d15 b821" --site <site ID shown in Settings>
```

- Pin the fingerprint from this guide or the README, not from *Settings*: a value copied from the site you are checking proves less. *Settings → Decision record* shows the same fingerprint, so you can compare them.
- Node may first print a `MODULE_TYPELESS_PACKAGE_JSON` warning. It is harmless.
- It prints **VALID and complete** and exits with code 0. If one character of the file is changed, it reports what is wrong and exits with 1.
- Without `--fingerprint` or `--site` it exits with 3, *not verified*. The same record key signs every Article25 site, so both values are needed.
- The archive is checked as it was when exported. The verifier cannot tell whether a newer export exists.
- See [`VERIFY_ARCHIVE.md`](VERIFY_ARCHIVE.md).

## 5. Troubleshooting
| What you see | Why | What to do |
|---|---|---|
| "Article25 is setting up" | The database is being prepared, in the first minute after install | Wait a few seconds, then **Try again** |
| The panel says *Not checked yet* or *Queued* | Checks run in the background | Wait up to a minute, or choose **Check now** / **Re-check** |
| The panel says *Check failed* | The check failed several times. It is not treated as clean; an enforcing gate refuses protected transitions | **Re-check**. If it fails again, the Inbox lists it under *Needs attention*; *Settings → Needs attention* shows the count |
| *Settings* shows *Needs attention* | Something an admin must fix (*Needs an administrator*), or a delay that clears by itself (*Recovers automatically*) | Follow the line under *Needs an administrator* |
| *Rule-based check (limited recall)* | AI was off, unavailable or over a limit for that check | Expected. The result is still valid; rule-based checks find fewer signals |
| You can't approve: *Another reviewer must decide* | Separation of duties: you reported or are assigned to the work item | For a one-person trial, turn it off (Set up, step 3) |
| You can't decide: *Only members of the reviewer group can record decisions* | You are not in `article25-reviewers` | Add yourself to the group, then reload the page |
| The move is not blocked | The gate is in **Monitoring**, or the transition doesn't carry the gate | Check *Settings → Workflow gate*: the mode, and that the workflow is listed as **Complete** |
| Get started shows *Protect a workflow transition: Not protected* | No transition carries the gate yet | Set up, step 4 |
| A move is blocked with a record or restore reason | The gate fails closed when it cannot verify an approval | *Settings → Decision record and recovery* → **Verify the whole record**; switch to Monitoring if you need to unblock work while you investigate |
| The workflow editor doesn't list *Article25 privacy gate* | The app is not installed on this site, or the page is cached | Reload the workflow editor; check *Apps → Manage apps* |

## Uninstalling
*Apps → Manage apps → Article25 → Uninstall.* Article25's data (screenings, decisions, the signed record) is **deleted**; this was confirmed in a live uninstall test.

- **Before uninstalling,** download a signed archive if you want to keep the decisions.
- **Remove the gate from your workflows first.** Jira blocks transitions whose validator app is missing.

**Privacy policy:** [docs/privacy-policy.md](https://github.com/Sidd927/codegeist-2026/blob/main/docs/privacy-policy.md). **Support:** sidtheone007.hak@gmail.com.
