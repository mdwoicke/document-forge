!title Functional Requirements Document
!subtitle VCDP Eligibility Feed: UEP to DENTRAC
!meta Cedar Ridge Dental Administrators
!meta VCDP Eligibility Feed Modernization
!meta Version 1.0
!meta Issue date: 13 November 2026
!meta Synthetic test document. Not real programme data.
!pagebreak

# 1. Document Control

<!-- widths: 12,18,25,45 -->
| Version | Date | Author | Summary of Changes |
|---|---|---|---|
| 0.2 | 6 November 2026 | Keiko Danvers, Integration Architect | Validation, crosswalk and acknowledgement sections drafted. |
| 0.5 | 10 November 2026 | Jordan Pike, Senior Business Analyst | Traceability to BRD version 1.0 added; error code table added. |
| 1.0 | 13 November 2026 | Jordan Pike, Senior Business Analyst | Issued for design and test planning. |

# 2. Purpose and Scope

This document turns the business requirements in the BRD (version 1.0, 2 November 2026) into functional requirements for the inbound VCDP enrollment feed. Each functional requirement traces to one or more business requirements. It covers file receipt, validation, transformation, loading to DENTRAC, acknowledgements, error handling, reconciliation and monitoring. The conversion load and the parallel run are covered in a separate cutover plan.

The component names used here are working names: the Enrollment Intake Service (EIS) is the new Cedar Ridge service that receives, validates and transforms the feed; the Identity Crosswalk Store (ICS) holds the VEES to EPID crosswalk; the DENTRAC Member Update Interface (MUI) is the existing DENTRAC batch and online update entry point.

# 3. Processing Overview

1. UEP places the daily change file in the SXG inbound folder for VCDP.
2. EIS polls SXG, moves the file to a landing area and registers it.
3. EIS runs file-level checks: name, header, sequence, trailer counts.
4. EIS runs record-level schema and business validation.
5. EIS applies the reject threshold and decides whether the file is accepted, accepted with errors, or rejected.
6. EIS sends the file-level acknowledgement.
7. EIS translates each accepted record: EPID to DENTRAC member key through ICS, tier code to DENTRAC benefit plan, dates and dependant links.
8. EIS hands translated records to MUI for loading, in the order terminations, changes, adds.
9. EIS sends the record-level acknowledgement after loading completes.
10. EIS writes the daily reconciliation report.

# 4. Functional Requirements

## 4.1 File Receipt

<!-- widths: 12,66,22 -->
| FR ID | Requirement | Traces To |
|---|---|---|
| FR-001 | EIS shall poll the SXG inbound folder /vcdp/enroll/in every 30 minutes from 05:00 to 23:00 Eastern Time. | BR-002 |
| FR-002 | EIS shall accept a file only when its name matches VCDP_ENR_{type}_{CCYYMMDD}_{nnn}.{ext}, where type is D (daily) or F (full audit), nnn is the file sequence within the day and ext is txt or json. | BR-006, IR-001 |
| FR-003 | EIS shall move each file to the landing area and record file name, size in bytes, SHA 256 checksum, arrival timestamp and SXG transfer id in the file register before any validation starts. | BR-004 |
| FR-004 | EIS shall raise a missing-file alert to the Enrollment Operations queue at 09:00 Eastern Time on a business day when no daily change file has been registered since 05:00. | BR-005 |
| FR-005 | EIS shall treat a second daily change file with the same file date and sequence number as a duplicate and reject it with file error code F105. | BR-003 |

## 4.2 File-Level Validation

<!-- widths: 12,66,22 -->
| FR ID | Requirement | Traces To |
|---|---|---|
| FR-006 | EIS shall reject the file with code F101 when the first record is not a header (HDR) or the last record is not a trailer (TRL). | BR-007 |
| FR-007 | EIS shall reject the file with code F102 when the trailer member count does not equal the number of MBR records. | BR-008 |
| FR-008 | EIS shall reject the file with code F103 when the header sequence number is not the last accepted sequence number for that file type plus one. A file with a sequence number more than one ahead shall be held, not rejected, for up to 4 hours waiting for the missing file. | BR-009 |
| FR-009 | EIS shall reject the file with code F104 when the header environment indicator is T (test) and the file arrived in the production folder. | BR-007 |
| FR-010 | After record validation, EIS shall reject the whole file with code F110 when more than 2.0% of MBR records have at least one error. When 2.0% or fewer fail, the file status shall be Accepted with Errors. | BR-010 |

## 4.3 Record-Level Validation

Record-level validation applies the rules in section 5 to every MBR record. A record may fail more than one rule; every failure is reported in the record-level acknowledgement.

<!-- widths: 12,66,22 -->
| FR ID | Requirement | Traces To |
|---|---|---|
| FR-011 | EIS shall check every MBR field for presence, length, data type and allowed values as defined in the next-generation layout workbook. | BR-007, BR-011 |
| FR-012 | EIS shall reject an MBR record whose coverage effective date is later than its coverage end date with code R210. | BR-012 |
| FR-013 | EIS shall reject an MBR record whose effective date is more than 180 days before the header file date with code R220. | BR-025 |
| FR-014 | When two MBR records in the same file have the same EPID and transaction type, EIS shall keep the record with the higher record sequence number and reject the other with code R230. | BR-013 |
| FR-015 | EIS shall reject a dependant MBR record with code R240 when the sponsor EPID is blank, unknown to ICS, or the sponsor has no active coverage on the dependant's effective date. | BR-026 |
| FR-016 | EIS shall reject an MBR record with code R250 when its EPID is linked in ICS to a different VEES member number and the identity merge flag is not Y. | BR-018 |

## 4.4 Transformation

<!-- widths: 12,66,22 -->
| FR ID | Requirement | Traces To |
|---|---|---|
| FR-017 | EIS shall look up the DENTRAC member key for each EPID in ICS. When no entry exists and the transaction type is ADD, EIS shall request a new DENTRAC member key from MUI and write the new pair to ICS. | BR-014, BR-015 |
| FR-018 | When no ICS entry exists for a CHG or TRM record, EIS shall reject the record with code R260 and write a crosswalk exception to the Enrollment Operations exception queue. | BR-017 |
| FR-019 | EIS shall map the UEP tier code to the DENTRAC benefit plan code using the tier mapping table in section 6.2. | BR-019 |
| FR-020 | EIS shall map the UEP relationship code to the DENTRAC relationship code using the code set table in the next-generation layout workbook. | BR-026 |
| FR-021 | EIS shall set the DENTRAC coverage end date to the last day of the month of the UEP coverage end date. | BR-021 |
| FR-022 | For a TRM record of a sponsor, EIS shall generate a TRM for every linked dependant whose continuation indicator is not Y, with the same coverage end date. | BR-027 |
| FR-023 | EIS shall generate a termination for a dependant child at the end of the month in which the child reaches the age-out age. | BR-028 |

## 4.5 Load

<!-- widths: 12,66,22 -->
| FR ID | Requirement | Traces To |
|---|---|---|
| FR-024 | EIS shall pass accepted records to MUI in the order TRM, CHG, ADD and, within each transaction type, in record sequence order. | BR-030 |
| FR-025 | For CHG records, EIS shall send MUI only the fields whose values differ from the current DENTRAC record. Blank optional fields in a CHG record mean no change. | BR-031 |
| FR-026 | Files registered between 05:00 and 01:00 shall be loaded in the next DENTRAC overnight batch. Files registered after 01:00 shall be loaded through the MUI online service at no more than 35 transactions per second. | BR-029 |
| FR-027 | When MUI returns an error for a record, EIS shall mark the record as rejected with code L300 plus the MUI return code, and include it in the record-level acknowledgement. | BR-033 |
| FR-028 | When a retroactive TRM ends coverage before the date of service of one or more paid claims, EIS shall write one recovery work item per claim to the Claims Operations queue. | BR-044 |

## 4.6 Acknowledgements

<!-- widths: 12,66,22 -->
| FR ID | Requirement | Traces To |
|---|---|---|
| FR-029 | EIS shall write a file-level acknowledgement within 30 minutes of registering a file, named VCDP_ACK_F_{original file name without extension}.txt. | BR-032 |
| FR-030 | The file-level acknowledgement shall contain the original file name, file date, sequence number, status (A accepted, E accepted with errors, R rejected), file error code if rejected, member records received, member records failing validation and the timestamp it was created. | BR-032 |
| FR-031 | EIS shall write a record-level acknowledgement after MUI loading completes, named VCDP_ACK_R_{original file name without extension}.txt, with one line per rejected record. | BR-033 |
| FR-032 | Each record-level acknowledgement line shall contain the record sequence number, EPID, transaction type, field name in error, error code and error description from section 7. | BR-033 |
| FR-033 | EIS shall place acknowledgement files in the SXG folder /vcdp/enroll/ack. | IR-002 |

## 4.7 Error Handling and Resubmission

<!-- widths: 12,66,22 -->
| FR ID | Requirement | Traces To |
|---|---|---|
| FR-034 | EIS shall accept a corrected record for a previously rejected record in any later daily change file. The corrected record shall carry the same EPID and the resubmission indicator Y. | BR-035 |
| FR-035 | When a resubmitted record is accepted, EIS shall close the open rejection for that EPID and transaction type. | BR-035 |
| FR-036 | EIS shall list open rejections older than 2 business days on the daily reconciliation report. | BR-034 |
| FR-037 | EIS shall allow an Enrollment Operations supervisor to release a held file (see FR-008) or to cancel it with a reason. | BR-009 |

## 4.8 Reconciliation

<!-- widths: 12,66,22 -->
| FR ID | Requirement | Traces To |
|---|---|---|
| FR-038 | EIS shall produce the daily reconciliation report at 07:00 Eastern Time covering all files registered in the previous 24 hours. | BR-036, IR-003 |
| FR-039 | For each file the report shall show records received, failed validation, accepted, loaded, rejected by MUI and the difference between accepted and loaded. Any non-zero difference shall be shown in red. | BR-036 |
| FR-040 | EIS shall compare the monthly full audit file with DENTRAC on EPID, tier, effective date, end date and sponsor EPID and produce a mismatch extract. | BR-037 |
| FR-041 | EIS shall not load any record from the monthly full audit file. | BR-037 |

## 4.9 Monitoring

<!-- widths: 12,66,22 -->
| FR ID | Requirement | Traces To |
|---|---|---|
| FR-042 | EIS shall raise an alert when a file has been registered for more than 2 hours without a file-level acknowledgement. | NFR-001 |
| FR-043 | EIS shall write an audit log entry for every read of a member record, crosswalk entry or acknowledgement line, with user or service account, timestamp and action. | NFR-005 |
| FR-044 | EIS shall show each file's status (registered, validating, held, accepted, accepted with errors, rejected, loading, loaded, acknowledged) on the Enrollment Operations status page. | BR-038 |

# 5. Validation Rules

<!-- widths: 10,20,50,20 -->
| Rule | Field | Check | Error Code |
|---|---|---|---|
| V01 | Transaction Type | Must be ADD, CHG or TRM. | R201 |
| V02 | EPID | Required, 10 digits, numeric, first digit not 0. | R202 |
| V03 | Last Name | Required, 1 to 35 characters. | R203 |
| V04 | Date of Birth | Required, valid CCYYMMDD date, not in the future, not before 19000101. | R204 |
| V05 | Tier Code | Required for ADD; must be T1, T2, T3 or T4. | R205 |
| V06 | Coverage Effective Date | Required, valid date. | R206 |
| V07 | Coverage End Date | Optional; when present must be a valid date or 99991231. | R207 |
| V08 | Relationship Code | Required; SELF for sponsors; SP, CH, or OD for dependants. | R208 |
| V09 | Sponsor EPID | Required when Relationship Code is not SELF. | R209 |
| V10 | Dates | Effective date not later than end date. | R210 |
| V11 | Dates | Effective date not more than 180 days before file date. | R220 |
| V12 | Duplicates | Same EPID and transaction type appears twice in one file. | R230 |
| V13 | Continuation Indicator | Y, N or blank. | R211 |
| V14 | ZIP Code | 5 digits, or 9 digits without hyphen. | R212 |

# 6. Transformation Rules

## 6.1 Identity Crosswalk

The Identity Crosswalk Store keeps one row per person with: EPID, VEES member number, VEES suffix, DENTRAC member key, date linked, source (CONVERSION, FEED or MANUAL) and the user who made a manual link. The conversion load fills the store from the NVCA one-time crosswalk file. After conversion, a new ADD creates a row with no VEES member number.

An EPID may be linked to only one DENTRAC member key. When NVCA merges two identities, the MBR record carries the identity merge flag Y and the prior EPID; EIS moves the DENTRAC member key of the prior EPID to the surviving EPID and closes the prior row with an end date.

## 6.2 Tier Mapping

<!-- widths: 18,26,18,38 -->
| UEP Tier Code | Tier Name | DENTRAC Plan | VEES Coverage Code (conversion only) |
|---|---|---|---|
| T1 | Preventive | VCD01 | 1 |
| T2 | Basic Restorative | VCD02 | none |
| T3 | Comprehensive | VCD03 | 2 |
| T4 | Comprehensive Plus Prosthodontics | VCD04 | none |

## 6.3 Date Rules

- Dates in the feed are CCYYMMDD in Eastern Time.
- An end date of 99991231 means open-ended coverage and is stored as 12/31/9999 in DENTRAC.
- For a TRM record, the coverage end date is required.

# 7. Error Codes

<!-- widths: 12,18,70 -->
| Code | Level | Description returned to NVCA |
|---|---|---|
| F101 | File | Header or trailer record missing or out of place. |
| F102 | File | Trailer member count does not match the number of member records. |
| F103 | File | File sequence number is out of order. |
| F104 | File | Test file received in the production folder. |
| F105 | File | Duplicate file: a file with this date and sequence number was already received. |
| F110 | File | Too many member records failed validation; the whole file was rejected. |
| R201 | Record | Transaction type is not ADD, CHG or TRM. |
| R202 | Record | EPID is missing or not a valid 10-digit number. |
| R203 | Record | Last name is missing or too long. |
| R204 | Record | Date of birth is missing or not a valid date. |
| R205 | Record | Tier code is missing or not valid. |
| R206 | Record | Coverage effective date is missing or not valid. |
| R207 | Record | Coverage end date is not a valid date. |
| R208 | Record | Relationship code is not valid. |
| R209 | Record | Sponsor EPID is required for a dependant. |
| R210 | Record | Coverage effective date is after the coverage end date. |
| R211 | Record | Continuation indicator is not Y, N or blank. |
| R220 | Record | Effective date is too far in the past; use the manual eligibility correction process. |
| R230 | Record | Duplicate record for this EPID and transaction type in the same file. |
| R240 | Record | Sponsor is unknown or has no active coverage on the dependant's effective date. |
| R250 | Record | EPID is already linked to a different member and no identity merge was flagged. |
| R260 | Record | No crosswalk entry exists for this EPID. |
| L300 | Load | DENTRAC could not apply the record; see the return code. |

# 8. Open Items

1. The dependant age-out age is not yet confirmed by NVCA (BRD open question 3). FR-023 cannot be built until it is.
2. The tier mapping for VEES coverage code 3 (Interim) has not been agreed.
3. Whether the file-level acknowledgement is required for the monthly full audit file has not been agreed.
