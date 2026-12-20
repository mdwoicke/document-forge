!title Business Requirements Document
!subtitle VCDP Eligibility Feed Modernization
!meta Cedar Ridge Dental Administrators
!meta Veterans Community Dental Program (VCDP) Operations and Information Technology
!meta Version 1.0
!meta Issue date: 2 November 2026
!meta Synthetic test document. Not real programme data.
!pagebreak

# 1. Document Control

## 1.1 Revision History

<!-- widths: 12,18,25,45 -->
| Version | Date | Author | Summary of Changes |
|---|---|---|---|
| 0.1 | 5 October 2026 | Jordan Pike, Senior Business Analyst | First draft from discovery sessions with VCDP Operations and NVCA enrollment staff. |
| 0.3 | 19 October 2026 | Jordan Pike, Senior Business Analyst | Added identity crosswalk, coverage tier and retroactive eligibility sections after the NVCA data walkthrough. |
| 0.6 | 26 October 2026 | Jordan Pike, Senior Business Analyst | Comments from DENTRAC platform team, Information Security and Claims Operations incorporated. |
| 1.0 | 2 November 2026 | Jordan Pike, Senior Business Analyst | Baseline issued for sign-off and delivery planning. |

## 1.2 Approvals

<!-- widths: 34,22,20,24 -->
| Role | Name | Decision | Date |
|---|---|---|---|
| Executive Sponsor, Vice President Government Programs | Theresa Calloway | Approved | 3 November 2026 |
| Program Director, VCDP Operations | Owen Marchetti | Approved | 3 November 2026 |
| Enrollment Operations Manager | Lucia Brandt | Approved with comments | 4 November 2026 |
| DENTRAC Platform Owner | Samir Okonjo | Approved | 4 November 2026 |
| Information Security Officer | Graham Whitlow | Approved | 5 November 2026 |
| NVCA Enrollment Data Lead (agency reviewer) | Renata Folau | Reviewed, no decision recorded | 6 November 2026 |

## 1.3 Related Documents

- VCDP Enrollment Feed Interface Control Document, draft 0.9, issued by the National Veterans Care Agency (NVCA).
- Technical Specification, VEES Eligibility Extract to DENTRAC, current generation (version 3.2).
- Enrollment feed layout workbooks: legacy VEES fixed-width and next-generation enrollment feed.
- VCDP Requirements Tracker (working spreadsheet held by the project team).
- Functional Requirements Document, VCDP Eligibility Feed, version 1.0.

# 2. Introduction

## 2.1 Purpose

This document sets out the business requirements for replacing the nightly VEES eligibility extract with the next-generation VCDP enrollment feed. It is written for the Cedar Ridge project team, the DENTRAC platform team, Enrollment Operations, Claims Operations and the NVCA enrollment data team. It describes what the business needs. How the feed is built is covered in the Functional Requirements Document and the technical specification that will follow it.

## 2.2 Background

Cedar Ridge Dental Administrators (Cedar Ridge) administers the Veterans Community Dental Program (VCDP) for the National Veterans Care Agency (NVCA) under a multi-year administration agreement. Cedar Ridge enrolls eligible veterans and their eligible dependants, maintains the dental provider network and pays dental claims on DENTRAC, the Cedar Ridge mainframe claims platform.

NVCA decides who is eligible for VCDP. Today NVCA sends eligibility to Cedar Ridge as a nightly full-replacement fixed-width file produced by the Veterans Enrollment and Eligibility System (VEES), NVCA's legacy enrollment system. The file contains every enrolled member, about 362,000 records, every night. DENTRAC compares the file with the previous night's file to work out what changed, then applies the differences.

NVCA is retiring VEES. Its replacement, the Unified Enrollment Platform (UEP), will send an 834-style change feed: adds, changes and terminations only, once per business day, with a monthly full audit file. UEP identifies people by a new Enterprise Person ID (EPID) instead of the VEES member number, introduces four coverage tiers in place of the two VEES coverage codes, allows retroactive changes, and sends dependants as their own members linked to a sponsor. NVCA has told Cedar Ridge that VEES extracts will stop being produced after 30 June 2027.

## 2.3 Problem Statement

The current arrangement has the following problems:

1. Every night Cedar Ridge receives and compares about 362,000 records to find an average of 3,100 real changes. The compare job takes up to four hours and is the longest step in the DENTRAC overnight batch.
2. When the VEES file is late or truncated, the compare job treats missing members as terminations. This happened twice in 2025 and terminated coverage for 11,400 and 2,250 members until the next good file arrived.
3. There is no acknowledgement back to NVCA. Errors are e-mailed weekly as a spreadsheet, and NVCA staff re-key corrections.
4. Retroactive changes are not supported. Enrollment Operations keys them manually in DENTRAC from a weekly NVCA memo, about 140 a week.
5. Dependants are carried under the veteran's member number with a two-digit suffix, so a dependant who becomes a veteran in their own right, or who moves to another sponsor, has to be re-enrolled by hand.

## 2.4 Business Objectives

| Objective | Measure | Target |
|---|---|---|
| Faster eligibility | Time from NVCA sending a change to the change being active in DENTRAC | Same or next business day for 99% of records |
| Fewer wrong terminations | Members terminated in error because of a file problem | Zero |
| Closed-loop errors | Rejected records acknowledged back to NVCA | 100% within the same business day |
| Less manual keying | Retroactive changes keyed by Enrollment Operations | Reduced from about 140 to fewer than 10 a week |
| Clean cutover | Members with matching tier and dates in DENTRAC at the end of the parallel run | 99.8% or better |

# 3. Scope

## 3.1 In Scope

- Receipt of the UEP daily change file and monthly full audit file through the Secure Exchange Gateway (SXG).
- File-level and record-level validation of the new feed.
- Conversion of VEES member numbers to EPIDs, including the identity crosswalk and the one-time conversion of existing DENTRAC members.
- Mapping of the new coverage tiers into DENTRAC benefit plans.
- Retroactive additions, changes and terminations.
- Dependant enrollment linked to a sponsor EPID.
- Loading accepted records to DENTRAC.
- File-level and record-level acknowledgements back to NVCA, error handling and resubmission.
- Daily and monthly reconciliation.
- Parallel run of the VEES extract and the new feed, and cutover.

## 3.2 Out of Scope

- Changes to UEP itself, which NVCA owns.
- Member ID card production. Cards will continue to be triggered by the existing DENTRAC new-member process.
- Provider network and claims outbound feeds (separate projects).
- Changes to the VCDP benefit design or the dental fee schedule.
- Re-adjudication of claims affected by retroactive changes, other than creating work items (see 7.5).

# 4. Stakeholders

<!-- widths: 32,22,46 -->
| Role | Name | Interest and Responsibility |
|---|---|---|
| Executive Sponsor, Vice President Government Programs | Theresa Calloway | Funds the project; final escalation point; signs off cutover. |
| Program Director, VCDP Operations | Owen Marchetti | Owns the business outcome and the relationship with NVCA. |
| Enrollment Operations Manager | Lucia Brandt | Owns day-to-day eligibility work, exceptions and manual corrections. |
| Claims Operations Manager | Victor Amsel | Impact of retroactive terminations on paid claims and recoveries. |
| DENTRAC Platform Owner | Samir Okonjo | Owns DENTRAC member tables and the overnight batch. |
| Integration Architect | Keiko Danvers | Designs the inbound feed, the crosswalk store and the acknowledgement flow. |
| Information Security Officer | Graham Whitlow | Transfer security, encryption, logging and retention. |
| QA Lead | Marisol Venn | Test strategy, parallel run comparison and defect triage. |
| NVCA Enrollment Data Lead | Renata Folau | Owns the UEP feed content and the Interface Control Document. |
| NVCA Identity Management Lead | Desmond Hallward | Owns EPID assignment and identity merges. |
| Senior Business Analyst | Jordan Pike | Author of this document; requirements owner for the project. |

# 5. Current State Summary

VEES produces a fixed-width extract of every enrolled VCDP member at 22:30 Eastern Time each night. The file is 300 bytes per record with a header and trailer. It is sent over a dedicated file transfer link to Cedar Ridge and lands at about 23:45. The DENTRAC overnight batch starts at 01:30. Job DTELG100 compares the new file with the previous night's file. New member numbers become adds, missing member numbers become terminations dated the day before the file date, and changed fields become changes. Dependants are records with the veteran's member number and a suffix from 01 to 09. Coverage is either code 1 (Preventive) or code 2 (Comprehensive); code 3 (Interim) is still present on about 1,900 records created before 2022 and is treated as Comprehensive by DENTRAC.

Rows that fail DENTRAC edits are written to report DTER0410, which Enrollment Operations reads each morning. Errors are sent to NVCA every Monday in a spreadsheet. The full technical description is in the current-generation technical specification.

# 6. Future State Summary

UEP sends a pipe-delimited daily change file (JSON is also offered by NVCA, see IR-001) through SXG by 06:00 Eastern Time each business day, and a full audit file on the first calendar day of each month. Each member record carries a transaction type (add, change or termination), the EPID, the sponsor EPID and relationship for dependants, a coverage tier, effective and end dates and a retroactive indicator. Cedar Ridge validates the file, translates EPIDs and tiers, loads the accepted records to DENTRAC and returns a file-level and a record-level acknowledgement. Rejected records are corrected by NVCA and resent in a later daily file. A daily reconciliation report balances every file from receipt to load.

# 7. Business Requirements

## 7.1 File Receipt and Scheduling

<!-- widths: 12,74,14 -->
| Req ID | Requirement | Priority |
|---|---|---|
| BR-001 | NVCA shall send the VCDP enrollment feed to Cedar Ridge only through the Secure Exchange Gateway (SXG); files sent by e-mail or on removable media shall not be accepted. | Must |
| BR-002 | The system shall check SXG for new enrollment files every 30 minutes between 05:00 and 23:00 Eastern Time, seven days a week. | Must |
| BR-003 | The system shall accept one daily change file per business day and one monthly full audit file on the first calendar day of each month. | Must |
| BR-004 | The system shall record the arrival time, file name, size in bytes and member record count of every file received. | Must |
| BR-005 | The system shall alert Enrollment Operations if the daily change file has not arrived by 09:00 Eastern Time on a business day. | Should |
| BR-006 | The system shall reject a file whose name does not follow the naming convention in the Interface Control Document. | Must |

## 7.2 File and Record Validation

<!-- widths: 12,74,14 -->
| Req ID | Requirement | Priority |
|---|---|---|
| BR-007 | The system shall validate every file against the next-generation layout before any record from it is loaded. | Must |
| BR-008 | The system shall reject the whole file when the trailer member record count does not equal the number of member records in the file. | Must |
| BR-009 | The system shall reject the whole file when the header file sequence number is not exactly one greater than the sequence number of the last accepted file of the same type. | Must |
| BR-010 | The system shall reject the whole file when more than 2% of its member records fail validation; otherwise the valid records shall be loaded and the failed records rejected individually. | Must |
| BR-011 | The system shall validate member records against the VCDP business rules in a robust manner. | Should |
| BR-012 | The system shall reject a member record whose coverage effective date is later than its coverage end date. | Must |
| BR-013 | Duplicate member records within the same file shall be handled according to the duplicate rules. | Must |

## 7.3 Identity and Crosswalk

<!-- widths: 12,74,14 -->
| Req ID | Requirement | Priority |
|---|---|---|
| BR-014 | The system shall identify every member by the Enterprise Person ID (EPID) supplied by NVCA in place of the VEES member number. | Must |
| BR-015 | The system shall maintain a crosswalk between the VEES member number and suffix and the EPID for every member enrolled on or after 1 January 2020. | Must |
| BR-016 | The system shall link claims history held under a VEES member number to the member's EPID, so that frequency limits and annual maximums carry across the change of identifier. | Must |
| BR-017 | Crosswalk exceptions found during the daily load shall be reviewed and resolved before the next daily file is processed. | Must |
| BR-018 | The system shall reject a member record that carries an EPID already linked to a different VEES member number, unless the record is flagged as an identity merge. | Must |

## 7.4 Coverage Tiers and Coverage Dates

<!-- widths: 12,74,14 -->
| Req ID | Requirement | Priority |
|---|---|---|
| BR-019 | The system shall assign each member one of the four VCDP coverage tiers (Preventive, Basic Restorative, Comprehensive, Comprehensive Plus Prosthodontics) from the tier code in the feed. | Must |
| BR-020 | The system shall convert VEES coverage codes to the new coverage tiers during the conversion load, using the tier mapping agreed with NVCA. | Must |
| BR-021 | Coverage terminations shall take effect on the last day of the month in which the termination date falls. | Must |

## 7.5 Retroactive Eligibility

<!-- widths: 12,74,14 -->
| Req ID | Requirement | Priority |
|---|---|---|
| BR-022 | The system shall accept retroactive additions, changes and terminations with an effective date up to 12 months before the file date. | Must |
| BR-023 | When a retroactive termination ends coverage before the date of service of claims already paid for that member, the system shall create a recovery work item for each affected claim. | Must |
| BR-024 | The system shall notify Claims Operations of retroactive changes as soon as practical. | Should |
| BR-025 | The system shall reject a record whose effective date is more than 180 days before the file date, with an error telling NVCA to use the manual eligibility correction process. | Must |

## 7.6 Dependants

<!-- widths: 12,74,14 -->
| Req ID | Requirement | Priority |
|---|---|---|
| BR-026 | The system shall enroll a dependant only when the record carries a sponsor EPID and that sponsor has active VCDP coverage on the dependant's effective date. | Must |
| BR-027 | The system shall terminate a dependant's coverage when the sponsor's coverage terminates, unless the dependant record carries a continuation indicator of Y. | Must |
| BR-028 | The system shall apply the dependant age-out rule. | Must |

## 7.7 Load to DENTRAC

<!-- widths: 12,74,14 -->
| Req ID | Requirement | Priority |
|---|---|---|
| BR-029 | The plan shall process eligibility updates within one business day of receipt. | Must |
| BR-030 | Within a file, the system shall load accepted records to DENTRAC in the order terminations, changes, adds. | Must |
| BR-031 | A change record shall update only the DENTRAC fields that differ from the member's current record; fields that are not sent shall not be blanked. | Should |

## 7.8 Acknowledgements

<!-- widths: 12,74,14 -->
| Req ID | Requirement | Priority |
|---|---|---|
| BR-032 | The system shall return a file-level acknowledgement to NVCA for every file received, stating whether the file was accepted, accepted with errors or rejected, and why. | Must |
| BR-033 | The system shall return a record-level acknowledgement listing every rejected member record with its EPID, record sequence number, error code and a plain-language error description. | Must |

## 7.9 Error Handling and Resubmission

<!-- widths: 12,74,14 -->
| Req ID | Requirement | Priority |
|---|---|---|
| BR-034 | Rejected records shall be worked within two business days. | Must |
| BR-035 | NVCA shall be able to resubmit a corrected record in a later daily change file without resending the rest of the original file. | Must |

## 7.10 Reconciliation and Reporting

<!-- widths: 12,74,14 -->
| Req ID | Requirement | Priority |
|---|---|---|
| BR-036 | The system shall produce a daily reconciliation report that shows, for each file, the member records received, accepted, rejected and loaded to DENTRAC. | Must |
| BR-037 | The system shall compare each monthly full audit file with DENTRAC and report every member whose coverage tier, coverage dates or sponsor link differs. | Must |
| BR-038 | Enrollment Operations shall have a user-friendly dashboard showing the status of each file. | Could |

## 7.11 Parallel Run and Cutover

<!-- widths: 12,74,14 -->
| Req ID | Requirement | Priority |
|---|---|---|
| BR-039 | The VEES extract and the new feed shall run in parallel for 30 calendar days before the VEES extract is switched off, with a daily comparison of the DENTRAC results produced by each. | Must |
| BR-040 | The VEES extract shall be switched off only after the parallel run shows a match rate of at least 99.8% on EPID, coverage tier and coverage dates for 10 consecutive business days. | Must |

# 8. Non-Functional Requirements

<!-- widths: 12,74,14 -->
| Req ID | Requirement | Priority |
|---|---|---|
| NFR-001 | The system shall process a daily change file of up to 25,000 member records from receipt to file-level acknowledgement within 2 hours. | Must |
| NFR-002 | The system shall process a monthly full audit file of up to 450,000 member records within 8 hours. | Must |
| NFR-003 | The inbound feed service shall be available 99.5% of scheduled hours (05:00 to 23:00 Eastern Time, seven days a week), measured monthly. | Must |
| NFR-004 | Enrollment files, crosswalk data and acknowledgements shall be encrypted in transit and at rest. | Must |
| NFR-005 | Every access to member data in the feed, the crosswalk or the acknowledgements shall be logged with the user or service account, the time and the action, and the logs kept for 6 years. | Must |
| NFR-006 | The solution should be scalable to support future growth. | Should |
| NFR-007 | Inbound files and acknowledgement files shall be retained for 7 years from the date received or sent. | Must |

# 9. Data Requirements

<!-- widths: 12,74,14 -->
| Req ID | Requirement | Priority |
|---|---|---|
| DR-001 | The EPID shall be a 10-digit numeric identifier assigned only by NVCA; Cedar Ridge shall not create, change or reuse an EPID. | Must |
| DR-002 | The crosswalk shall be kept up to date. | Must |
| DR-003 | Coverage end dates shall be stored exactly as sent by NVCA, with no rounding to the end of the month. | Must |
| DR-004 | The system shall keep the effective-dated history of coverage tier, coverage dates and sponsor link for each member, so that the coverage on any past date can be reproduced. | Must |

# 10. Interface Requirements

<!-- widths: 12,74,14 -->
| Req ID | Requirement | Priority |
|---|---|---|
| IR-001 | NVCA shall send the daily change file as pipe-delimited text or as JSON, as defined in the VCDP Enrollment Feed Interface Control Document, draft 0.9 or later. | Must |
| IR-002 | Acknowledgement files shall be returned to NVCA through SXG, in the outbound folder that matches the inbound folder of the file being acknowledged. | Should |
| IR-003 | The system shall send NVCA and Enrollment Operations a daily reconciliation report giving, per file, the records received, accepted, rejected and loaded. | Must |

# 11. Assumptions

1. NVCA will deliver UEP test files in the final layout by 15 January 2027.
2. NVCA will supply a one-time crosswalk file of VEES member number and suffix to EPID for every currently enrolled member before the conversion load.
3. The DENTRAC member tables can hold a 10-digit EPID without a change to the claims adjudication programs, which will continue to read the DENTRAC internal member key.
4. A business day is Monday to Friday, Eastern Time.
5. The monthly full audit file is used for reconciliation only and will not be loaded.

# 12. Constraints

- VEES extracts stop after 30 June 2027. Cutover must be complete before then.
- The DENTRAC overnight batch window is 01:30 to 05:30 Eastern Time. Loads outside that window must use the DENTRAC online update service, which is limited to 40 transactions per second.
- SXG is the only file transfer service approved by NVCA for member data.
- DENTRAC code changes are released monthly, on the second Saturday.

# 13. Dependencies

- NVCA Interface Control Document reaching version 1.0 (owner: Renata Folau).
- The crosswalk conversion file from NVCA Identity Management (owner: Desmond Hallward).
- DENTRAC release capacity in the February and March 2027 releases (owner: Samir Okonjo).
- SXG folder and certificate set-up for the new feed (owner: Information Security).

# 14. Open Questions

<!-- widths: 8,62,30 -->
| No. | Question | Raised With |
|---|---|---|
| 1 | How are files handled that arrive on a federal holiday, when NVCA may still send but Cedar Ridge Enrollment Operations is closed? | Owen Marchetti, Renata Folau |
| 2 | Who owns the resolution of crosswalk exceptions: Cedar Ridge Enrollment Operations or NVCA Identity Management? | Lucia Brandt, Desmond Hallward |
| 3 | At what age does a dependant child lose VCDP eligibility, and is there an exception for a disabled dependant? | Renata Folau |
| 4 | Will NVCA send pipe-delimited text, JSON, or both during the parallel run? | Renata Folau, Keiko Danvers |

# 15. Glossary

<!-- widths: 25,75 -->
| Term | Meaning |
|---|---|
| DENTRAC | The Cedar Ridge mainframe claims platform that holds VCDP membership and pays claims. |
| EPID | Enterprise Person ID. NVCA's 10-digit identifier for a person, replacing the VEES member number. |
| Full audit file | A monthly file from UEP listing every enrolled member, used to reconcile DENTRAC with UEP. |
| NVCA | National Veterans Care Agency, the agency that owns VCDP. |
| Retroactive change | A change whose effective date is earlier than the date of the file that carries it. |
| Sponsor | The veteran through whom a dependant is eligible. |
| SXG | Secure Exchange Gateway, the managed file transfer service shared by NVCA and Cedar Ridge. |
| UEP | Unified Enrollment Platform, NVCA's new enrollment system and the source of the next-generation feed. |
| VCDP | Veterans Community Dental Program. |
| VEES | Veterans Enrollment and Eligibility System, NVCA's legacy enrollment system. |
