# Backlog of cuts

Things Document Forge does not do, or does only in part, as of this build. Each one was found in `SPEC.md` (sections 3, 10, 11 and 13), in `server/src/jira/RESEARCH.md`, or in the code. Nothing here is hidden from users: where the app hits one of these limits, it says so in plain words.

## Not built or deliberately limited

| # | Area | What is cut or limited | Why | What it would take |
|---|---|---|---|---|
| 1 | Export | **No native Visio (.vsdx) export.** Flows export as draw.io only, with their swimlanes; the README tells users to open the file in draw.io and use File > Export as > VSDX. | A correct VSDX writer is a large job (an OPC package of Visio XML: masters, pages, shapes, connectors), and draw.io already does the conversion well. | A VSDX writer in `server/src/export/` from the same flow model as `drawio.ts`, plus round-trip checks in Visio. Several days, and a Visio licence to verify against. |
| 2 | Intake | **Visio and draw.io intake keeps shape text, connectors and (for draw.io) swimlanes, not positions** (SPEC assumption 4). Projects uploaded before lanes were kept need `POST /api/projects/<KEY>/flows/reread`. | Enough to describe a current-state flow, which is all the pipeline uses. | Read shape geometry from the XML and keep it on the flow nodes; render with positions. |
| 3 | Intake | **Scanned PDFs are not read.** A PDF with no text layer gives the warning "No text was found in this PDF. It may be a scan; OCR is not included." (SPEC assumption 5). | OCR needs a large engine (native or WebAssembly) and its errors would flow into requirements silently. | An OCR step (for example Tesseract in WebAssembly) behind a per-document switch, with OCR'd sentences marked low confidence and shown for checking. |
| 4 | Intake | **Only .docx, .pdf, .xlsx, .csv, .md, .txt, .drawio and .vsdx are read.** Old Word (.doc), old Excel (.xls), PowerPoint and e-mail files are refused with a plain message. | The supported set covers the formats BRDs, FRDs, layouts and flows arrive in. | A parser per format; .doc and .xls would need a converter (for example LibreOffice headless). |
| 5 | Intake | **Source documents are assumed to be English** (SPEC assumption 3). Vague-word checks, scrub patterns and the built-in rules are English-only. | Scope of the build. | Language detection, per-language rule sets and scrub patterns, and prompts that state the language. |
| 6 | Privacy | **Scrubbing is pattern-based and covers source documents only.** It masks SSNs, phones, e-mails, dates of birth, member and subscriber ids, MRNs, NPIs, street addresses, labelled names, account numbers and IPs at intake; profile 2 also removes staff names the stakeholder reader found. Unlabelled names of people who are not staff can be missed, and text people type into the app (answers, edits, added requirements) is not scrubbed. The shipped sample stays on profile 1, and documents uploaded before profile 2 keep their names (the app labels them). | Pattern detection is predictable and runs offline. A model-based detector would itself need the unscrubbed text. | A local named-entity model as a second pass, and a review step that shows every masked and unmasked candidate before the first model call. The "synthetic or scrubbed data only" rule stays regardless. |
| 7 | Security | **No single sign-on.** Local accounts only, with scrypt password hashes and session cookies. | No identity provider was available to the build; SSO is deployment-specific. | OIDC (Entra ID or Okta) login with group-to-role mapping, keeping local accounts as a break-glass option. |
| 8 | Security | **No HTTPS in the app.** The server speaks plain HTTP on the LAN (SPEC 3.5 and assumption 1). Outside access goes through an optional Cloudflare tunnel, which provides HTTPS; then the session cookie is marked `Secure`. On the LAN, passwords and documents still cross the network unencrypted. (Outbound, the Jira site must be `https://`; plain http is refused except for a site on this computer.) | A trusted certificate on a LAN laptop needs an internal CA or a reverse proxy; a self-signed certificate trains users to click through warnings. | A TLS option (certificate and key paths) on the listener, or documented use behind an internal reverse proxy. |
| 9 | Security | **The data key sits next to the database by default.** `data\secret.key` is readable by anyone who can read the data folder, and Windows ignores the owner-only file mode. `FORGE_SECRET_KEY` can hold the key outside the folder instead. | Portable and simple; no Windows-only dependency. | Protect the key with Windows DPAPI (current user) or a key vault, so a copied data folder alone cannot decrypt. |
| 10 | Accounts | **Password changes are basic.** Anyone can change their own password from the account menu, and an admin can reset anyone's or require a change at next sign-in, but there is no self-service reset by e-mail and no password expiry. | Local accounts on a small team; no mail server. | E-mail reset links if a mail relay is available; otherwise keep admin resets. |
| 11 | Collaboration | **No live multi-user editing.** A handful of concurrent users; last write wins per item, with revision history (SPEC assumption 2). There is no co-editing, presence or locking of an item or document block. | Live co-editing needs presence, locking or merging, which is a separate product. | Push item changes to open browsers, show who is viewing an item, and soft-lock an item while it is being edited. |
| 12 | Scale | **Built for one machine and a small team.** `node:sqlite` is synchronous and single-writer (SPEC 3.1). | No native modules and no database server to install on Windows. | Move to a server database (PostgreSQL) behind the same repository layer, and run long stages in a worker. |
| 13 | Jira | **Jira Cloud only.** Data Center and Server differ in authentication and description format (SPEC assumption 7). | The target site is Jira Cloud. | A Data Center client: personal access tokens, wiki-markup descriptions instead of ADF, the older search endpoint, and a second fake for tests. |
| 14 | Jira | **Not verified against a real Jira site.** Push, re-push and rollback were built from Atlassian's OpenAPI specification and verified only against the bundled fake (SPEC assumption 9). No credentials for a real site were supplied, so not even a dry run has been made against one. Unconfirmed points: whether bulk create returns issues in request order (the code reads them back instead of relying on it); the Story Points field id per site; the direction of the "Tests" issue link (checked against the documentation only); whether the CSV importer links a test to its story through the "Outward issue link (Tests)" column. | No Jira site was available to the build. | One run against a Jira Cloud test project: connection test, dry run, push, change one item, re-push, roll back, and one CSV import. Record what differs from the fake and fix the fake to match. |
| 15 | Jira | **CSV import: Sprint and Story Points are best effort.** Atlassian's CSV page does not document either. The import guide says to map Story Points to whichever field the project has and to leave Sprint unmapped unless the sprints exist. Rank is not kept by the importer. | Atlassian's importer behaviour, not ours. | Check on a real site and tighten the guide; push sprints through the Agile REST API if needed. |
| 16 | Jira | **Xray and Zephyr Scale push is shallow** (SPEC assumption 8). Both were tested only against local fakes. Xray's GraphQL URL, Bearer header and step field names come from examples, not the reference. Zephyr Scale test cases are created but never updated by Forge, and rollback cannot delete them (the API has no delete); they are listed for a person to archive. | Limited, partly unconfirmed vendor documentation, and no test sites. | Verification on real Xray and Zephyr Scale Cloud instances; then test executions, test plans and folders, and Zephyr updates through the replace-whole-case endpoint. |
| 17 | Jira | **Rollback undoes one push at a time**: the most recent push that changed Jira (a re-push that wrote nothing does not count). It removes the test-to-story links the push made. It never deletes sub-tasks that someone else added under a pushed issue. A test-to-story link is made only when the test issue is created; a link that failed, or a test whose story changes later, is not linked again by a re-push. | Safe by design: it only removes what Forge created. | A history view that rolls back to a chosen push, with a preview of what would be deleted or restored. |
| 18 | Network | **No proxy support configured for outbound calls.** The Jira and OpenAI-compatible clients use Node's built-in `fetch` with no proxy setting of their own. The Claude CLI uses its own settings. | Not needed on the build machine. | A proxy setting in Settings (or honouring `HTTPS_PROXY`) applied to every outbound client. |
| 19 | LAN | **A second device on the LAN has not signed in.** On the build machine the Windows firewall rule in the README has not been applied (it must be run by the owner as administrator) and the Wi-Fi network profile is Public; older program-wide allow rules for `node.exe` exist, but no second device has tried. The banner, QR code and firewall steps are written from the code and Windows documentation. | The firewall change needs the owner, as administrator. | Apply the rule, set the trusted network to Private, then follow the README "Reaching it from another device" steps with a phone or second laptop and record the result below. |
| 20 | Sample | **The sample replays only on its pinned inputs.** Its 57 recorded calls are matched by exact request, so the sample stays on scrub profile 1 and any change to its files, prompts or extract instructions needs a fresh recording run. | Exact matching is what makes the replay identical on every computer. | Re-record with `scripts\export-recordings.ts` after any such change and run `npx vitest run tests/integration`. |
| 21 | Pipeline | **The built-in rule engine is a fallback, not a substitute.** It keeps the app working with no model, but its capability names, specification tags and test titles are crude, and everything it makes is labelled low confidence. | Its job is "model unavailable degrades to a labelled draft, not a dead end" (SPEC 11). | More rules per stage, or accept it as a fallback only. |
| 22 | Pipeline | **Large documents are split into chunks** of at most 420 sentences per extraction call; very long single sections are cut by sentence count. | Keeps each model call within output limits. | Smarter splitting on headings with overlap, and a merge pass for requirements that span chunks. |
| 23 | Documents | **The whole-package zip has Word, Markdown, Excel and draw.io, not PDF.** PDF is available per document from the app. | Word layout already makes the package slow to build; PDF of every document would add to it. | An option on the package download to include PDF. |
| 24 | Automation | **Most generated tests are skipped until a person supplies something.** A file test is complete only when its rule, data and asserted outcome match its title (16 of 245 in the sample, 11 of them asserting accept or reject without the reason; 11 more are scripted but need a confirmed expected value). The rest are generated as skipped tests with the reason: a sample file or confirmed value, `BASE_URL` for API tests, selectors for UI tests (`test.fixme`). Manual tests are listed, not scripted. | Honest marking instead of tests that pass while checking something else. | Per project: supply the endpoint, selectors, sample files and confirmed values, then replace `sut()` with the real intake. |
| 25 | Results | **Results match a test case only through a `TC-nnnn` id** in the test title, tag or class name. Reports without ids are listed as unmatched. | A reliable, tool-neutral key. | A mapping screen to link unmatched result names to test cases, remembered for later runs. |
| 26 | Results | **Report size limits:** 25 MB per report, 20 files per upload; source documents up to 50 MB. The watched folder per project (`data\inbox\<KEY>\`) is created when the first upload token is issued; for a project whose token was issued before 14 December 2026 it must still be created by hand. | Memory-based uploads on a single machine. | Streamed uploads for bigger files; create the inbox folder with each project. |
| 27 | Estimates | **Story points use a Fibonacci scale by default** (T-shirt sizes are an option). The reasoning is shown and a person owns the number (SPEC assumption 6). | Common team default. | Per-team scales and calibration against past velocity. |

## Known leftovers

Smaller gaps found while finishing this build. None blocks the demo.

| # | Area | Leftover |
|---|---|---|
| L1 | Web | The web mock data (`web/src/api/mock.ts`), used when the web app runs without the server, lacks several new endpoints, for example `plan/dependencies`, `plan/signals` and `jira/parent-choice`. |
| L2 | Backlog | The definition of ready does not yet list duplicate sub-tasks. |
| L3 | Shell | Closed after the final review: the stage list, the Automation screen and the dashboard now use one count (16 for the sample). |
| L4 | Export | Closed after the final review: a heading or lone paragraph is no longer left on its own PDF page before a diagram. |
| L5 | Documents | The Dependency Map document is long: 16 pages for the sample. |
| L6 | Export | Large exports are slow the first time: the Word export of the largest sample document (HEFI Test Plan and Test Cases) measured 17 to 30 seconds, and the VEEF package download 50 seconds. Later downloads of an unchanged document come from the cache. |
| L7 | Privacy | Restoring staff names in citations at display time, for signed-in users, is not built: citations show the role placeholders. |
| L8 | Documents | The glossary's skip list of generic words is fixed in code, not configurable per project. |
| L9 | Test packs | The three test pack runs (`VEEF`, `VCEF`, `VPDF`) used `scripts\run-pack.ts`, which approves every gate automatically. No person reviewed any gate in those runs. |
| L10 | Plan | Closed after the final review: `criticalPath` on `GET /api/projects/<KEY>/plan` now comes from `shared/depgraph.ts`, the same analysis as the screen and documents (HEFI: STO-124 to STO-130, 16 points). |
| L11 | Documents | VPDF's UAT scenario UAT-11 lists 4 of its flow's 5 requirements. |
| L12 | Jira | Sub-task summaries in Jira cut the parent story's title at about 40 characters. |
| L13 | Documents | Question callouts in some documents still name the role the question was addressed to, not the RAID owner. |
| L14 | Web | The web mock data still uses the old critical path wording. |
| L15 | Privacy | Staff names in patterns the scrubber does not know, such as "Escalate to <name> if", are missed. |
| L16 | Test packs | Some pack data has sub-tasks with two parents. |
| L17 | Accounts | First-run passwords on existing data folders are flagged to admins by a banner, not forced to change. |
| L18 | Tests | Under heavy machine load the integration test that renders all 31 documents can run long (its limit is now 300 s; about 60 to 85 s on a quiet machine), and the browser test `06-results` failed at page load twice in one agent run and passed on rerun. |

## Verification status

Checked against the definition of done. "Verified by us" means the check was run on this build; "Not verified by us" says why.

| Check | Result | Date | By | Notes |
|---|---|---|---|---|
| `npx vitest run` (unit) | Verified by us: 865 passed | | build agents | 59 test files, including the 6 integration tests below. Figure reported by the fix agents; not rerun by the documentation agent. |
| `npx vitest run tests/integration` (sample replay) | Verified by us: 6 passed | | build agents | Every model stage of the sample replays from the 57 recordings by exact request; nothing drafted by the built-in rules. |
| `npm run e2e -- --trace off` (needs `npm run build` first) | Verified by us: 23 passed | | build agents | Own server on port 4878 with a temporary data folder. |
| `npm run typecheck` | Verified by us: clean | 2026-12-14 | documentation agent | Server code. The fix agents report the web build is also clean. |
| Sample loads and replays offline, no internet | Verified by us | | build agents | Recorded replay provider; `scripts\drive.ts ... --expect-replay`. |
| Jira CSV and Excel export keep the hierarchy (parents before children, Parent column, test link column) | Verified by us | | build agents | Checked on the generated files, not in a Jira importer. |
| Fake Jira: connection test, mapping, dry run, push, idempotent re-push, rollback | Verified by us | | build agents | Bundled fake Jira only. |
| Generated automation project installs and runs | Verified by us | | fix agents | Sample project, after the final review, on the fix agent's copy: Playwright 16 passed, 162 skipped; Cucumber 16 of 16. Loading these reports onto the dashboard was not repeated after the final review. |
| Traceability sampling (test to story to requirement to BRD sentence) | Verified by us | | build agents | Sampled items, not exhaustive. |
| BRD version 2 marks the right items stale, regenerates only those, ends Applied with a check-by-hand list | Verified by us | | build agents | Sample and the `VEEF` pack (156 stale items, 35 to check by hand). |
| Five-minute demo rehearsed end to end (`docs\DEMO-SCRIPT.md`) | | | | Script figures checked against the API on 2026-12-14. |
| Second device on the same LAN signs in | Not verified by us | | | Firewall rule not applied (owner, as administrator) and the network profile is Public. |
| QR code opens the app on a phone | Not verified by us | | | Same reason as the line above. |
| Outside access through a named Cloudflare tunnel | | | | |
| Real Jira Cloud: connection test and dry run | Not verified by us | | | No credentials supplied. |
| Real Jira Cloud: push, re-push, rollback | Not verified by us | | | No credentials supplied. |
| Jira CSV import into a real Jira Cloud project keeps the hierarchy and the test links | Not verified by us | | | No Jira site available. |
| Xray Cloud push against a real instance | Not verified by us | | | Local fake only. |
| Zephyr Scale Cloud push against a real instance | Not verified by us | | | Local fake only. |
| Live run with Claude (CLI transport) on the test packs | Verified by us | | build agents | All three packs, end to end, with gates approved automatically by `run-pack.ts` (no human review). |
| Live run with an OpenAI-compatible or Azure endpoint | Not verified by us | | | No endpoint configured. |
| Word export opens with a correct contents page and page numbers | | | | |
| draw.io file exported to VSDX opens in Visio | | | | |

## Final review round

**Document reviews.** There were three review rounds of the generated documents, the most that were planned. Each round checked all 31 document types, plus the package index, on the sample projects. Round 1 passed 0 of 31 and round 2 passed 5. Round 3 passed 18 of 31:

- Passed: ICD, Data Dictionary, Component Inventory, Dependency Map, NFR, Glossary, Open Questions, WBS, RAID, RACI, DoR and DoD, Ceremonies, Status Report, Stakeholder Update, Test Strategy, Test Plan and Test Cases, Runbook, Release Notes. The package index also passed.
- Failed (13): HLD, LLD, Source to Target, Process Flows, Technical Specification, Security and Privacy, Gap Analysis, Sprint Plan, Release Plan, RTM, UAT Plan, Cutover and Rollback, Training and Change.

The planning and testing verdicts were checked against the reviewers' own files. The design and specification verdicts come from the coordinator's summary, because those two reviewers left no verdict file. The coordinator's first summary said 20 passed; counting the lists gives 18.

**App reviews.** In round 3 both app reviewers (planner and UX; QA, Jira and security) said "not yet", and close. This comes from the coordinator's summary; no verdict file was left.

**Fixes made after round 3.** Every fix below was made after the final review. Where a finding is quoted from a reviewer file (planning and testing), the wording follows that file; the other rows (marked *) use the coordinator's summary of the finding and the fix. The figures for R5, R10 and R19 were checked against the running app. None of the fixes was reviewed again by an independent reviewer.

| # | Round 3 finding | Fix | Status |
|---|---|---|---|
| R1 | PDF pages held only a risk box or a lone heading or paragraph before a diagram or table. | The exporter keeps a heading or short paragraph with the block after it. | Fixed after the final review; not independently re-reviewed |
| R2 | Source to Target targets for PlanCore (*). | Targets are taken from section 6.3 of the technical specification. | Fixed after the final review; not independently re-reviewed |
| R3 | Process Flows pairing of current and future steps (*). | Pairing redone. The documents now state HEFI 11 changed and 35 new steps, VPDF 5 changed and 37 new. | Fixed after the final review; not independently re-reviewed |
| R4 | Risk text and diagram labels (*). | Risk text cleaned; diagram labels wrapped. | Fixed after the final review; not independently re-reviewed |
| R5 | The critical path was the chain with the most points, even when a story on it had slack (VPDF named a 42-point chain with slack 2); the plan API named a different chain from the documents. | The critical path is the heaviest zero-slack chain that ends in the last sprint, from one analysis used by the API, the Plan screen and the documents. The Plan screen states which story sets go-live. | Fixed after the final review; not independently re-reviewed |
| R6 | The Release Plan risk table printed raw owners that disagreed with the RAID log. | One RAID owner resolver is shared by the RAID log, the risk tables and the status report. | Fixed after the final review; not independently re-reviewed |
| R7 | Technical Specification drafted sentences that the requirements contradict (*). | Contradicted sentences are replaced at render time and listed in "Appendix F: Changes to the Drafted Text"; stored and human-edited text is unchanged. | Fixed after the final review; not independently re-reviewed |
| R8 | Security and Privacy data flows (*). | Data flows corrected. | Fixed after the final review; not independently re-reviewed |
| R9 | Gap Analysis blocking-question list (*). | Gap Analysis lists every unsettled question that is flagged blocking, raised by a must-have or on a conflict (see SPEC decision 15). | Fixed after the final review; not independently re-reviewed |
| R10 | The dashboard and the documents used different rules for results (the dashboard counted the shipped run; the documents said 0 of 245). | One evidence rule for both. The shipped results are labelled a reference run, can never make the verdict "ready", and are replaced by the first real run. | Fixed after the final review; not independently re-reviewed |
| R11 | RTM Gaps said every requirement is testable while the summary said 14 are not. | The gaps section counts requirements that are not testable as written. | Fixed after the final review; not independently re-reviewed |
| R12 | Each UAT branch inherited the questions, data and requirements of its whole flow. | Per-branch support (*). L11 records one scenario still short of a requirement. | Fixed after the final review; not independently re-reviewed |
| R13 | Cutover smoke tests included scheduled and loading cases that cannot run before go/no-go; connections opened after the initial load; the UAT sign-off owner disagreed with the UAT plan. | Smoke tests, first-run checks, step order and sign-off corrected (*). | Fixed after the final review; not independently re-reviewed |
| R14 | Training gave the main user group only part of its new work. | Training topics corrected (*). | Fixed after the final review; not independently re-reviewed |
| R15 | Runbook error rows named queue owners as fact and listed a screen as a scheduled job. | Runbook rows corrected (*). | Fixed after the final review; not independently re-reviewed |
| R16 | Audit log visibility for non-admins (*). | Those entries are hidden from non-admins and addresses are shown as "(address hidden)". | Fixed after the final review; not independently re-reviewed |
| R17 | Staff names in running text (*). | Profile 2 also removes names in stated running-text patterns; a version whose stakeholder reader failed says so. Limits are in the README and in L15. | Fixed after the final review; not independently re-reviewed |
| R18 | Jira site rule, audit and sub-task summaries (*). | The Jira site must use https (except localhost), the audit records it, and a repeated sub-task title names its parent story. | Fixed after the final review; not independently re-reviewed |
| R19 | Automation overstated what was tested (24 complete, some asserting values nobody had confirmed), the stage list, the Automation screen and the dashboard disagreed, and "needs a confirmed value" was shown as Manual. | 16 complete, 11 scripted but needing a confirmed expected value, reject reasons marked as not asserted where unconfirmed, one count everywhere. The regenerated project ran with 16 passed and 162 skipped in Playwright, and 16 of 16 in Cucumber. | Fixed after the final review; not independently re-reviewed |

**Known remaining after round 3.** These are listed as L11 to L17 under Known leftovers above, together with the earlier L5 to L9.

**Still not verified by us.** These rows of the verification table are unchanged: a second device on the LAN signing in (the firewall rule is not applied), a real Jira dry run and a real CSV import (no credentials or Jira site), and a review of pack gates by a person (all pack runs approved gates by script).

## Diagram and quick-win round (14 December 2026)

Built after an independent review of features and diagrams. Checked by the full test suite (916 tests), the browser suite (23 tests) and by looking at exported pages for the eligibility pack and the sample; not independently re-reviewed.

**Done.** Sample-only controls show and work only on the sample project. The results upload token is issued by a button, not by opening the page. Exit criteria have an edit form on Test progress, checked on the server and audited. The Jira push tab tests the connection only on the button. PDF and Word use one sizing rule and never drop a diagram; a diagram starts a new page before it is shrunk; every diagram has a figure caption. Flows have a one-page overview and fewer, larger stages, the same in process flows and the HLD, with incoming and outgoing stubs. One context diagram is shared by the tech spec, HLD and ICD. New diagrams: HLD component view, sprint timeline, release milestones, critical path on a sprint axis, cutover timeline, rollback decision tree, data flow across the trust boundary, system overview in the dependency map and LLD.

**Known leftovers from this round.**

| # | Leftover |
| --- | --- |
| D1 | Three diagrams still print below the legibility floor and carry a "small in print" note: eligibility pack FLW-01 stage 2 (process flows and HLD) and sample FLW-04. |
| D2 | Flow overview boxes take their name from one step, which can read oddly ("Stage 4: File type"), and a labelled exit between stages can show without its question. |
| D3 | The tech spec caption for the context diagram uses the section heading ("Figure 1: 4. Architecture [CHANGED]"). |
| D4 | Arrows entering a lane box from above can still cross the lane title. |
| D5 | The context diagram treats "Enrollment Operations" and "Enrollment Operations queue" as two parties. On the claims pack the HLD Systems table names DENTRAC as the solution while the diagrams frame ENB and RSL. |
| D6 | Some component parts are small (3 own components beside 3 or 4 from other parts). |
| D7 | In the tech spec and ICD the context intro can sit on a mostly blank page before the landscape diagram. |
| D8 | The Jira tab keeps the last connection result only for the open browser tab. Inbox folders for projects that already had a token are still made by hand. |
| D9 | At a raised pass-rate target the chip shows "Not met" but the verdict sentence does not mention it. |

## Removing items (14 December 2026)

Every kind of item can now be removed with a preview of what is linked to it, a reason, an Undo, a Removed items list in Governance and Restore. A removed item stays removed when a stage is run again. Test runs, saved document versions and uncited source documents can be deleted, and a user account can be disabled. Checked by 947 tests, 26 browser tests and a remove-and-restore on a copy of the eligibility pack whose counts returned exactly; not independently re-reviewed.

| # | Leftover |
| --- | --- |
| X1 | In a bulk removal, an item supported by two of the selected requirements is not pre-ticked. |
| X2 | Backlog Remove is in the detail panel and the trace panel, not on each row. Glossary terms have no Remove in Documents (use the trace panel). |
| X3 | The Jira parent-choice setting still accepts a removed parent (the plan ignores it). A removed item that was pushed stays in Jira; the Jira check lists its key. |
| X4 | The evaluation set filters removed requirements only. A status change made through the item edit route is audited as an edit. |

## Answer a question in the trace panel (14 December 2026)

Clicking a question in the trace panel opens an answer form there: save an answer, accept as an assumption (or say what is assumed for one accepted with nothing stated), change an answer, or send it to another role. A real answer now clears the assumption mark. Covered by tests/e2e/10-trace-answer.e2e.ts.

## Suggested assumptions (14 December 2026)

- Model calls for drafted suggestions are written to the audit log (question.draft, question.draft-run) but not to the runs table, so Governance run and token counts do not include them.
- A drafting run is held in memory: restarting the server stops it. Suggestions already made are kept.

## Flow staging and shared parties (14 December 2026)

Flow pictures: a size estimate refitted on 352 real renders, a compact layered layout, whole flows up to 14 steps when legible, stages of 5 to 9 steps, at most 2 stub boxes per stage, and a shared reject exit drawn locally. One party model (`parties.ts`) now decides names and kinds for the context diagram, the HLD Systems and Parties table, flow lanes, component inventory, dependency map, LLD and trust-boundary diagrams. Checked by 992 tests, 31 browser tests and exported PDF pages for all four projects; not independently re-reviewed.

| # | Leftover |
| --- | --- |
| F1 | Seven flows of 9 to 16 steps are still two pictures and the 22-step flow on the eligibility pack is still four stages: drawn larger they fall under the legibility floor. |
| F2 | The HLD Component View grew this round and only clears the legibility floor because the exporter redraws a too-small flowchart with a compact layout. The HLD deployment table says "Unassigned system" where the component list prints "[to be confirmed]". Flow lanes keep names such as "Enrollment Operations queue (process)" beside "Enrollment Operations (people)". |
| F3 | A PDF can draw a flow picture with a different layout from the app when that prints larger. |
| F4 | Release plan and cutover step text still say "Claims Operations queue", "Enrollment Operations work queue" and similar, as places. "Employer Group Account Management" and "Employer Group Account Managers" are not merged. |
| F5 | The exporter reserves lead-in height above a landscape diagram but leaves the heading on the previous page. |

## Share packs (14 December 2026)

Built: five packs (questions, assumptions to confirm, conflict decisions, wording to approve, interfaces with another party or team), review and edit before saving, Word/PDF/Excel export, cover email and `.eml` draft, reply import with a review step.

Left out or not verified:

- S1. A confirmation about an interface (partner pack) is shown in the reply review but not recorded: the app has no place to record it.
- S2. A decision whose two requirements raised no shared question (the ones addressed to the requirements author) is shown but not recorded. Decisions that raised a question are recorded as that question's answer.
- S3. Partner packs are offered for every party at the end of an interface, including internal teams; there is no reliable "outside the organisation" flag yet.
- S4. Not verified: the `.eml` draft opened in Outlook or Mail; a reply re-saved by real Excel, LibreOffice or Google Docs (real Word was tested).
- S4b. The pack PDF is a fillable form (15 December 2026). Filling and reading back was tested with the pdf.js engine (the one Firefox uses); filling in Adobe Reader, Chrome, Edge and Preview was not tested by hand. The printed tick squares are not clickable; the choice is picked from the list under them.
- S5. Browser Back with unsaved edits in the pack editor is not guarded (closing the dialog or tab is). Esc inside a wording box keeps the edit.
- S6. Opening a saved pack whose items were all answered since logs a harmless 400 in the console and falls back to the saved preview.
- S7. Who replied is kept on the reply record only, not in the answer text or audit log, so it does not appear in generated documents.
- S8. Blocking marks, counts and the email's "holding up work" figure are re-read from the project at export time, so they can change after a pack is prepared; the items themselves do not.
