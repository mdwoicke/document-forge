# Answer key: test pack 04, VCDP requirements register

Synthetic test document. Not real programme data.

Row ids are those of a first import (R-0001 to R-0062 in sheet order). "Sheet row" is the row number in the Register sheet. Rule names are those of the Jira debt check (design section 4.1). The tables below are the planted cases: each must fire. They were written from the rules in the design, before the rule code existed; where the check finds more (for example dev-without-feature), that is expected.

## Import

| What | Expected |
|---|---|
| Header row | Row 3 of Register, all 10 columns detected; Jira key not in this sheet |
| Rows | 62 read, 1 blank row skipped (sheet row 34) |
| Capability map | Blueprint, number column A, 30 nodes |
| Descoped | 1.3 Member portal (title struck), so 1.3.1 and 1.3.2 too ("descoped with 1.3"); 1.2.2 Welcome kit (number struck). 4 in all |
| Partly struck | 2.3.2 "Referral authorisation and appeals" (" and appeals" struck): in scope, listed for a person |
| Flows | 8, FL-01 to FL-08, each with a link |
| Trimmed | R-0005: Solution " Dev " is stored as "Dev" (trimming applies to every cell). No requirement is trimmed |
| Capability by title | R-0061 has no Blueprint; its Capability cell "Operational reports" matches 3.3.1 exactly |

## Errors (block the Jira file)

| Rule | Rows | Why |
|---|---|---|
| requirement-blank | R-0012 | Final Requirement is blank; the text sits in Notes |
| solution-unknown | R-0017 "Development", R-0027 "TBD", R-0058 "Dev for the hold, config for the release date" | Not one of the three; Forge never maps them. One group per typed value |
| capability-missing | R-0040 (2.4.1 is not on the map), R-0062 (no capability at all) | |
| capability-top-level | R-0019 (1 Member Services) | A level 1 capability has no epic |
| descoped-undecided | R-0016 (1.2.2), R-0018 (1.3.1, descoped with 1.3) | Needs Leave out of Jira or Move to another capability |

Only R-0016 and R-0018 may be left out of Jira: a row may be left out only when it is under a descoped capability or its requirement is struck through. The others are fixed by moving R-0019, R-0040 and R-0062 to a capability in scope and by uploading a newer copy with R-0012's requirement typed into Final Requirement. The rules requirement-struck, requirement-partly-struck, capability-gap, requirement-too-long, capability-number-as-number and feature-anchor-descoped find nothing in this register.

## Warnings

| Rule | Rows | Why |
|---|---|---|
| solution-blank | R-0057 | Stays blank: no Solution label, no sub-tasks |
| solution-spelling | R-0002 dev, R-0003 DEV, R-0009 config, R-0011 business process, R-0019 "Business  Process" (two spaces), R-0023 dev, R-0026 config, R-0043 dev | 8 rows; Normalise fixes all in one click |
| displaced-text | R-0012 (blank requirement, Notes over 40 characters), R-0028 (New for new system holds "Dev"), R-0053 (requirement "Claims edits" under 15 characters, Notes over 80), R-0058 (Solution over 30 characters) | |
| feature-on-non-dev | R-0015 | Config row with "ID card file" in the Feature column |
| dev-without-feature | every Dev row in scope until features are confirmed | |
| near-duplicate | R-0009 and R-0010 (same capability, 1.1.2: 0.90 with the stop list of `pipeline/common.ts`, 0.92 on plain words); R-0029 and R-0032 (same capability, 2.2.1: 0.90, 0.92); R-0001 and R-0039 (across capabilities, 1.1.1 and 2.3.1: 0.88, 0.85) | Token Jaccard; no other pair reaches 0.7 either way |
| reads-like-other-capability | R-0031 | Under 2.2.1 Directory publishing, but its words (remittance, advice, payment) are those of 3.2 Payment and 3.2.1 Remittance advice |
| flow-link-broken | R-0033 | "FL-99" is not in the Flow Inventory. Every other flow cell names a flow by its reference (FL-01, FL-03, FL-05) or its name |
| new-for-new-blank | R-0010, R-0034, R-0056 | |
| person-name | R-0038 | Technical Inventory Item holds the invented name "Marisol Okafor" |
| formula-text | R-0050 | The requirement starts with "=" |
| capability-partly-struck | R-0037, R-0038 | 2.3.2 is partly struck |

## Feature proposals (design 5.2), Dev rows in scope with no feature

| Rule | Rows | Suggested name |
|---|---|---|
| 1 Feature column, same epic | R-0001, R-0002, R-0003 | Unified enrollment intake |
| 1 | R-0013, R-0014 (R-0015 is Config, so not offered) | ID card file |
| 1 | R-0020, R-0021 | Provider credential tracking |
| 1 | R-0035, R-0036 | Referral intake |
| 1 | R-0054, R-0055 | Remittance file |
| 2 Technical inventory item, same epic | R-0005, R-0006 | Document capture engine (R-0052 has the same item in another epic) |
| 2 | R-0022, R-0023 | Credentialing database |
| 2 | R-0029, R-0030, R-0032 | Directory publisher |
| 3 Flow, same epic | R-0007, R-0008 | Eligibility verification nightly |
| 4 Same capability node | R-0041 to R-0049 (9 rows on 3.1.1, so similar wording is offered inside: R-0041 and R-0042; R-0043, R-0044 and R-0047; R-0047 and R-0048) | Electronic claim receipt |

Other Dev rows fall to rule 4 alone. R-0016 and R-0018 are under descoped capabilities and are not offered.

## Feature form template

`feature-form-template.docx` headings and the block each should take: Overview of the feature (summary), Sign-off and approval (sign-off), Business requirements (requirements), Process flows and callouts (future-state process), Estimate (size), Delivery notes for the vendor (matches nothing: "To be completed by the team"), Open questions and assumptions (assumptions), Current system and what changes (what is new), Jira stories (Jira). Nothing is left for "Added by Document Forge".

Rows with assumption or question notes for the form: R-0001 ("Assumption: ..."), R-0020 ("Open question: ...?"), R-0051 ("Assumption: ..."), R-0057 ("TBC ...?").

## Wave 2: flow files (Register > Flows)

The callout rule is ASSUMED until the team's real flow files arrive (design 13.1): a callout is a shape whose text holds the marker (tech-dev, also tech dev or techdev, any case); its reference is the first white-space token after the marker that holds a digit, with a trailing : ; , . or ) dropped, or none. `FLOW_FILES` in `server/src/reqregister/fixture.ts` lists every shape with the text the intake reader gives and the callout it should be; `seedFlows` stores exactly these.

| File | Matches | Callouts (reference: text) |
|---|---|---|
| flows/FL-01-enrollment-intake.drawio | FL-01 Enrollment intake to eligibility (cited by R-0001 to R-0003, R-0005, R-0006) | TD-012: "tech-dev TD-012: one intake queue for portal and paper applications"; #14: "Tech Dev #14 assign a tracking number on receipt"; 15: "TECHDEV 15 - read the scanned application and fill the member fields"; no reference: "tech-dev: keep the scanned image with the member record" (kept and flagged) |
| flows/FL-04-credentialing.drawio | FL-04 Provider credentialing (cited by R-0020 to R-0023) | Page Credentialing: TD-020 (label in markup `<b>tech-dev</b> TD-020 <i>...</i>`, read as "tech-dev TD-020 track licence number, state and expiry"); TD-021 "warn 90 days before a licence expires". Page Verification (compressed): TD-021 again "tech dev TD-021 record the date and source of each verification" (one reference used twice); TD-030, label `=SUM(A1:A9) <b>tech-dev</b> TD-030 <i>store each verification letter</i>` (markup AND a formula-like start in one shape), read as "=SUM(A1:A9) tech-dev TD-030 store each verification letter" (safeCell in every Excel file) |
| flows/FL-06-referral.drawio | FL-06 Specialist referral (cited by R-0035 to R-0037) | TD-40 "tech-dev TD-40 check the specialist is in network"; 41 "Tech-Dev ref 41: route referrals that need prior authorisation" |
| flows/whiteboard-sketch.drawio | none (left "not matched" for a person) | TD-900 "tech-dev TD-900 a dashboard nobody asked for" |

Every file also has ordinary shapes (and connectors) and the synthetic line, which are not callouts. Flows in the inventory with no file: FL-02, FL-03, FL-05, FL-07, FL-08.

## Wave 2: current-system baseline (Register > Baseline)

Word for word (Description equal to the register row's requirement, byte for byte; Carried): R-0001 (LEG-101), R-0002, R-0003, R-0009 (LEG-106), R-0013, R-0014, R-0020, R-0021, R-0022, R-0029, R-0030, R-0035, R-0036, R-0054, R-0055. Near copies (a few words changed; Changed at a threshold up to the lowest score), with the token Jaccard of the check (`lintTokens`, `jaccard`): R-0005 0.86, R-0007 0.92, R-0017 0.60, R-0023 0.58, R-0034 0.92, R-0037 0.90, R-0057 0.91, R-0058 0.80. Unrelated: LEG-701 to LEG-714, the item keyed `=1+1`, LEG-716, LEG-717 (best score against any row 0.15).

Traps (the runner-up row of a word for word item, measured): LEG-101 also scores 0.88 against R-0039 (a near-duplicate of R-0001 in the register); LEG-106 scores 0.90 against R-0010 (near-duplicate of R-0009); LEG-401 scores 0.90 against R-0032 (near-duplicate of R-0029). A rule that tags the best match only must still pick the exact row. Every other runner-up is at most 0.46 (LEG-601 against R-0031). Hostile cells: a Summary `=SUM(1,2)` and Description `=HYPERLINK(...)` (LEG-709), `+cmd|...` (LEG-710), `@SUM(A1:A3)` (LEG-711), `-2+3` (LEG-712), script and markup (LEG-713), a Description starting with a tab with two line breaks inside (LEG-714; an .xlsx keeps line breaks as LF only), a Key cell `=1+1`, emoji and curly quotes (LEG-716).

Old feature names (Feature column): Legacy enrollment intake (LEG-101 to LEG-106, LEG-701, LEG-703), Card vendor feed, Provider licence tracking, Directory export, Referral desk, Remittance run. Features that existed before, once the synthetic proposals are confirmed as features: rows R-0001 to R-0003 (Unified enrollment intake) all match Legacy enrollment intake; R-0013 and R-0014 (ID card file) match Card vendor feed; R-0020 and R-0021 (Provider credential tracking) match Provider licence tracking; R-0035 and R-0036 (Referral intake) match Referral desk; R-0054 and R-0055 (Remittance file) match Remittance run.

`seedBaseline` stores the mapping confirmed (Key, Description as the text, Feature as the group) and the 40 items with ids B-0001 to B-0040 in sheet order, the text exactly as typed; no tag and no feature link.
