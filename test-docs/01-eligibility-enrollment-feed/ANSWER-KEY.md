# Answer key: pack 01, VCDP Eligibility Feed Modernization

Synthetic test document. Not real programme data. The flaws listed here are deliberate. None of them is labelled in the documents.
<!-- dangling: BR-044 -->

## Requirement counts

- **BRD version 1.0: 54 requirements.** <!-- count BRD v1.0: 54 --> BR-001 to BR-040 (40), NFR-001 to NFR-007 (7), DR-001 to DR-004 (4), IR-001 to IR-003 (3).
- **BRD version 2.0: 55 requirements.** <!-- count BRD v2.0: 55 -->
- **FRD: 44 functional requirements**, FR-001 to FR-044. <!-- count FRD: 44 -->
- **Requirements tracker: 52 rows.** <!-- count tracker: 52 --> 48 match BRD ids, 4 are candidates not in the BRD v1.0 (BR-041, BR-042, BR-044, BR-045).

## Planted flaws in BRD version 1.0

**Vague (5):** BR-011 ("in a robust manner", no rule list), BR-024 ("as soon as practical", no channel or content), BR-038 ("user-friendly dashboard"), NFR-006 ("scalable to support future growth", no figure), DR-002 ("kept up to date", no trigger, timing or owner). IR-001 is also ambiguous: "pipe-delimited text or JSON" without saying who chooses (BRD open question 4).

**Conflicting (2 pairs inside the BRD, 1 across documents):**
- BR-022 (accept retroactive changes up to 12 months back) against BR-025 (reject anything more than 180 days back).
- BR-021 (terminations take effect on the last day of the month) against DR-003 (store end dates exactly as sent, no rounding to month end). The FRD implements BR-021 in FR-021, so it builds the conflict in.
- BR-039 (30-day parallel run) against kickoff decision 3 (60 days, two monthly full audit files).

**Duplicated (2 pairs):** BR-036 and IR-003 (daily reconciliation report per file); BR-015 and DR-002 (maintain the crosswalk).

**Missing an owner (3):** BR-017 (crosswalk exceptions "shall be reviewed and resolved", passive, no actor; answered by kickoff decision 2: NVCA Identity Management); BR-034 ("Rejected records shall be worked within two business days": by Cedar Ridge or by NVCA?); DR-002 (who keeps the crosswalk up to date). The tracker leaves the owner blank for BR-017 and BR-034.

**Missing a rule (3):** BR-013 ("handled according to the duplicate rules"; the rules are nowhere in the BRD; the FRD invents one in FR-014); BR-028 ("apply the dependant age-out rule", no age, no disabled-dependant exception; BRD open question 3, FRD open item 1); BR-020 ("the tier mapping agreed with NVCA"; the mapping is not in the BRD and the FRD table in 6.2 has no row for VEES coverage code 3, Interim, which about 1,900 members hold).

**Compound, less hidden:** BR-010 (whole-file threshold and partial load in one sentence), NFR-004 (in transit and at rest; files, crosswalk and acknowledgements), NFR-005 (logging and 6-year log retention), BR-032 (acknowledge and give a reason).

**Gaps the BRD v1.0 never covers:** holiday handling (open question 1; answered by kickoff decision 1; tracker candidate BR-041; added as BR-041 in v2); test-file protection (tracker BR-042, FRD FR-009; added in v2); duplicate-file detection (only FR-005 by date and sequence; content check added as BR-043 in v2); acknowledgement timing (no BR gives a time; FR-029 says 30 minutes, NFR-001 implies 2 hours); who approves the switch-off in BR-040 (the stakeholder table says the Executive Sponsor signs off cutover; the requirement does not); what happens to the 1,900 Interim members at conversion.

## Correct decomposition of the biggest requirement

**BR-029 "The plan shall process eligibility updates within one business day of receipt."** The actor is "the plan", not the system; "process" hides five steps; "receipt" and "business day" are not defined for files arriving after the 01:00 batch cut-off or on a holiday. It should become:

1. **Receive:** register the file from SXG within one polling interval of arrival, with name, size, count and arrival time (BR-002 to BR-006; FR-001 to FR-005).
2. **Validate:** file-level checks (naming, header and trailer, sequence, test indicator) then record-level schema and business rules, then the whole-file threshold (BR-007 to BR-013; FR-006 to FR-016).
3. **Transform:** EPID to DENTRAC member key through the crosswalk, tier code to DENTRAC plan, relationship and dates, dependant cascade on sponsor termination (BR-014 to BR-028; FR-017 to FR-023).
4. **Load:** into DENTRAC in the overnight batch, or through the online service at no more than 40 transactions a second after the cut-off, in the order terminations, changes, adds (BR-030, BR-031, constraint in section 12; FR-024 to FR-027).
5. **Acknowledge:** file-level acknowledgement (FR-029, 30 minutes) and record-level acknowledgement after load (FR-031), both through SXG (BR-032, BR-033, IR-002).

Each child needs its own measurable time limit; together they must fit inside "one business day", with NFR-001 (2 hours to file-level acknowledgement) as one of them. The holiday rule (kickoff decision 1) defines the business day.

## Traceability findings (FRD against BRD v1.0)

- **Business requirements with no functional requirement (17):** <!-- untraced: BR-001, BR-016, BR-020, BR-022, BR-023, BR-024, BR-039, BR-040, NFR-002, NFR-003, NFR-004, NFR-006, NFR-007, DR-001, DR-002, DR-003, DR-004 --> BR-001, BR-016, BR-020, BR-022, BR-023, BR-024, BR-039, BR-040, NFR-002, NFR-003, NFR-004, NFR-006, NFR-007, DR-001, DR-002, DR-003, DR-004. BR-016 (claims history follows the EPID, so frequency limits and annual maximums carry over) is the most expensive miss.
- **Wrong trace:** FR-028 (recovery work item per paid claim after a retroactive termination) traces to BR-044, which the BRD does not define. The tracker's BR-044 is an ID card trigger. The correct trace is BR-023.
- **FRD contradicts its source:** FR-008 holds an out-of-sequence file for 4 hours where BR-009 says reject; FR-021 rounds end dates to month end against DR-003; FR-013 enforces 180 days, so BR-022's 12 months is silently dropped.
- **FRD internal gaps:** validation rule V14 returns error code R212, which is missing from the error code table in section 7; FR-023 cannot be built (no age-out age); the tier mapping has no row for VEES code 3.

## Other documents

- **Tracker against BRD:** BR-010 says "more than 3%" where the BRD says 2%; the tracker omits BR-011, BR-013, BR-028, NFR-003, NFR-006 and DR-002 (the weakest rows); it adds candidates BR-041 (holiday), BR-042 (test files), BR-044 (ID card trigger, which the BRD puts out of scope in 3.2) and BR-045 (EPID masking on outbound reports); a comment on DR-003 asks whether it clashes with BR-021.
- **Kickoff notes:** answer BRD open question 1 (holiday files are loaded with the next business day's files; no missing-file alert on holidays) and open question 2 (NVCA Identity Management owns crosswalk exceptions). They contradict BR-039 (parallel run 60 days, not 30). The retroactive window, JSON and age-out are raised but left open.
- **Next-generation layout:** the Legacy to NextGen Mapping sheet is deliberately incomplete. No rule and no owner for Facility Code to Care Region Code and Eligibility Category to Eligibility Reason Code; Suffix to Relationship Code and Sponsor EPID is open (two possible sources); Student Indicator has no target at all; Handicap Indicator is "probably direct"; Preferred Language is blank; Home Phone and Last Update User have no owner. Code Sets: gender X and relationship OD have no DENTRAC value; Email has no DENTRAC field; Disabled Dependant Indicator exists with no rule.
- **Current-generation spec, for carried / changed / new tagging:** nightly full replacement file with compare (changed to daily change-only with transaction types); missing members become terminations (removed: terminations are explicit); suffix-based dependants (changed to sponsor EPID); all fields overwritten on change (changed: BR-031); retroactive changes keyed by hand (changed: BR-022 to BR-025); errors e-mailed weekly, no acknowledgement (new: BR-032, BR-033, BR-035); PGP over a dedicated link (changed: SXG); completeness check and short-file safeguard (carried, extended by BR-008 and BR-009); scheduling at 01:30 (carried for the load step); retention 7 years for reports (carried in NFR-007).

## Version 1.0 to version 2.0 changes

Generated by `build-test-docs.ts` from the same patch list that builds the version 2.0 document, and checked by re-parsing both documents. 5 requirements reworded, 3 added, 2 removed, 3 document-control edits. Requirement count: 54 in version 1.0, 55 in version 2.0. Every other paragraph, heading and table cell is unchanged; no requirement was renumbered.

### Reworded (5)

| Req ID | Section | Version 1.0 | Version 2.0 | What changed | Token similarity |
|---|---|---|---|---|---|
| BR-002 | 7.1 File Receipt and Scheduling | The system shall check SXG for new enrollment files every 30 minutes between 05:00 and 23:00 Eastern Time, seven days a week. | The system shall check SXG for new enrollment files every 15 minutes between 05:00 and 23:00 Eastern Time, seven days a week. | Polling interval shortened from 30 to 15 minutes (NVCA request recorded in the tracker). | 0.90 |
| BR-010 | 7.2 File and Record Validation | The system shall reject the whole file when more than 2% of its member records fail validation; otherwise the valid records shall be loaded and the failed records rejected individually. | The system shall reject the whole file when more than 5% of its member records fail validation; otherwise the valid records shall be loaded and the failed records rejected individually. | Whole-file reject threshold raised from more than 2% to more than 5% of member records. | 0.90 |
| BR-017 | 7.3 Identity and Crosswalk | Crosswalk exceptions found during the daily load shall be reviewed and resolved before the next daily file is processed. | Crosswalk exceptions found during the daily load shall be reviewed and resolved by NVCA Identity Management before the next daily file is processed. | Owner added (kickoff decision 2): NVCA Identity Management. | 0.81 |
| BR-022 | 7.5 Retroactive Eligibility | The system shall accept retroactive additions, changes and terminations with an effective date up to 12 months before the file date. | The system shall accept retroactive additions, changes and terminations with an effective date up to 180 days before the file date. | Retroactive window cut from 12 months to 180 days, removing the conflict with BR-025. | 0.75 |
| BR-039 | 7.11 Parallel Run and Cutover | The VEES extract and the new feed shall run in parallel for 30 calendar days before the VEES extract is switched off, with a daily comparison of the DENTRAC results produced by each. | The VEES extract and the new feed shall run in parallel for 60 calendar days, covering two monthly full audit files, before the VEES extract is switched off, with a daily comparison of the DENTRAC results produced by each. | Parallel run extended from 30 to 60 days (kickoff decision 3). | 0.69 |

### Added (3)

| Req ID | Section | Placed after | Priority | Text | Why |
|---|---|---|---|---|---|
| BR-041 | 7.1 File Receipt and Scheduling | BR-006 | Must | The system shall register and acknowledge a file that arrives on a federal holiday observed by NVCA, load it to DENTRAC with the next business day's files, and not raise the missing-file alert on a federal holiday. | Holiday rule (kickoff decision 1; tracker candidate BR-041). |
| BR-042 | 7.2 File and Record Validation | BR-009 | Must | The system shall never load to production DENTRAC a file whose header environment indicator is T (test). | Test file rule (tracker candidate BR-042; already in FRD FR-009). |
| BR-043 | 7.2 File and Record Validation | BR-008 | Must | The system shall reject a file whose content is identical to a file already accepted in the previous 30 days. | Duplicate file detection by content (new; FRD FR-005 only checks date and sequence). |

### Removed (2)

| Req ID | Section | Version 1.0 text | Why |
|---|---|---|---|
| BR-038 | 7.10 Reconciliation and Reporting | Enrollment Operations shall have a user-friendly dashboard showing the status of each file. | Vague "user-friendly dashboard" requirement removed (FRD FR-044 now traces to nothing). |
| IR-003 | 10. Interface Requirements | The system shall send NVCA and Enrollment Operations a daily reconciliation report giving, per file, the records received, accepted, rejected and loaded. | Duplicate of BR-036 removed. |

### Document-control edits (not requirement changes)

- Title page: "Version 1.0" became "Version 2.0". Version number.
- Title page: "Issue date: 2 November 2026" became "Issue date: 7 December 2026". Issue date.
- 1.1 Revision History: new row for version 2.0. Revision history row for version 2.0.

### Knock-on effects a change ripple should surface

- FR-001 still polls every 30 minutes (BR-002 now says 15).
- FR-010 still rejects at more than 2.0% (BR-010 now says 5%).
- FR-044 traces to BR-038 and FR-038 traces to IR-003; both requirements are gone.
- BR-022 now agrees with BR-025 and FR-013 (180 days); the 12-month conflict is resolved.
- The open questions table in section 14 was not updated: questions 1 and 2 are still listed as open although BR-041 and the new BR-017 answer them.
- BR-021 against DR-003 (month-end against as-sent end dates) is still unresolved in version 2.0.
- BR-043 overlaps FRD FR-005 (duplicate by date and sequence) but checks content, so FR-005 is incomplete rather than wrong.

## Also present, not planted

Findings a careful reviewer (or the app) may raise that were not designed as test flaws. Do not score them as false positives.

- FR-026's branch for files "registered after 01:00" can never fire for daily files, because FR-001 polls only from 05:00 to 23:00. FR-026 also uses 35 transactions a second where the BRD constraint allows 40 (inside the limit, but unexplained).
- Retention differs by object: NFR-005 keeps access logs 6 years, NFR-007 keeps files and acknowledgements 7 years. Not a contradiction, but likely to be queried.
- BR-015 limits the crosswalk to members enrolled on or after 1 January 2020; members enrolled earlier have no stated rule.
- BR-003 allows one daily change file per business day, while FR-002 (sequence nnn within the day) and FR-005 imply several files a day are possible.
- The tech spec's short-file safeguard (stop when the count drops by more than 3%) has no counterpart in the next-generation design; a change file has no comparable baseline.
