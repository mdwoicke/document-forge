!title Technical Specification
!subtitle VEES Eligibility Extract to DENTRAC
!meta Cedar Ridge Dental Administrators, DENTRAC Platform Engineering
!meta Veterans Community Dental Program (VCDP)
!meta Version 3.2 (current generation)
!meta Issue date: 14 March 2025
!meta Synthetic test document. Not real programme data.
!pagebreak

# 1. Document Control

<!-- widths: 12,18,25,45 -->
| Version | Date | Author | Summary of Changes |
|---|---|---|---|
| 1.0 | 9 August 2019 | Harlan Byrd, Systems Analyst | First issue for the VCDP launch. |
| 2.0 | 22 June 2021 | Harlan Byrd, Systems Analyst | Trailer record added; Interim coverage code 3 frozen for new enrollments. |
| 3.0 | 3 February 2023 | Nadia Feliciano, Systems Analyst | Transfer moved to the dedicated file transfer link; PGP key rotation procedure added. |
| 3.2 | 14 March 2025 | Nadia Feliciano, Systems Analyst | Safeguard against short files added to DTELG100 after the 2025 mass termination incidents. |

# 2. Purpose

This specification describes how VCDP eligibility is extracted from the Veterans Enrollment and Eligibility System (VEES) and applied to the DENTRAC member tables. It is the reference for DENTRAC Platform Engineering, Enrollment Operations and the NVCA VEES support team. It covers the file, the DENTRAC jobs that process it, error handling, scheduling, security and day-to-day operation.

# 3. Scope

In scope: the nightly VEES full-replacement extract, its transfer to Cedar Ridge, DENTRAC jobs DTELG090 to DTELG140, the error report DTER0410 and the weekly error spreadsheet sent to NVCA.

Out of scope: how VEES selects members for the extract (NVCA owns that logic), the DENTRAC claims adjudication programs, and ID card production.

# 4. Architecture

## 4.1 Components

<!-- widths: 28,72 -->
| Component | Role |
|---|---|
| VEES extract job VEESX010 | Runs on the NVCA mainframe at 22:30 Eastern Time and writes the full extract of every member with VCDP coverage on the run date or later. |
| Dedicated file transfer link | Point-to-point transfer between NVCA and Cedar Ridge data centers. Delivers the file to dataset VCDP.ELIG.INBOUND. |
| DTELG090 | Checks that the file is present and complete, decrypts it and copies it to the generation data group VCDP.ELIG.CURR. |
| DTELG100 | Compares the current file with the previous generation and writes add, change and termination transactions. |
| DTELG110 | Applies the transactions to the DENTRAC member, coverage and dependant tables. |
| DTELG120 | Writes rejected rows to report DTER0410. |
| DTELG140 | Builds the weekly error spreadsheet for NVCA every Monday. |

## 4.2 Data Flow

1. VEESX010 writes the extract and encrypts it with the Cedar Ridge PGP public key.
2. The transfer link delivers the encrypted file to VCDP.ELIG.INBOUND at about 23:45.
3. At 01:30 DTELG090 checks the trailer, decrypts the file and creates a new generation of VCDP.ELIG.CURR.
4. DTELG100 sorts both generations by member number and suffix and compares them.
5. DTELG110 applies the resulting transactions.
6. DTELG120 writes rejected rows to DTER0410, which is printed to the Enrollment Operations report folder by 05:00.

# 5. File Layout

The extract is a fixed-width file of 300-byte records in EBCDIC on the NVCA side and converted to ASCII by the transfer link. The full layout, with every field's position, length, type and allowed values, is in the workbook "VEES Fixed-Width Eligibility Extract Layout". In summary:

- One header record (record type H) with the extract date, the VEES run number and the producing system id.
- One detail record (record type D) per covered person. Veterans have suffix 00; dependants carry the veteran's member number and a suffix from 01 to 09.
- One trailer record (record type T) with the count of detail records and a hash total of member numbers.

Member numbers are 9-digit numeric values assigned by VEES. Coverage code 1 is Preventive, 2 is Comprehensive and 3 is Interim (no new enrollments since July 2021).

# 6. Processing Rules

## 6.1 Completeness Check (DTELG090)

DTELG090 stops the run and pages the on-call engineer when:

- the inbound dataset is missing at 01:30;
- the trailer detail count does not match the number of detail records;
- the detail count is more than 3% lower than the previous night's count (added in version 3.2).

When the run stops, DENTRAC keeps the previous night's eligibility. Nothing is terminated.

## 6.2 Compare (DTELG100)

- A member number and suffix present today but not yesterday becomes an add.
- A member number and suffix present yesterday but not today becomes a termination with an end date of the day before the extract date.
- A member number and suffix present on both days with any difference in name, date of birth, address, coverage code, coverage dates or facility code becomes a change. All fields are sent on a change.

## 6.3 Apply (DTELG110)

- Adds create a DENTRAC member key and link it to the VEES member number and suffix.
- Terminations set the coverage end date. Dependants of a terminated veteran are terminated with the same end date.
- Changes overwrite every member field with the value in the file.
- Coverage code 3 is stored as plan VCD03 (Comprehensive).
- Effective dates earlier than the extract date are replaced by the extract date. Retroactive changes are keyed by Enrollment Operations from the weekly NVCA memo.

# 7. Error Handling

<!-- widths: 14,46,40 -->
| Condition | Action | Who Acts |
|---|---|---|
| File missing or incomplete | Run stops; previous eligibility kept; on-call paged. | DENTRAC on-call engineer calls the NVCA VEES help desk. |
| Detail row fails a DENTRAC edit | Row skipped and written to DTER0410 with the edit code. | Enrollment Operations analyst reviews each morning. |
| Dependant without a veteran on file | Row written to DTER0410 with edit code 31. | Enrollment Operations analyst. |
| Weekly error summary | DTELG140 builds a spreadsheet of all DTER0410 rows for the week. | Enrollment Operations e-mails it to NVCA on Monday. |

There is no acknowledgement file. NVCA corrects errors in VEES and the correction arrives in a later nightly extract.

# 8. Scheduling

<!-- widths: 30,20,50 -->
| Step | Time (Eastern) | Notes |
|---|---|---|
| VEESX010 extract | 22:30 | Runs every night including weekends and holidays. |
| File arrives | about 23:45 | Latest acceptable arrival 01:15. |
| DTELG090 to DTELG120 | 01:30 to 05:00 | Part of the DENTRAC overnight batch. |
| DTER0410 available | 05:00 | Enrollment Operations report folder. |
| DTELG140 | Monday 06:00 | Weekly error spreadsheet. |

# 9. Security

- The file is encrypted with PGP using a 4096-bit key pair. Keys are rotated every two years; the procedure is in the DENTRAC key management runbook.
- The transfer link is a dedicated encrypted circuit between the two data centers.
- Access to VCDP.ELIG datasets is restricted by the mainframe security product to the DENTRAC batch service account and the Enrollment Operations read-only group.
- Inbound files are kept for 35 generations. DTER0410 reports are kept for 7 years in the report archive.

# 10. Operations

- Restart: DTELG090 to DTELG120 can be restarted from the failing step. DTELG110 is restartable at the last checkpoint (every 5,000 transactions).
- Re-run with a corrected file: NVCA re-sends the whole extract; the operator deletes the bad generation of VCDP.ELIG.CURR before re-running.
- On-call: DENTRAC batch on-call engineer, Cedar Ridge service desk queue DENTRAC-BATCH.
- Volumes (December 2024): 358,900 detail records per night; average 3,050 adds, changes and terminations per night; DTER0410 average 85 rows per night.

# 11. Appendix

## 11.1 Job List

<!-- widths: 20,40,40 -->
| Job | Description | Restart |
|---|---|---|
| DTELG090 | Completeness check, decrypt, copy | From start |
| DTELG100 | Compare | From start |
| DTELG110 | Apply transactions | From last checkpoint |
| DTELG120 | Reject report DTER0410 | From start |
| DTELG140 | Weekly error spreadsheet | From start |

## 11.2 DENTRAC Edit Codes Used in DTER0410

<!-- widths: 15,85 -->
| Edit Code | Meaning |
|---|---|
| 11 | Member number not numeric. |
| 14 | Date of birth invalid. |
| 22 | Coverage code invalid. |
| 31 | Dependant suffix without a veteran record. |
| 40 | Address incomplete. |

## 11.3 Contacts

<!-- widths: 35,30,35 -->
| Role | Name | Organisation |
|---|---|---|
| DENTRAC Platform Owner | Samir Okonjo | Cedar Ridge |
| Systems Analyst, eligibility jobs | Nadia Feliciano | Cedar Ridge |
| VEES Support Lead | Calvin Oyelaran | NVCA |
