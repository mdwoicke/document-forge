# Document Forge: specification

Contract for the build. Sub-agents implement against this file and `shared/types.ts`. Where they disagree, `shared/types.ts` wins for shapes and this file wins for behaviour.

## 1. What it is

A web app on one Windows machine, reachable on the LAN, that turns a BRD or FRD (plus optional context files) into a delivery package: requirement set with a quality gate, solution documents, backlog, test cases, a runnable automation project, a Jira export/push, and a live test progress dashboard. One project graph holds every item and every link, so anything can be traced back to the source sentence that justifies it and forward to the Jira issue and the latest test result. Internal delivery use only; a human approves every stage.

## 2. Research findings (verified 2026-12-13)

| Topic | Finding | Consequence |
|---|---|---|
| Existing apps | OKF Studio (`Projects\OKF-Studio`): React 18 + Vite + zustand, zero-dependency Node server, Claude through the local `claude` CLI, 64 px icon rail, right dock, command palette, pills, findings. FDE Academy (`Projects\fde-academy`, the LMS): Node + `node:sqlite`, LAN banner with QR (`server/network.mjs`, vendored `qrcode.cjs`). | Reuse OKF's shell structure and class vocabulary (rail, dock, pill, finding, btn, eyebrow), FDE Academy's LAN banner and QR code, and the CLI-backed Claude transport. Neither app is modified. |
| OKF theme vs the prompt's tokens | OKF's live CSS uses Source Serif 4, glass surfaces and slightly different hex values from the Phase 5 token list. | **Decision (first build):** the Phase 5 tokens won (IBM Plex Serif headings, solid surfaces). **Superseded:** the owner later chose a navy scheme with a faint checkered grid behind the page, dark by default, light kept in step (see section 13). Fonts are bundled from `@fontsource` so the app works with no internet (OKF loads Google Fonts). |
| Domain vocabulary | The VA dental payer material is in FDE Academy (`content/clients`, `docs/research`), not in OKF Studio, whose samples are a law-firm intake rulebook. It names a real company and program. | Test BRDs/FRDs borrow vocabulary only (eligibility, enrollment, referral, authorization, acknowledgement). Payer, program, systems, file names and all figures are invented. |
| Jira CSV import | Jira Cloud's CSV importer keeps hierarchy when the file has `Issue Type`, a unique `Issue ID` (labelled "Work item ID" in newer UI) and `Parent` holding the parent row's Issue ID, with parents listed before children. `Epic Link`/`Epic Name` are deprecated in favour of `Parent`. | CSV columns: `Issue ID, Issue Type, Summary, Description, Parent, Priority, Labels, Story Points, Acceptance Criteria, Forge ID, Component, Sprint`. Rows sorted by level. An import guide sheet ships with the export. |
| Jira REST | v3. `POST /rest/api/3/issue` with `fields.parent = { key }` for every level; legacy `/rest/api/3/search` is removed (HTTP 410), use `POST /rest/api/3/search/jql` with `nextPageToken`. Descriptions are Atlassian Document Format. Basic auth with email + API token. | Idempotency: every pushed issue carries the label `forge-<projectKey>` and the Forge ID in an issue property `forge` (`PUT /rest/api/3/issue/{key}/properties/forge`); the local `jira_links` table is the primary map and a JQL search by label recovers it. |
| Claude API | Default model `claude-opus-5-5`; thinking is adaptive and cannot be disabled; structured output through `output_config.format` (`client.messages.parse` with `zodOutputFormat`); prompt caching through `cache_control: { type: 'ephemeral' }`; refusals surface as `stop_reason: 'refusal'`; server-side fallbacks through beta `server-side-fallback-2026-07-01` with `fallbacks: 'default'`. | The Claude adapter's API transport uses the official `@anthropic-ai/sdk`, streams long calls, puts the stable stage instructions in a cached system block and checks `stop_reason` before reading content. |
| This machine | Node 24.15 (built-in `node:sqlite`, runs TypeScript directly), npm 9.8, Python 3.11, `claude` CLI 2.1.345 signed in, no `ANTHROPIC_API_KEY`, Playwright browsers installed, Wi-Fi `192.168.1.242`, network profile Public, inbound allow rules for `node.exe` already exist on Public and Private. | No native modules. Port **4850** (free; avoids 3000, 4747, 5178). |
| Playwright reporters | Built-in `json`, `junit`, `blob`, `html`, `list`. JSON nests `suites[].specs[].tests[].results[]`, with `status` per result and `annotations`/`tags` on the spec. | Ingest JUnit XML, Playwright JSON and Cucumber JSON. Results match a test case by a `TC-nnnn` token in the title, tag or classname. |

## 3. Architecture decisions

### 3.1 Stack: TypeScript, React + Vite, Node + Express, built-in SQLite. Committed.
1. Matches both existing apps, so the design language and LAN code carry over.
2. Node 24 runs the server's `.ts` files directly and ships SQLite, so there is no build step for the server and no native module to compile on Windows.
3. One language end to end lets `shared/types.ts` be the single contract.

Cost: `node:sqlite` is synchronous and single-writer, fine for a team on a LAN, wrong for hundreds of users. Server code must be erasable TypeScript (no enums, relative imports end in `.ts`).

### 3.2 Model access behind one provider interface. Committed.
`Provider.complete({ stage, promptVersion, system, user, schema, replayKey })` returns validated JSON plus usage.
- **Claude**, the default for live calls. Two transports chosen by the setting `provider.claude.transport`: `cli` (the default: the signed-in `claude` CLI, no key, same pattern as OKF Studio) and `api` (official SDK with a key stored in the app, or `ANTHROPIC_API_KEY`). The active provider on a new install is `mock` (replay) until an admin selects another (`provider.active`).
- **OpenAI-compatible / Azure**: plain `fetch` to `{baseUrl}/chat/completions` with `response_format: json_schema`; Azure mode uses `api-key` header, deployment name and `api-version`. This is the slot for an enterprise Copilot or Azure OpenAI endpoint.
- **Mock**: replays recorded outputs. Lookup is exact first (hash of task, prompt version, instructions and payload), then nearest (task + document and chunk key, same prompt version). The shipped sample's 57 recorded calls all match exactly. If nothing is recorded, a rule-based **heuristic engine** drafts the stage and every item it makes is labelled `origin: heuristic`, confidence low.

Three reasons: the enterprise tool is Copilot, so the vendor must be swappable; the demo must run with no key and no internet; recorded outputs make the pipeline testable and repeatable. Cost: structured output differs by vendor, so every adapter validates against the same zod schema and retries once with the validation error.

Every live call is recorded, so any project processed live can be replayed offline later.

### 3.3 One project graph is the source of truth. Committed.
Nodes, edges and citations in SQLite (section 5). Documents, exports, the backlog, Jira plans and the dashboard are functions of the graph: nothing is generated as free-standing text. Prose that cannot be derived (spec section narrative) is stored as `section` nodes with citations, so it is still in the graph.

Three reasons: traceability is a join, not a guess; a BRD change can be propagated along edges; an edit in one place shows up in every document. Cost: documents are less free-form than a chat model would write, and each document type needs a renderer.

### 3.4 Scrub before send. Committed.
Sentences are scrubbed at intake (pattern detectors for SSN, phone, email, date of birth, member/subscriber id, MRN, NPI, street address, labelled names, account numbers, IPs). The model and the UI only ever see scrubbed text; the original upload is read, scrubbed and discarded (only its size and SHA-256 are kept). The scrub report is shown at intake. Scrub profile 2 (every upload except the shipped sample) also removes staff and stakeholder names; see section 13.

### 3.5 Security model
Session cookie login, scrypt password hashes, four roles; sign-in is required for every API call except login, a reduced `/api/system` and token ingest. Secrets (API keys, Jira token) and stakeholder names are AES-256-GCM encrypted with `data/secret.key`, or with `FORGE_SECRET_KEY` so the key can live outside the data folder; never returned to the browser and never logged. Ingest tokens are stored as SHA-256 fingerprints and shown once. Every `/api/` response carries `Cache-Control: no-store`. First-run accounts on a new data folder must change their password at first sign-in; an admin can require a change for first-run accounts on older folders. HTTP on the LAN; HTTPS only through an optional tunnel (section 13).

## 4. Roles

| Action | admin | author | reviewer | viewer |
|---|---|---|---|---|
| Read everything | yes | yes | yes | yes |
| Upload, generate, edit items and documents | yes | yes | no | no |
| Approve or reject a stage, answer questions, enter manual results | yes | yes | yes | no |
| Jira connection test, dry run, rollback preview | yes | yes | yes | no |
| Jira push confirm, field mapping, parent choice for an item with two parents | yes | yes | no | no |
| Jira rollback confirm | yes | no | yes | no |
| See the ingest token | yes | yes | no | no |
| Rotate the ingest token, delete a project | yes | no | no | no |
| Users, provider keys, Jira credentials, evals | yes | no | no | no |

Rollback needs a reviewer or an admin so the author who pushed is not the only one deciding (`server/src/routes/jira.ts`). First run creates `admin`, `author`, `reviewer`, `viewer` with random passwords written to `data/first-run-credentials.txt` and printed once in the console; each must choose a new password at first sign-in.

## 5. Data model (SQLite, `data/forge.db`)

`users`, `sessions`, `secrets(name, iv, tag, ciphertext)`, `settings(key, value)`, `projects`, `source_docs`, `source_doc_versions`, `sentences`, `nodes(project_id, id, kind, title, data json, status, origin, confidence, assumption, human_edited, stale_reason, stage, run_id, rev, created_at, updated_at, updated_by)`, `node_history(project_id, id, rev, snapshot json, at, by)`, `citations(project_id, node_id, sentence_id, quote)`, `edges`, `stages(project_id, stage, state, approved_by, approved_at, error, last_run_id)`, `runs`, `recordings(key, near_key, stage, prompt_version, output json, created_at)` (also mirrored as files for the shipped sample), `doc_edits(project_id, doc_type, block_id, content json, base_hash, by, at)`, `doc_snapshots`, `ripples`, `jira_links(project_id, node_id, jira_key, jira_id, pushed_hash)`, `jira_dry_runs`, `jira_pushes(…, undo json)`, `test_runs`, `test_results`, `audit`, `eval_runs`.

Node ids are project-scoped display keys: `REQ-001`, `CAP-2.1`, `EPI-01` (levels 0-1), `FEA-01`, `STO-001`, `SUB-001`, `CMP-01`, `TC-0001`, `RSK-01`, `Q-01`, `IF-01`, `DE-001`, `MAP-001`, `FLW-01`, `TRM-01`, `SEC-…`, `DEF-01`.

## 6. Pipeline

Eleven numbered stages in the left rail. A stage is `locked` until the previous gate is approved. Generation never continues past a gate without a human approving it.

| # | Stage | Model? | Produces | Gate |
|---|---|---|---|---|
| 1 | Intake | no | parsed docs, type detection, outline, sentences, scrub report | "This is what I read" confirmed |
| 2 | Understand | yes: `extract` | atomic requirements with type, priority, capability ref, citations | requirement set approved |
| 3 | Quality gate | yes: `quality` | scores, conflicts, duplicates, gap analysis, open questions to named roles | blocking questions answered or accepted as assumptions |
| 4 | Design | yes: `design` | capability map, components, interfaces, data elements, source-to-target mappings, future-state flows, risks, glossary | design approved |
| 5 | Backlog | yes: `backlog` (one call per capability) | parent epic, epics, features, stories, subtasks, acceptance criteria, estimates, dependencies, component links; INVEST check (rule-based plus model notes) | backlog approved |
| 6 | Test cases | yes: `tests` (batched by requirement) | positive, negative, boundary, non-functional cases | test set approved |
| 7 | Documents | yes: `techspec` (per template section); everything else rendered | 31 document views | each document can be signed off |
| 8 | Plan | no | sprint plan, release plan, RAID, RACI, Scrum events, refinement, status | none |
| 9 | Jira | no | CSV/Excel, dry-run, push, rollback | confirm on dry-run |
| 10 | Automation | no (templated from the graph) | downloadable test project | none |
| 11 | Test progress | no | dashboard and readiness verdict | none |

Model stage rules:
- The user payload lists sentences as `[S-12] text`. Every returned item carries `cites: ["S-12", …]`. The engine drops citations that do not exist; an item left with none is stored `assumption: true`, confidence low, and rendered amber.
- Each item also returns `confidence` and, for gaps, a `question` addressed to a role.
- Stage instructions are a stable system prompt (cached); the document and graph slice go in the user turn.
- `promptVersion` is `<stage>@<n>` and is written to the run, the audit log and the recording.
- Re-running a stage replaces generated nodes of that stage, but a `humanEdited` node is kept and the new proposal is shown beside it as a diff for the human to accept or dismiss.
- The decomposition rule for backlog: a requirement is split into the real units of work behind it (receive, validate, transform, load, acknowledge, handle errors, configure, train), never restated as one story.

Agent cards (name, human role supported, inputs, deliverables, prompt version, human gate) are data in `server/src/pipeline/cards.ts` and are shown in Governance.

### Change handling
Uploading a new version of the primary document: sentences are diffed against the previous version (exact hash, then similarity >= 0.6 counts as changed). A **ripple** is proposed: requirement changes, then every node reachable along `derives`, `parent`, `verifies`, `tests`, `implements` edges from a changed or removed requirement is listed as stale with the path that made it stale, plus the Jira issue if one is linked and the documents affected. Nothing changes until an author or admin approves the ripple. On approval the stale nodes are marked, and only the affected stages regenerate, scoped to stale nodes, each approved before the next runs. Human-edited nodes are never overwritten: they show a side-by-side diff. When every affected stage has been regenerated and approved the ripple is `applied`, and the Change screen shows per-stage results, the live text of changed requirements and a "check by hand" list (section 13).

### Evaluation set
`server/src/evals`: fixed cases per stage (for example: extraction finds the 1-business-day requirement and cites the right sentence; no item without a citation is unmarked; a requirement with a duration splits into three or more stories; every must-have requirement has a negative test). Re-scored on demand in Governance, with the previous total beside the new one.

## 7. Documents

All 31 `DocType`s in `shared/types.ts` are rendered from the graph as a `DocModel` (blocks with refs to node ids). Each is editable per block (edits stored as overrides keyed by block id and shown as "edited"), versioned (snapshots), and exportable. Export formats: Word (`docx`), PDF (`pdfkit`), Markdown for all; Excel (`exceljs`) for tabular ones (data dictionary, source-to-target, RTM, WBS, component inventory, RAID, RACI, sprint plan, test plan, UAT plan, open questions, glossary; `TABULAR_DOCS` in `server/src/docs/registry.ts`); draw.io XML for flows, with lanes (Visio import of draw.io is not native, so the README says: open in draw.io, File > Export as > VSDX). Word and PDF default to US Letter (`FORGE_PAGE_SIZE=a4` for A4). The package zip holds Word, Markdown, Excel where tabular, draw.io and `INDEX.md`; PDF is per document.

The technical specification is built from a template: the uploaded `spec-template` document's headings become the section outline; the `techspec` stage drafts each section from the graph and the template's own text for that section, and tags each section `carried`, `changed` or `new` against the prior-generation spec. With no template, a built-in outline is used.

Assumptions, conflicts and open questions are amber in the UI and boxed in amber in Word and PDF exports.

## 8. HTTP API (all under `/api`, JSON, cookie session; errors use `ApiError`)

- Auth: `POST /auth/login`, `POST /auth/logout`, `GET /auth/me`, `POST /auth/password`, `GET|POST|PATCH /users` (admin; `PATCH /users/:id { disabled }` disables or enables an account, never your own or the last active admin), `GET /users/first-run`, `POST /users/:id/require-password-change`
- System: `GET /system` (version, LAN urls, QR svg, providers, internal-use notice; name and notice only when signed out), `GET|PUT /settings/provider`, `GET /secrets`, `PUT|DELETE /secrets/:name` (admin; write-only)
- Projects: `GET|POST /projects`, `GET|PATCH|DELETE /projects/:p`, `POST /projects/sample` (loads the sample), `GET /projects/:p/sample/state`, `POST /projects/:p/sample/results`, `POST /projects/:p/sample/v2`, `GET /projects/:p/stages`
- Flows and stakeholders: `POST /projects/:p/flows/reread` (lanes for older diagrams), `GET /projects/:p/stakeholders`, `POST /projects/:p/stakeholders/reread`
- Intake: `POST /projects/:p/docs` (multipart; fields `docType?`, `docId?` for a new version), `GET /projects/:p/docs`, `GET /projects/:p/docs/:d/versions/:v` (outline, scrub, warnings), `GET /projects/:p/docs/:d/versions/:v/sentences`, `PATCH /projects/:p/docs/:d` (docType, primary), `DELETE /projects/:p/docs/:d` (author or admin; deletes the document and every version; 409 `conflict` with `detail { reason: 'in-use' | 'primary', items }` while a live item cites it, or while it is the primary BRD/FRD and live requirements exist)
- Pipeline: `POST /projects/:p/stages/:stage/run` -> `Run`, `GET /projects/:p/runs/:r`, `GET /projects/:p/runs/:r/events` (SSE progress), `POST /projects/:p/stages/:stage/approve`, `POST /projects/:p/stages/:stage/reopen`, `GET /agent-cards`
- Graph: `GET /projects/:p/nodes?kind=&status=&q=`, `GET /projects/:p/nodes/:id`, `PATCH /projects/:p/nodes/:id` (sets humanEdited), `POST /projects/:p/nodes`, `GET /projects/:p/nodes/:id/removal` -> `RemovalImpact` (what else would go; sole-support items pre-ticked), `DELETE /projects/:p/nodes/:id` (body `{ reason?, also? }`; removes the item and the listed dependents as one action; soft, status `retired`; returns `{ removed }`), `POST /projects/:p/nodes/:id/restore` (body `{ also? }`; puts back the status it had), `GET /projects/:p/removed` -> `RemovedItem[]`, `GET /projects/:p/nodes/:id/history`, `GET /projects/:p/edges`, `POST|DELETE /projects/:p/edges`, `GET /projects/:p/trace/:id` -> `Trace`, `GET /projects/:p/coverage` (capability heat map), `GET /projects/:p/proposals` and `POST /projects/:p/proposals/:id/(accept|dismiss)` (regeneration diffs against human edits), `POST /projects/:p/questions/:id/answer`, `POST /projects/:p/questions/:id/accept`, `POST /projects/:p/questions/:id/address` (re-address to another role)
- Documents: `GET /doc-types`, `GET /projects/:p/documents/:type` -> `DocModel`, `PUT /projects/:p/documents/:type/blocks/:blockId`, `DELETE` same (revert edit), `POST /projects/:p/documents/:type/snapshots`, `GET` same, `DELETE /projects/:p/documents/:type/snapshots/:version` (author or admin; the number is not reused), `GET /projects/:p/documents/:type/export?format=`, `GET /projects/:p/documents/:type/conflicts`, `POST /projects/:p/documents/:type/conflicts/:blockId/:action`, `GET /projects/:p/export/package` (zip)
- Plan: `GET /projects/:p/plan` (sprints, release plan, `targets`, `gap`, capacity), `GET /projects/:p/plan/dependencies` (the input for `shared/depgraph.ts`), `GET /projects/:p/plan/signals`, `POST /projects/:p/plan/replan`
- Change: `GET|POST /projects/:p/ripples`, `GET /projects/:p/ripples/:id`, `POST /projects/:p/ripples/:id/(approve|dismiss)`
- Jira: `GET /jira/site`, `PUT /jira/site` (admin), `GET|PUT /projects/:p/jira/mapping`, `POST /projects/:p/jira/test-connection`, `GET /projects/:p/jira/validate`, `GET /projects/:p/jira/rows`, `PUT /projects/:p/jira/parent-choice`, `GET /projects/:p/jira/export?format=csv|xlsx`, `POST /projects/:p/jira/dry-run`, `POST /projects/:p/jira/push` (body `{ dryRunId, confirmToken }`), `POST /projects/:p/jira/rollback/preview`, `POST /projects/:p/jira/rollback`, `GET /projects/:p/jira/pushes`
- Automation: `GET /projects/:p/automation/manifest` (files with completeness marks), `GET /projects/:p/automation/file?path=`, `GET /projects/:p/automation/download` (zip)
- Results: `POST /projects/:p/results/upload` (multipart), `GET /projects/:p/results/ingest-info` (never issues a token), `POST /projects/:p/results/ingest-info/issue` (issues the first upload token once and creates the inbox folder), `POST /projects/:p/results/ingest-info/rotate` (admin), `POST /ingest/:projectKey` (token header `x-forge-token`, body is a report), `POST /projects/:p/results/manual`, `GET /projects/:p/dashboard` -> `Dashboard`, `GET /projects/:p/results/runs`, `GET /projects/:p/results/runs/:id`, `DELETE /projects/:p/results/runs/:id` (reviewer, author or admin; the dashboard recomputes), `GET /projects/:p/results/tests/:testId`, `GET|POST /projects/:p/results/defects`, `GET /projects/:p/results/defects/draft`, `PATCH /projects/:p/results/defects/:id`, `GET /projects/:p/results/ingest-info`, `POST /projects/:p/results/ingest-info/rotate`; watched folder `data/inbox/<projectKey>/`
- Governance: `GET /audit?project=`, `GET /evals`, `POST /evals/run`

## 9. Folder ownership

```
shared/types.ts            contract (orchestrator)
shared/depgraph.ts         dependency analysis run by server and web                plan
server/src/stakeholders/   names and roles read before scrubbing, encrypted         intake
server/src/index.ts        entry, LAN banner + QR                    core
server/src/app.ts, db/, auth/, routes/core.ts, graph/ (repo, trace, coverage)   core
server/src/intake/, scrub/                                           intake
server/src/providers/                                                providers
server/src/pipeline/ (engine, stages, prompts, cards, ripple, heuristics), evals/   pipeline
server/src/docs/ (renderers), export/ (docx, xlsx, pdf, md, drawio), plan/          documents
server/src/jira/                                                     jira
server/src/automation/, results/                                     testing
web/                                                                 web
samples/                                                             samples
tests/ (unit beside code as *.test.ts; e2e in tests/e2e)             each owner; e2e by integration
```
Each server area exports `register(app, ctx)` from `server/src/routes/<area>.ts`; `app.ts` mounts them.

## 10. Assumptions (stated, then proceeded on)

1. "Reachable by teammates" means the same LAN segment over HTTP. Outside access, when the owner wants it, goes through a named Cloudflare tunnel that terminates HTTPS; the app itself serves no TLS.
2. A handful of concurrent users; last write wins per node, with revision history.
3. Source documents are English.
4. Visio `.vsdx` and draw.io intake extracts shape text and connectors, enough to describe a current-state flow; it does not preserve layout.
5. Scanned PDFs (images) are reported as "no text found"; OCR is not included.
6. Estimates are story points on a Fibonacci scale by default; the reasoning is shown and the human owns the number.
7. The Jira site is Jira Cloud. Data Center differs in auth and description format and is in the cut backlog.
8. Xray and Zephyr Scale pushes are implemented against their documented cloud APIs and tested against local fakes only.
9. A second device and a real Jira site were not available to the build; both checks are reported as unverified in `docs/BACKLOG-OF-CUTS.md`, with the exact steps to verify. On the build machine the Windows firewall rule has not been applied (the owner runs it as administrator) and the Wi-Fi profile is Public. SPEC section 2 records older program-wide inbound allow rules for `node.exe`.

## 11. Open questions and the decisions taken

| Question | Decision | Why |
|---|---|---|
| Which token set, the prompt's or OKF Studio's live CSS? | The prompt's at first; later replaced by the owner's navy scheme (section 13, entry 3). | It was the written brief; the owner then chose a new look. |
| Live provider for new documents when no API key is present? | Claude through the signed-in CLI. | Already the pattern in OKF Studio on this machine; no key handling. |
| Should the heuristic engine exist at all? | Yes, as the last fallback. | "Model unavailable" should degrade to a labelled draft, not a dead end. |
| Does "feature" mean capability or sub-capability? | Configurable; default sub-capability. | Stated in the prompt. |
| Where do test documents get their vocabulary? | FDE Academy's research notes, vocabulary only. | Synthetic-data rule. |
| Automation: what is the system under test for file tests? | A reference validator generated from the data dictionary, behind an adapter the team replaces with their real intake. Scripts that need a real endpoint, selector or sample file are marked and skipped, not faked. | Honest marking; the project still runs green out of the box. |

## 12. Additions beyond the prompt, and why

- **Heuristic engine**: so the app is never dead when no model is reachable.
- **Live calls are recorded**: any project becomes an offline demo afterwards.
- **Fake Jira server** (`npm run fake-jira`): lets the dry-run, push, re-push and rollback be demonstrated and tested without a Jira site.
- **Whole-package zip export**: one download for handing the package to a team.
- **Ingest token per project**: the POST endpoint is otherwise open to anyone on the LAN.

## 13. Decisions log (later changes)

Each entry: the decision, why, and where it lives in the code.

| # | Decision | Why | Where |
|---|---|---|---|
| 1 | **FRD reading at extract.** When an FRD is in the excerpt, the extract prompt adds a note: every functional requirement is a requirement in its own right, with its own `sourceRef` (for example `FR-101`) and its own citation, never merged into the business requirement. The note is added only when an FRD is present, so other projects send the same request as before. | FRD requirements were being folded into BRD ones, losing their ids and their differences, which the quality gate should raise. Keeping the request unchanged without an FRD keeps the sample's recordings valid. | `server/src/pipeline/stages/extract.ts` (`FRD_NOTE`, `SUPPORTING_TYPES`) |
| 2 | **CLI as the default live provider, API key as an option.** Claude's transport defaults to `cli` (the signed-in `claude` command); `api` with a stored key is selectable in Settings. The active provider on a new install stays replay. | No key handling on the build machine, same pattern as OKF Studio; teams with an API key can still use it. Replay as the first active provider keeps a fresh install offline. | `server/src/providers/claude.ts`, `providers/routes.ts`, `providers/index.ts` (`provider.active` default `mock`), `web/src/screens/settings/ProviderSettings.tsx` |
| 3 | **Navy theme.** Navy dark palette (the default) and a matching light theme, both with a faint checkered grid behind the page. | The owner's choice, matched to the look of the owner's other studio app; meaning of colour (teal, amber, red, green) is unchanged. | `web/src/styles/tokens.css`, `base.css`, `web/src/store/ui.ts` |
| 4 | **Public URL and sign-in on every route.** The server binds `0.0.0.0` and may be published through a named Cloudflare tunnel. Every API call except login, the reduced `/api/system` and token ingest needs a session. `CF-Connecting-IP` and `X-Forwarded-Proto` are trusted only from this computer (the tunnel). `FORGE_PUBLIC_URL` (or the Jira screen) sets the address used in Jira trace links. | Once tunnelled the app is reachable from the internet, so nothing may be readable signed out, and the audit log needs the real caller's address. | `server/src/index.ts`, `server/src/app.ts`, `server/src/jira/plan.ts` |
| 5 | **Stakeholder capture before scrubbing; scrub profiles.** At intake the stakeholder reader reads names and roles from the unscrubbed sentences in memory and stores them encrypted; then profile 2 replaces those names (and labelled staff names) with role placeholders before anything is stored or sent. The profile is recorded on each document version. The shipped sample is pinned to profile 1. Older projects are backfilled by `POST /projects/:p/stakeholders/reread` or `scripts/backfill-stakeholders.ts`. | Staff names are personal data a model does not need. The sample's recordings were made on profile 1 text and replay by exact match, so changing its text would break offline replay. | `server/src/routes/intake.ts`, `server/src/scrub/scrub.ts` (`CURRENT_SCRUB_PROFILE`), `server/src/stakeholders/`, `server/src/routes/sample.ts` |
| 6 | **Critical path view and a single slack definition.** One pure module computes chains, cycles, backwards dependencies and each story's slack (sprints it can slip, with its dependents, before the last build sprint moves). The critical path is the heaviest chain whose every story has zero slack and that ends in the last sprint; only when no linked story has zero slack does the app fall back to "the longest chain". The server (including `criticalPath` on `GET /plan`), the Plan tile, the Dependencies view (play the path, what-if with a capacity recheck, "Go-live is set by ...") and the Sprint Plan, Release Plan and Dependency Map documents all use it. | The screen, the API and the documents had computed the path separately and named different chains; the longest chain by points did not always set go-live. | `shared/depgraph.ts`, `server/src/routes/plan.ts`, `web/src/screens/plan/DependencyMap.tsx`, `server/src/docs/renderers/sprint-plan.ts`, `dependency-map.ts` |
| 7 | **Back navigation history.** Every location change is recorded with its scroll position; the top bar's "Back to <page>" button, `Alt+Left` and the command palette return to the page the person came from, not the stage before. A "Next: <stage>" button (`Alt+N`) appears once a stage is approved or has no gate. | People jump between stages through traces; a fixed "previous stage" link lost their place. | `web/src/lib/navHistory.ts`, `web/src/shell/navigation.ts`, `web/src/shell/Gate.tsx`, `web/src/shell/keyboard.ts` |
| 8 | **Document rebuild and shared facts.** The 31 renderers were rewritten after two independent review rounds: plain language, real ids, conflicts and open questions in amber. Facts several documents state come from one module. | Reviewers found documents disagreeing (for example which requirements are security requirements) and stating unsettled items as fact. | `server/src/docs/renderers/`, `server/src/docs/facts.ts`, `server/src/docs/renderers/plan-facts.ts` |
| 9 | **Export layout hints.** Table blocks carry `wide` (landscape page; more than 8 columns goes landscape anyway), `units` (numeric column: bare number in the cell, a number format in Excel, "5 days" elsewhere), `sheet` (Excel sheet name) and `xlsxExtra` (columns only Excel shows). Callouts carry `rag` (a red, amber or green status box). Document models carry `compact` (a title block instead of cover and contents; the status report and stakeholder update are compact by default). | Renderers state intent once; each exporter lays it out for its format. | `shared/types.ts` (`DocBlock`, `DocModel`), `server/src/export/` |
| 10 | **Reference results never counted as verified; one evidence rule.** `resultEvidence` classes every stored result as real, the sample's shipped reference run, or reference validator; `selectEvidence` picks real results when any exist for planned tests, otherwise the reference run. The dashboard and every document use this one rule. The sample's verdict starts "Reference run:", carries a notice that it is not evidence for sign-off, and can never be "ready"; documents print "Reference run: ... no real run recorded yet" and "Not run (reference result: passed)". The first real run replaces the reference run. | Showing reference results as passes would claim the delivered system was tested when it was not, and two rules had let the dashboard and the documents disagree. | `server/src/results/dashboard.ts` (`resultEvidence`, `selectEvidence`, `REFERENCE_RUN_NOTICE`), `server/src/docs/renderers/testing-common.ts` |
| 11 | **Automation classifier strictness.** A file test is `complete` only when the rule, the asserted outcome and the generated data all match its title and expected result. A test whose outcome depends on a to-be-confirmed value, or that rests on an open conflict, is `needs-confirmed-value` ("Scripted, needs a confirmed expected value"). A complete test whose reject reason is still to be confirmed asserts accept or reject only and is annotated "Reject reason not asserted: to be confirmed". Everything not complete is generated as a skipped test that states what it needs. One count (`planProject`) feeds the stage list, the Automation screen and the dashboard. The sample went from 76 complete tests to 24, then 16. | Tests that passed while checking a different rule, or asserting a value nobody had confirmed, gave false confidence; three counts had disagreed. | `server/src/automation/classify.ts`, `generate.ts`, `plan-all.ts` |
| 12 | **Planner rules.** Ready work before work waiting on an open question or conflict; stories needing a dated delivery from another party start no earlier than it; cutover work in the last sprint; retirement and after-go-live acceptance in an after-go-live lane; a US federal holiday calendar with a year-end break, and sprints planned to holiday-adjusted capacity. Dates the sources commit to are returned as `targets`, and a missed one as `gap`. | Plans ignored dated dependencies and holidays and put retirement work before go-live. | `server/src/plan/planner.ts`, `server/src/plan/holidays.ts`, `server/src/docs/renderers/plan-facts.ts` (committed dates and story constraints) |
| 13 | **Ripple applied state and the check-by-hand list.** A ripple becomes `applied` when every affected stage has been regenerated and approved. Fixed checks then list knock-on items that were not regenerated but may no longer read true: removed sources, number mismatches, old values still present, and items linked to changed requirements. | Regeneration covers stale items only; a person must still read the items around them. | `server/src/pipeline/ripple-live.ts` (`knockOns`), `web/src/screens/change/ChangeScreen.tsx` |
| 14 | **Quality gate honesty.** A blocking question accepted with no stated value is counted and shown in amber; a requirement with a wrong trace or open conflict has its displayed score held at 60; a question addressed to a role not named in the documents is flagged and can be re-addressed. | A clean-looking gate hid unsettled questions and high scores on requirements that were not supported. | `server/src/routes/quality-derived.ts`, `server/src/routes/present.ts`, `server/src/routes/core.ts`, `web/src/screens/quality/QualityScreen.tsx` |
| 15 | **Two definitions of a blocking question, on purpose.** Gap analysis and the other documents use the wider rule: any unsettled question that is flagged blocking, raised by a must-have requirement, or raised by both sides of a conflict. Story readiness and the sprint planner use only questions flagged blocking (plus unsettled conflicts). | Documents should show everything that could hold up sign-off; the plan should not reorder work on questions nobody marked as blocking. | `server/src/docs/facts.ts` (`isBlockingQuestion`), `server/src/docs/signals.ts`, `server/src/docs/renderers/plan-facts.ts`, `server/src/plan/planner.ts` |
| 16 | **Tech spec corrections at render time.** A drafted specification sentence that the current requirements contradict is replaced when the document is rendered, and each replacement is listed in "Appendix F: Changes to the Drafted Text". Stored text and human-edited text are never changed. | The drafted text could go stale against requirement changes, and silently rewriting stored or human text would break trust. | `server/src/docs/renderers/tech-spec.ts` |
| 17 | **Staff names in running text; audit redaction; first-run banner.** Profile 2 also removes names in running text in stated patterns (a name followed by a bracketed role; a two or three word name after call, contact, ask, email, cc, per, with, from, by or to). A version where the stakeholder reader failed says names were not removed. Non-admins see no failed sign-in or refused ingest entries and no network addresses in the audit log. Existing accounts are never forced to change password at startup; admins see a banner while a first-run password is still in use. | Close the main gaps reviewers found without breaking scripts that rely on existing accounts. Limits are stated in the README. | `server/src/scrub/scrub.ts`, `server/src/routes/core.ts`, `web/src/shell/FirstRunBanner.tsx`, `web/src/shell/SourcePanel.tsx` |
