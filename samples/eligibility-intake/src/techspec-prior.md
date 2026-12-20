!title Technical Specification
!subtitle Eligibility Intake for PlanCore 6 (Pipe-Delimited Batch)
!meta Harborview Health Plan, Core Systems
!meta Document reference: CS-TS-ELG-014
!meta Version 3.2
!meta 14 March 2024
!meta Classification: Internal
!pagebreak

**Document control**

<!-- widths: 12,18,30,40 -->
| Version | Date | Author | Summary of Changes |
|---|---|---|---|
| 3.0 | 2 June 2022 | Senior Developer, Core Systems | Rewritten for PlanCore 6 upgrade. |
| 3.1 | 19 January 2023 | Senior Developer, Core Systems | Added coverage tier 4 and PCP number field. |
| 3.2 | 14 March 2024 | Technical Lead, Core Systems | Reject report moved to the shared mailbox; PGP key rotated. |

<!-- widths: 35,35,30 -->
| Role | Name | Decision |
|---|---|---|
| IT Director, Core Systems | Priya Lindqvist | Approved |
| Enrollment Operations Manager | Rafael Oduya | Approved |
| Information Security Officer | Marcus Teague | Approved |

# 1. Purpose and Scope

## 1.1 Purpose

This specification describes how PlanCore 6 receives, validates and loads inbound eligibility files from employer groups through the clearinghouse, Tidewater Data Exchange. It is the reference for developers maintaining the eligibility intake jobs, for the operations team running them, and for testers verifying changes.

## 1.2 Scope

The specification covers the inbound pipe-delimited eligibility file, the nightly intake batch (jobs ELGIN010 to ELGIN040), the staging and member tables they update, the reject report, and the supporting operational procedures.

It does not cover individual enrollment through the member portal, premium billing, outbound eligibility extracts to vendors, or the direct file feeds from the nine employer groups that do not use the clearinghouse. Those are described in separate specifications.

## 1.3 Audience

- Core Systems developers and technical leads.
- Production operations staff who monitor the nightly batch.
- Enrollment Operations analysts who work the reject report.
- Quality assurance staff testing changes to the intake.

# 2. System Context

## 2.1 Overview

Employer groups upload enrollment changes to the clearinghouse portal. The clearinghouse converts each upload into the Harborview pipe-delimited layout, encrypts it with the plan's PGP public key and places it on the plan's FTP server. PlanCore 6 processes every file waiting on the server once a night.

<!-- widths: 25,75 -->
| Component | Role in the flow |
|---|---|
| Tidewater Data Exchange | Receives files from employer groups, converts them to the plan layout, encrypts and transmits them. |
| Harborview FTP server (HHPFTP01) | Landing area for inbound files. One shared inbound folder for all groups. |
| PlanCore 6 batch | Jobs ELGIN010 to ELGIN040: decrypt, stage, validate, apply and report. |
| PlanCore 6 member tables | MBR_MASTER, MBR_COVERAGE, MBR_ADDRESS and MBR_PCP: the system of record for membership. |
| Enrollment Operations shared mailbox | Receives the reject report each morning. |

## 2.2 Job Flow

1. ELGIN010 (Decrypt and Stage) decrypts every file in the inbound folder and loads each line to the staging table ELG_STAGE with the file name and line number.
2. ELGIN020 (Validate) applies the validation rules in section 5 to each staged row and sets a status of V (valid) or R (rejected) with a reason code.
3. ELGIN030 (Apply) applies every valid row to the member tables in file-name order, then line order.
4. ELGIN040 (Report) produces the reject report and e-mails it to the Enrollment Operations shared mailbox.

## 2.3 Dependencies

The intake depends on the PlanCore 6 end-of-day cycle having finished, on the FTP server being available, and on the plan PGP private key being present on the batch server keyring.

# 3. Interfaces

<!-- widths: 8,14,18,14,16,30 -->
| ID | Direction | Partner | Protocol | Frequency | Description |
|---|---|---|---|---|---|
| INT-01 | Inbound | Tidewater Data Exchange | FTP with PGP | As sent; processed nightly | Eligibility files in the pipe-delimited layout. |
| INT-02 | Internal | Enrollment Operations | E-mail (SMTP) | Daily, about 06:00 | Reject report RPT-ELG-REJ as a text attachment. |
| INT-03 | Internal | Enrollment Operations | Report server | Monthly, on request | Record count report RPT-ELG-CNT used for manual reconciliation. |

There is no outbound interface to the clearinghouse or to employer groups. The plan does not send an acknowledgement of any kind.

## 3.1 File Naming

The clearinghouse names files `ELIG_<group number>_<MMDDYYYY>.txt.pgp`. The group number is the PlanCore 6 group number without leading zeros. When a group sends more than one file on the same day, the clearinghouse appends a letter (A, B, C) before the extension. ELGIN010 processes files in alphabetical order of name.

# 4. File Layout

## 4.1 General Rules

- One record per line, terminated by carriage return and line feed.
- Fields separated by the pipe character. Fields may not contain a pipe.
- No header record and no trailer record. The number of records is not known in advance and is not checked.
- Dates are in MM/DD/YYYY format.
- Text fields are trimmed; there is no fixed length, but PlanCore 6 truncates values longer than the target column.

## 4.2 Field List

The full field list is held in the legacy file layout workbook. The fields are summarised here.

<!-- widths: 8,20,12,60 -->
| No. | Field | Max length | Notes |
|---|---|---|---|
| 1 | SUB_ID | 9 | Subscriber number assigned by the employer. Numeric. |
| 2 | DEP_SEQ | 1 | 0 for the subscriber, 1 to 9 for dependents. |
| 3 | LNAME | 30 | Last name. |
| 4 | FNAME | 20 | First name. |
| 5 | MI | 1 | Middle initial. |
| 6 | DOB | 10 | Date of birth, MM/DD/YYYY. |
| 7 | SEX | 1 | 1 male, 2 female, 0 unknown. |
| 8 | REL | 1 | E employee, S spouse, C child, O other. |
| 9 | ADDR1 | 35 | Street address. |
| 10 | ADDR2 | 35 | Second address line. |
| 11 | CITY | 25 | City. |
| 12 | ST | 2 | State. |
| 13 | ZIP5 | 5 | Five-digit ZIP code. |
| 14 | GRP_NO | 8 | PlanCore 6 group number without leading zeros. |
| 15 | PLAN_ID | 4 | PlanCore 6 plan identifier. |
| 16 | COV_TIER | 1 | 1 employee only, 2 employee and spouse, 3 employee and children, 4 family. |
| 17 | EFF_DT | 10 | Coverage effective date. |
| 18 | TERM_DT | 10 | Coverage termination date. Blank when open. |
| 19 | ACTION | 3 | ADD, CHG or DEL. |
| 20 | REASON | 20 | Free text reason supplied by the employer. Not validated. |
| 21 | PCP_NO | 8 | Primary care provider number. |
| 22 | OTH_INS | 1 | Y when the member has other insurance. |

# 5. Validation Rules

ELGIN020 applies the following rules to each staged row independently. A row that fails any rule is rejected with the reason code of the first rule it fails. There is no file-level validation: a file is never rejected as a whole.

<!-- widths: 10,60,15,15 -->
| Rule | Description | Reason code | Severity |
|---|---|---|---|
| V-01 | The row must contain exactly 22 pipe-separated fields. | R01 | Reject row |
| V-02 | SUB_ID must be numeric and not blank. | R02 | Reject row |
| V-03 | LNAME, FNAME and DOB must not be blank. | R03 | Reject row |
| V-04 | DOB, EFF_DT and TERM_DT (when present) must be valid dates in MM/DD/YYYY format. | R04 | Reject row |
| V-05 | GRP_NO must exist on the PlanCore 6 group table and be active. | R05 | Reject row |
| V-06 | PLAN_ID must be offered to the group on EFF_DT. | R06 | Reject row |
| V-07 | ACTION must be ADD, CHG or DEL. | R07 | Reject row |
| V-08 | For CHG and DEL, the member identified by SUB_ID and DEP_SEQ must already exist. | R08 | Reject row |
| V-09 | For ADD, the member must not already have open coverage with the group. | R09 | Reject row |
| V-10 | TERM_DT must not be earlier than EFF_DT. | R10 | Reject row |
| V-11 | REL must be E when DEP_SEQ is 0, and must not be E otherwise. | R11 | Reject row |
| V-12 | EFF_DT must not be more than 60 days before the run date. | R12 | Warning only; row loaded |
| V-13 | PCP_NO, when present, must exist on the provider table. | R13 | Warning only; PCP not assigned |

There is no check for duplicate rows within a file or across files. If the same file is sent twice, it is loaded twice; CHG rows are harmless, but ADD rows fail rule V-09 on the second load.

# 6. Transformation and Mapping

## 6.1 Mapping to PlanCore 6

<!-- widths: 18,32,50 -->
| Source field | PlanCore 6 column | Transformation |
|---|---|---|
| SUB_ID, DEP_SEQ | MBR_MASTER.MBR_ID | SUB_ID left-padded to 9 digits, followed by DEP_SEQ as two digits (for example 000123456 and 01). |
| LNAME | MBR_MASTER.MBR_LAST_NM | Upper case. Truncated to 30. |
| FNAME | MBR_MASTER.MBR_FIRST_NM | Upper case. Truncated to 20. |
| MI | MBR_MASTER.MBR_MID_INIT | Upper case. |
| DOB | MBR_MASTER.MBR_BIRTH_DT | Converted from MM/DD/YYYY to the PlanCore 6 date type. |
| SEX | MBR_MASTER.MBR_GENDER_CD | 1 to M, 2 to F, 0 to U. |
| REL | MBR_MASTER.MBR_REL_CD | E to 01, S to 02, C to 03, O to 09. |
| ADDR1, ADDR2, CITY, ST, ZIP5 | MBR_ADDRESS (type H) | Copied as received. No standardisation. |
| GRP_NO | MBR_COVERAGE.GRP_ID | Left-padded to 8 digits. |
| PLAN_ID | MBR_COVERAGE.PLAN_ID | Copied. The benefit package is looked up from the group and plan by PlanCore 6. |
| COV_TIER | MBR_COVERAGE.COV_TIER_CD | 1 to EE, 2 to ES, 3 to EC, 4 to FA. |
| EFF_DT | MBR_COVERAGE.COV_EFF_DT | Converted to the PlanCore 6 date type. |
| TERM_DT | MBR_COVERAGE.COV_TERM_DT | Converted; blank becomes 12/31/9999. |
| PCP_NO | MBR_PCP.PROV_ID | Assigned only when rule V-13 passes. |
| OTH_INS | MBR_MASTER.COB_FLAG | Y to Y; anything else to N. |
| REASON | Not mapped | Written to ELG_STAGE only, for reference. |

## 6.2 Member Identification

Members are identified only by SUB_ID and DEP_SEQ. There is no matching on name or date of birth. When an employer changes a subscriber number, the change appears as a DEL followed by an ADD, and claims history is not linked to the new member record without manual work by Enrollment Operations.

# 7. Load Processing

ELGIN030 processes valid rows in the following way:

- **ADD** inserts a row in MBR_MASTER (when the member does not already exist), a row in MBR_COVERAGE, a home address row in MBR_ADDRESS and, when supplied, a row in MBR_PCP.
- **CHG** updates the name, date of birth, gender, address, plan, tier and PCP from the row. Every field is overwritten, including fields that are blank on the file.
- **DEL** sets MBR_COVERAGE.COV_TERM_DT to TERM_DT, or to the run date when TERM_DT is blank. Dependents are not terminated automatically; the employer must send a DEL row for each dependent.

Rows are committed every 1,000 rows. When the job fails part way through, operations restart it from the beginning of the failed file, because rows already applied are skipped by rule V-09 (for ADD) or simply reapplied (for CHG and DEL). Retroactive changes are applied as received; there is no limit on how far back an effective or termination date may go. Future-dated rows are loaded with their future dates.

# 8. Error Handling and Rejects

## 8.1 Reject Report

ELGIN040 writes report RPT-ELG-REJ, a fixed-format text report listing every rejected row with the file name, line number, SUB_ID, DEP_SEQ, name, reason code and reason text. The report is e-mailed to the Enrollment Operations shared mailbox at about 06:00.

## 8.2 Manual Review

Each morning an Enrollment Operations analyst opens the report and, for each employer group with rejects:

1. Looks up the group contact in the group contact spreadsheet.
2. E-mails the contact, or the clearinghouse when the problem is with the format, listing the rejected rows.
3. Records the e-mail in the analyst's own reject tracker.
4. Waits for a corrected file, which is loaded the following night.

Analysts may also key simple corrections directly into PlanCore 6 member screens. There is no link between such a manual correction and the rejected row, so the same row may be corrected manually and then loaded again from a resubmitted file.

## 8.3 Job Failures

When a job ends abnormally, the job scheduler pages the on-call production operations analyst. Common causes are a PGP decryption failure (file encrypted with an old key), a file locked on the FTP server, and the end-of-day cycle running late.

# 9. Acknowledgements

The current intake sends no acknowledgement to the clearinghouse or to employer groups. Senders learn about rejected rows only when an Enrollment Operations analyst e-mails them. The clearinghouse confirms to the sender that a file was transmitted, but it has no information about whether the plan loaded it.

On request, Enrollment Operations runs report RPT-ELG-CNT, which lists the number of rows staged, applied and rejected per file over a date range. This is used for the monthly manual reconciliation with the clearinghouse portal counts.

# 10. Scheduling and Volumes

## 10.1 Schedule

<!-- widths: 20,20,60 -->
| Job | Start | Notes |
|---|---|---|
| ELGIN010 | 02:00 daily | Starts only after the PlanCore 6 end-of-day cycle completes. |
| ELGIN020 | On completion of ELGIN010 | Typical run time 10 to 25 minutes. |
| ELGIN030 | On completion of ELGIN020 | Typical run time 40 to 90 minutes; longer at the start of each month. |
| ELGIN040 | On completion of ELGIN030 | E-mail sent at about 06:00. |

The batch runs seven days a week, including holidays. A file that arrives after 02:00 waits until the next night.

## 10.2 Volumes

<!-- widths: 50,50 -->
| Measure | Value |
|---|---|
| Employer groups using the clearinghouse | 205 |
| Files per month | about 1,100 |
| Rows per month | about 1.5 million |
| Largest single file | about 180,000 rows (full monthly file) |
| Reject rate | between 2% and 4% of rows in a typical month |

# 11. Security

- Files are transferred by FTP and protected by PGP encryption applied by the clearinghouse with the plan's public key. The FTP session itself is not encrypted.
- The FTP account used by the clearinghouse can write to the inbound folder only. The batch service account can read and delete.
- Decrypted files exist only in the batch server work directory and are deleted by ELGIN010 after staging. The staging table is in the PlanCore 6 database, which is encrypted at rest.
- Encrypted files are moved to an archive folder on the FTP server and kept for 7 years.
- The reject report contains member names and dates of birth and is sent by internal e-mail only.
- The PGP key pair is rotated every two years. The last rotation was in March 2024.

# 12. Operations and Monitoring

- The job scheduler monitors ELGIN010 to ELGIN040 and pages production operations on an abnormal end.
- There is no monitoring of whether expected files arrived. A group that stops sending files is usually noticed when members call.
- Restart: correct the cause, then rerun from ELGIN010 for the failed file. Files already processed in the same run are moved to the archive folder by ELGIN010 and are not reprocessed.
- The run book for the eligibility intake is held in the Core Systems operations library.

# 13. Open Items

<!-- widths: 10,60,30 -->
| No. | Item | Owner |
|---|---|---|
| OI-1 | Agree a rule for when a file should be rejected in full rather than loaded in part. | Enrollment Operations Manager |
| OI-2 | Decide whether the plan should send acknowledgements to the clearinghouse. | IT Director, Core Systems |
| OI-3 | Replace FTP with a secure transfer protocol before the transfer standard deadline. | Information Security Officer |
| OI-4 | Automatically terminate dependents when a subscriber is terminated. | Technical Lead, Core Systems |
