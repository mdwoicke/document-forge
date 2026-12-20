!title Business Requirements Document
!subtitle Inbound Eligibility File Intake Modernisation
!meta Harborview Health Plan
!meta Enrollment Operations and Information Technology
!meta Version 1.0
!meta 9 November 2026
!meta Classification: Internal
!pagebreak

# 1. Document Control

## 1.1 Revision History

<!-- widths: 12,18,25,45 -->
| Version | Date | Author | Summary of Changes |
|---|---|---|---|
| 0.1 | 12 October 2026 | Business Analyst, Enrollment Systems | First draft for internal review. |
| 0.4 | 26 October 2026 | Business Analyst, Enrollment Systems | Review comments from Enrollment Operations and Information Security incorporated. |
| 1.0 | 9 November 2026 | Business Analyst, Enrollment Systems | Baseline version issued for sign-off and delivery planning. |

## 1.2 Approvals

<!-- widths: 30,25,20,25 -->
| Role | Name | Decision | Date |
|---|---|---|---|
| Business Sponsor, Vice President of Member Services | Dana Whitcombe | Approved | 9 November 2026 |
| Enrollment Operations Manager | Rafael Oduya | Approved | 9 November 2026 |
| IT Director, Core Systems | Priya Lindqvist | Approved with comments | 10 November 2026 |
| Information Security Officer | Marcus Teague | Approved | 10 November 2026 |
| Compliance Officer | Helen Achterberg | Approved | 11 November 2026 |

## 1.3 Related Documents

- Tidewater Data Exchange Eligibility Companion Guide, excerpt for Harborview Health Plan submitters.
- Eligibility File Layout, next generation (300-byte fixed-width), workbook maintained by Enrollment Systems.
- Eligibility File Layout, legacy (pipe-delimited), workbook maintained by Enrollment Systems.
- Technical Specification, Eligibility Intake for PlanCore 6, prior generation.
- Current-state eligibility intake process flow.

# 2. Business Background and Objectives

## 2.1 Background

Harborview Health Plan is a regional health plan serving roughly 410,000 members, most of whom are enrolled through employer-sponsored group coverage. Employer groups send changes to their employees' coverage (new hires, dependents added, address changes, terminations) as eligibility files. Most groups do not send files to Harborview directly. They send them to Tidewater Data Exchange, a clearinghouse that collects files from many employers, converts them to the format each health plan expects, and forwards them.

Today those files arrive as pipe-delimited text over FTP, encrypted with PGP. A nightly batch job in PlanCore 6, the plan's core administration system, picks them up at 02:00, loads what it can, and writes a reject report. Enrollment Operations analysts read the reject report each morning, e-mail the employer group or the clearinghouse about each problem, and wait for a corrected file. There is no acknowledgement back to the sender, so an employer often does not know a file has failed until a member calls because their coverage is missing.

The plan has 214 employer groups that submit files. Volumes vary widely: the largest group sends a full file of about 180,000 records each month, while most small groups send change-only files of a few hundred records each week. In total the plan processes about 1.6 million eligibility records per month.

In 2027 the plan will begin moving enrollment work onto a new platform, Meridian Enrollment Hub. Meridian will receive and validate files and will pass accepted changes to PlanCore 6, which remains the system of record for membership and claims until at least 2029. Tidewater Data Exchange has agreed to deliver a new 300-byte fixed-width file format to Harborview over SFTP from the second quarter of 2027.

## 2.2 Problem Statement

The current intake process has five main problems:

1. Errors are found late. A file that fails at 02:00 is not looked at by an analyst until the next business morning, and the employer may not correct it for several days.
2. Senders receive no acknowledgement, so they cannot tell whether a file was received, loaded or rejected.
3. Reject handling is manual and lives in e-mail. There is no record of who decided what, and no consistent rule for when a whole file should be rejected rather than loaded in part.
4. The pipe-delimited layout carries no header, trailer or control totals, so a truncated or duplicated file is not detected.
5. FTP with PGP is due to be retired by Information Security at the end of 2027.

## 2.3 Business Objectives

<!-- widths: 10,55,35 -->
| No. | Objective | Measure |
|---|---|---|
| OBJ-1 | Reduce the time from file receipt to coverage being active in PlanCore 6. | Median time from receipt to load reduced from 31 hours to under 8 hours. |
| OBJ-2 | Tell every sender what happened to every file. | 100% of inbound files receive an acknowledgement. |
| OBJ-3 | Reduce manual reject handling. | Analyst hours spent on rejects reduced by 50% within six months of go-live. |
| OBJ-4 | Detect incomplete and duplicated files before they are loaded. | Zero truncated or duplicated files loaded after go-live. |
| OBJ-5 | Meet the plan's security standard for data in transit and at rest. | Intake passes the annual Information Security review with no high findings. |

## 2.4 Future-State Overview

In the future state, the clearinghouse places each file in a folder dedicated to the employer group on the plan's SFTP server. Meridian Enrollment Hub picks the file up during the day rather than once a night, checks that the file is complete and well formed, and validates every record against the file layout and the group's configuration. Files that are clearly unfit to load are rejected as a whole and quarantined. Records that fail individually are held in a suspense queue where analysts can correct them, while the rest of the file carries on.

Accepted records are translated into PlanCore 6 codes, matched to existing members and passed to the PlanCore 6 load programs. Every inbound file is answered with an acknowledgement file, and Enrollment Operations receives a daily reconciliation report showing, group by group, what was received and what was loaded. The on-call analyst is alerted when an expected file does not arrive.

The business outcome is that a member's coverage is correct in PlanCore 6 sooner, employers learn about problems from the plan rather than from their employees, and analysts spend their time correcting data rather than reading reports and writing e-mails.

# 3. Scope

## 3.1 In Scope

- Receipt of inbound eligibility files from Tidewater Data Exchange over SFTP in the next-generation 300-byte fixed-width format.
- File-level and record-level validation of those files in Meridian Enrollment Hub.
- Translation of clearinghouse codes to PlanCore 6 codes and matching of incoming members to existing PlanCore 6 members.
- Loading of additions, changes and terminations to PlanCore 6.
- Error suspense, correction and resubmission of records that fail validation.
- An outbound acknowledgement file to the clearinghouse for every inbound file.
- Daily reconciliation and operational reporting for Enrollment Operations.
- Monitoring, alerting, access control, audit and retention for the intake process.

## 3.2 Out of Scope

- Files sent directly by employer groups without the clearinghouse. These 9 groups will be migrated to the clearinghouse separately.
- Individual (non-group) enrollment received through the plan's member portal.
- Premium billing and invoicing, which continue to run from PlanCore 6.
- Changes to the PlanCore 6 member data model.
- Decommissioning of the legacy pipe-delimited intake, which will be planned once all groups have moved to the new format.
- Outbound eligibility extracts to pharmacy, dental and vision vendors.

# 4. Stakeholders

<!-- widths: 30,70 -->
| Role | Interest and Responsibilities |
|---|---|
| Business Sponsor (Vice President of Member Services) | Owns the business case and the objectives. Final decision on scope and priority. |
| Enrollment Operations Manager | Owns the intake process and the analysts who run it. Signs off business requirements and user acceptance testing. |
| Enrollment Operations Analysts | Day-to-day users. Review errors, correct records, answer employer queries. |
| Employer Group Account Managers | Main contact for employer groups. Need to know when a group's file has failed. |
| IT Director, Core Systems | Owns PlanCore 6 and the load programs. Approves technical design. |
| Integration Lead, Meridian Enrollment Hub | Builds the intake, validation and acknowledgement functions in Meridian. |
| Information Security Officer | Approves encryption, access control and file transfer arrangements. |
| Compliance Officer | Confirms retention, audit and privacy obligations are met. |
| Tidewater Data Exchange Account Manager | External. Agrees the file format, naming, transmission and acknowledgement arrangements. |
| Quality Assurance Lead | Plans and runs system and integration testing. |

# 5. Current-State Summary

The current process runs as follows. A diagram of the current process is provided separately.

1. The employer group's HR or benefits system produces an extract of enrollment changes and uploads it to the clearinghouse portal.
2. The clearinghouse converts the extract into the plan's pipe-delimited layout and sends it to the Harborview FTP server, encrypted with PGP.
3. At 02:00 each night a PlanCore 6 batch job decrypts every file in the inbound folder and loads it to a staging table.
4. The batch job validates each record. Records that pass are applied to the member tables; records that fail are written to a reject report.
5. At about 07:30 an Enrollment Operations analyst opens the reject report, works out which employer group each reject belongs to, and e-mails the group contact or the clearinghouse asking for a correction.
6. The employer corrects the data and sends a new file, which is loaded the following night.
7. Once a month an analyst compares record counts from the clearinghouse's portal with a PlanCore 6 report in a spreadsheet.

Known weaknesses of the current process include: a file is never rejected as a whole, even when most of its records fail; there is no check that a file is complete; the same file can be loaded twice if it is sent twice; and reject e-mails are kept in individual analysts' mailboxes.

# 6. Capability Map

The requirements in section 7 are grouped under the following capability map. Numbers are used across the requirements, the design and the test plan.

<!-- widths: 14,26,60 -->
| No. | Capability | Description |
|---|---|---|
| 1.0 | File Receipt | Receive inbound files securely, identify them and register them. |
| 1.1 | Secure Transfer and Pickup | Collect files from the SFTP landing area on a schedule. |
| 1.2 | File Identification and Registration | Recognise the sender and group, and record each file received. |
| 1.3 | Employer Group Set-up | Configure each employer group for file intake. |
| 2.0 | Validation | Decide whether a file and each of its records can be accepted. |
| 2.1 | File-Level Validation | Structure, completeness and control totals of the whole file. |
| 2.2 | Record-Level Validation | Required fields, formats and permitted values on each record. |
| 2.3 | Business Rule Validation | Rules that depend on more than one field or on plan data. |
| 3.0 | Transformation | Turn accepted records into PlanCore 6 transactions. |
| 3.1 | Code Translation | Convert clearinghouse code values to PlanCore 6 code values. |
| 3.2 | Member Matching | Find the existing PlanCore 6 member for each incoming record. |
| 3.3 | Derivation and Enrichment | Derive values PlanCore 6 needs that are not on the file. |
| 4.0 | Load to Core | Apply accepted changes to PlanCore 6. |
| 4.1 | Maintenance Application | Apply additions, changes and terminations. |
| 4.2 | Load Sequencing and Control | Load in the right order and only when the file is fit to load. |
| 4.3 | Retroactive and Future-Dated Changes | Handle changes effective in the past or the future. |
| 5.0 | Error and Reject Handling | Deal with files and records that cannot be loaded. |
| 5.1 | File Rejection | Reject a whole file and tell the people who need to know. |
| 5.2 | Record-Level Errors and Suspense | Hold failed records for correction. |
| 5.3 | Correction and Resubmission | Correct held records and load them. |
| 6.0 | Acknowledgements and Reporting | Tell senders and the plan what happened. |
| 6.1 | Acknowledgement File | Outbound acknowledgement to the clearinghouse. |
| 6.2 | Reporting and Reconciliation | Daily reconciliation and operational reports. |
| 7.0 | Operations and Security | Run the intake safely and prove it. |
| 7.1 | Monitoring and Alerting | Watch for missing, late and failed files. |
| 7.2 | Access and Security | Control who can see and change eligibility data. |
| 7.3 | Audit and Retention | Record actions and keep files for the required period. |

# 7. Business Requirements

Priorities use the MoSCoW scale: Must, Should, Could. "The system" means the intake solution as a whole, that is Meridian Enrollment Hub together with the PlanCore 6 load programs, unless a requirement names a specific system.

## 7.1 Capability 1.0 File Receipt

### 1.1 Secure Transfer and Pickup

<!-- widths: 12,73,15 -->
| Req ID | Requirement | Priority |
|---|---|---|
| BR-001 | The system shall receive eligibility files from Tidewater Data Exchange over SFTP into a dedicated inbound folder for each employer group. | Must |
| BR-002 | The system shall check the inbound folders for new files every 15 minutes between 05:00 and 22:00 Eastern Time on business days. | Must |

### 1.2 File Identification and Registration

<!-- widths: 12,73,15 -->
| Req ID | Requirement | Priority |
|---|---|---|
| BR-003 | The system shall accept only files whose names follow the naming pattern published in the clearinghouse companion guide, and shall move any other file to an unrecognised-files folder without processing it. | Must |
| BR-004 | The system shall register every file it picks up with a unique intake identifier, the date and time received, the employer group number, the file size and the record count. | Must |
| BR-005 | The system shall reject any file larger than 200 MB without opening it. | Must |
| BR-006 | A single file shall contain no more than 250,000 detail records. | Must |

### 1.3 Employer Group Set-up

<!-- widths: 12,73,15 -->
| Req ID | Requirement | Priority |
|---|---|---|
| BR-007 | Enrollment Operations shall be able to set up a new employer group for file intake through a user-friendly screen. | Should |
| BR-008 | Each employer group shall be configured with its valid plan codes, its file type (full file or change-only), its expected file frequency and the name and e-mail address of its file contact. | Must |

## 7.2 Capability 2.0 Validation

### 2.1 File-Level Validation

<!-- widths: 12,73,15 -->
| Req ID | Requirement | Priority |
|---|---|---|
| BR-009 | The system shall confirm that each file has exactly one header record and one trailer record, and that the detail record count in the trailer equals the number of detail records received. | Must |
| BR-010 | Every record in the file shall be exactly 300 bytes long, not counting the line terminator. | Must |
| BR-011 | The system shall reject the whole file when more than 5% of its detail records fail record-level validation. | Must |

### 2.2 Record-Level Validation

<!-- widths: 12,73,15 -->
| Req ID | Requirement | Priority |
|---|---|---|
| BR-012 | The system shall confirm that every field marked as required in the file layout is populated on each detail record. | Must |
| BR-013 | The system shall confirm that every date field holds a valid calendar date in CCYYMMDD format. | Must |
| BR-014 | The system shall reject any record whose coverage effective date is more than 90 days after the date the file is processed. | Must |
| BR-015 | The system shall validate that the plan code on each record is valid for the employer group, that the subscriber already exists or is being added in the same file, and that the relationship code is consistent with the member suffix. | Must |

### 2.3 Business Rule Validation

<!-- widths: 12,73,15 -->
| Req ID | Requirement | Priority |
|---|---|---|
| BR-016 | The system shall handle duplicate member records within a file appropriately. | Should |
| BR-017 | The system shall reject any record whose coverage termination date is earlier than its coverage effective date. | Must |
| BR-018 | Dependents shall be validated against the dependent eligibility rules of the plan they are enrolled in. | Must |

## 7.3 Capability 3.0 Transformation

### 3.1 Code Translation

<!-- widths: 12,73,15 -->
| Req ID | Requirement | Priority |
|---|---|---|
| BR-019 | The system shall translate the clearinghouse gender, relationship, coverage level and maintenance type codes to PlanCore 6 code values using translation tables that Enrollment Systems can maintain without a code release. | Must |
| BR-020 | The system shall convert member names to upper case and remove any character that PlanCore 6 cannot store. | Should |

### 3.2 Member Matching

<!-- widths: 12,73,15 -->
| Req ID | Requirement | Priority |
|---|---|---|
| BR-021 | The system shall match each incoming member to an existing PlanCore 6 member using the subscriber identifier and member suffix, and, where no match is found, using last name, first name and date of birth. | Must |
| BR-022 | Where a match on name and date of birth finds more than one PlanCore 6 member, the system shall route the record to Enrollment Operations for review and shall not load it. | Must |

### 3.3 Derivation and Enrichment

<!-- widths: 12,73,15 -->
| Req ID | Requirement | Priority |
|---|---|---|
| BR-023 | The system shall derive the PlanCore 6 benefit package from the plan code and employer group number on each record. | Must |
| BR-024 | The system shall standardise member addresses where possible. | Could |

## 7.4 Capability 4.0 Load to Core

### 4.1 Maintenance Application

<!-- widths: 12,73,15 -->
| Req ID | Requirement | Priority |
|---|---|---|
| BR-025 | The system shall apply additions, changes and terminations to PlanCore 6 according to the maintenance type code on each record. | Must |
| BR-026 | When a subscriber's coverage is terminated, the system shall end coverage for all of that subscriber's dependents on the same date. | Must |
| BR-027 | The plan shall process eligibility updates within one business day of receipt. | Must |

### 4.2 Load Sequencing and Control

<!-- widths: 12,73,15 -->
| Req ID | Requirement | Priority |
|---|---|---|
| BR-028 | Files for the same employer group shall be loaded in the order of the sequence number in their file names. | Must |
| BR-029 | The system shall not load any record from a file until the whole file has passed file-level validation. | Must |

### 4.3 Retroactive and Future-Dated Changes

<!-- widths: 12,73,15 -->
| Req ID | Requirement | Priority |
|---|---|---|
| BR-030 | Retroactive terminations shall be applied in a timely manner and shall be limited to the period allowed by the employer group agreement. | Must |
| BR-031 | Retroactive additions with a coverage effective date more than 60 days before the date of receipt shall be held for approval by Enrollment Operations before they are loaded. | Should |
| BR-032 | Changes with a future coverage effective date shall be loaded to PlanCore 6 when received and shall take effect on their effective date. | Must |

## 7.5 Capability 5.0 Error and Reject Handling

### 5.1 File Rejection

<!-- widths: 12,73,15 -->
| Req ID | Requirement | Priority |
|---|---|---|
| BR-033 | When a file is rejected, the system shall notify the clearinghouse, move the file to a quarantine folder and create a work item for Enrollment Operations that states the reason for rejection. | Must |
| BR-034 | A rejected file may be released for loading by an override. | Should |
| BR-035 | The system shall reject the whole file when 10% or more of its detail records fail validation. | Must |

### 5.2 Record-Level Errors and Suspense

<!-- widths: 12,73,15 -->
| Req ID | Requirement | Priority |
|---|---|---|
| BR-036 | Records that fail record-level validation shall be written to an error suspense queue, and the remaining records in the file shall continue to load. | Must |
| BR-037 | The system shall provide appropriate error messages to users. | Should |

### 5.3 Correction and Resubmission

<!-- widths: 12,73,15 -->
| Req ID | Requirement | Priority |
|---|---|---|
| BR-038 | Enrollment Operations analysts shall be able to correct a record held in suspense and resubmit it for loading without a new file from the employer group. | Must |
| BR-039 | Records held in suspense for more than 30 calendar days shall be closed and reported to the employer group. | Should |

## 7.6 Capability 6.0 Acknowledgements and Reporting

### 6.1 Acknowledgement File

<!-- widths: 12,73,15 -->
| Req ID | Requirement | Priority |
|---|---|---|
| BR-040 | The system shall produce an outbound acknowledgement file for every inbound file, whether it is accepted or rejected, and shall send it to the clearinghouse. | Must |
| BR-041 | The acknowledgement file shall report the number of detail records received, accepted, rejected and held in suspense. | Must |

### 6.2 Reporting and Reconciliation

<!-- widths: 12,73,15 -->
| Req ID | Requirement | Priority |
|---|---|---|
| BR-042 | The system shall produce a daily reconciliation report comparing, for each employer group, the records received with the records loaded to PlanCore 6. | Must |
| BR-043 | The daily reconciliation report shall show the number of records received and the number of records loaded to PlanCore 6 for each employer group. | Should |
| BR-044 | Reports shall be easy to use and shall be available to appropriate staff in a timely manner. | Should |

## 7.7 Capability 7.0 Operations and Security

### 7.1 Monitoring and Alerting

<!-- widths: 12,73,15 -->
| Req ID | Requirement | Priority |
|---|---|---|
| BR-045 | The system shall alert the Enrollment Operations on-call analyst when an expected file has not arrived by its scheduled time. | Should |

### 7.2 Access and Security

Requirements for access and security are stated as non-functional requirements NFR-003 and NFR-004 in section 8.

### 7.3 Audit and Retention

Requirements for audit and retention are stated as non-functional requirements NFR-004 and NFR-005 in section 8.

# 8. Non-Functional Requirements

<!-- widths: 12,18,55,15 -->
| Req ID | Category | Requirement | Priority |
|---|---|---|---|
| NFR-001 | Throughput | The system shall process a file of 100,000 detail records from pickup to completion of the PlanCore 6 load within 60 minutes. | Must |
| NFR-002 | Availability | The intake service shall be available 99.5% of the time between 05:00 and 22:00 Eastern Time on business days, measured monthly. | Must |
| NFR-003 | Encryption | Eligibility files shall be encrypted in transit using SFTP and at rest using AES-256 encryption in every folder and database where they are stored. | Must |
| NFR-004 | Audit and Access | Every manual action on a file or record, including overrides, corrections and releases, shall be recorded with the user, date and time, and values before and after the change, and only users with an Enrollment Operations role shall be able to correct or resubmit records. | Must |
| NFR-005 | Retention | Inbound eligibility files and acknowledgement files shall be retained for 10 years from the date of receipt. | Must |
| NFR-006 | Recoverability | A load that fails part way through shall be restartable from the point of failure without creating duplicate member records in PlanCore 6. | Must |

# 9. Data Requirements

<!-- widths: 12,73,15 -->
| Req ID | Requirement | Priority |
|---|---|---|
| DR-001 | Inbound files shall follow the next-generation 300-byte fixed-width layout, with one header record, one or more detail records and one trailer record. | Must |
| DR-002 | The subscriber identifier shall be 11 alphanumeric characters and the member suffix shall be two digits, with 00 used for the subscriber. | Must |
| DR-003 | Inbound eligibility files and acknowledgement files shall be retained for 7 years and then securely destroyed. | Must |

The full field list, with positions, formats and permitted values, is held in the next-generation file layout workbook. The legacy layout workbook is provided for mapping and parallel running only.

# 10. Interface Requirements

<!-- widths: 12,73,15 -->
| Req ID | Requirement | Priority |
|---|---|---|
| IR-001 | Inbound eligibility files shall be received from Tidewater Data Exchange by SFTP, in a separate inbound folder for each employer group. | Must |
| IR-002 | The outbound acknowledgement file shall be delivered to the clearinghouse by SFTP into the outbound folder agreed with Tidewater Data Exchange. | Must |
| IR-003 | The daily reconciliation report shall be published to the Enrollment Operations reporting area by 07:00 Eastern Time each business day. | Must |

# 11. Assumptions

1. Tidewater Data Exchange will deliver all participating employer groups in the next-generation layout before the legacy layout is switched off.
2. PlanCore 6 load programs can accept transactions from Meridian Enrollment Hub through the existing batch load interface without changes to the PlanCore 6 member data model.
3. Employer groups will continue to send files through the clearinghouse and will not send files directly to the plan.
4. The current number of Enrollment Operations analysts (eleven) will remain the same through go-live.
5. The clearinghouse will continue to apply its own format checks before forwarding a file, so files that reach the plan are readable.

# 12. Constraints

1. PlanCore 6 remains the system of record for membership until at least 2029 and its member data model cannot be changed by this project.
2. The FTP with PGP transfer must be retired by 31 December 2027 under the Information Security transfer standard.
3. The PlanCore 6 batch window closes at 05:00 Eastern Time; no load may run inside the PlanCore 6 end-of-day cycle between 23:00 and 05:00.
4. Member data may not be stored outside the plan's own data centre or its approved cloud tenancy.
5. The project budget does not include changes to employer group systems.

# 13. Dependencies

1. Tidewater Data Exchange must build and test the next-generation file format and the SFTP connection.
2. The Meridian Enrollment Hub base platform must be installed in the test and production environments by the Meridian programme.
3. The PlanCore 6 team must provide a test region with a copy of production membership data, masked for testing.
4. Information Security must issue SFTP keys and approve the firewall rules for the clearinghouse connection.
5. Employer Group Account Managers must confirm the file contact for every group before go-live.

# 14. Glossary

<!-- widths: 28,72 -->
| Term | Definition |
|---|---|
| Acknowledgement file | A file sent back to the sender to report what happened to an inbound file. |
| Business day | Monday to Friday. |
| Clearinghouse | Tidewater Data Exchange, the intermediary that collects files from employers and forwards them to the plan. |
| Control total | A value in the trailer record that lets the receiver confirm the file is complete. |
| Detail record | A record in the file that describes one member's coverage. |
| Employer group | An employer that buys group coverage from the plan for its employees. |
| Full file | A file that lists every covered member of a group, sent instead of a change-only file. |
| Maintenance type code | The code on a detail record that says whether it is an addition (A), change (C) or termination (T). |
| Member suffix | A two-digit number that identifies the subscriber (00) or a dependent within a family. |
| Meridian Enrollment Hub | The new enrollment platform that will receive and validate eligibility files. |
| PlanCore 6 | The plan's core administration system and system of record for membership. |
| SFTP | Secure File Transfer Protocol. |
| Subscriber | The employee through whom a family's coverage is held. |
| Suspense | A holding area for records that failed validation and are waiting for correction. |
