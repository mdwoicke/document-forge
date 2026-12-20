# Cover

| Item | Value |
|---|---|
| Workbook | VCDP Daily Encounter Feed Layout (DENTRAC to NVCA EDR) |
| Notice | Synthetic test document. Not real programme data. |
| Owner | Keiko Danvers, Integration Architect |
| Format | Pipe-delimited text, UTF-8, CRLF line ends |
| Record order | HDR, then for each encounter one CLM followed by its SVC records, then TRL |
| File name | VCDP_ENC_{CCYYMMDD}_{nn}.txt |
| Version | 0.6, 1 December 2026 |

# HDR

| Seq | Field | Type | Max Length | Required | Values | Notes |
|---|---|---|---|---|---|---|
| 1 | Record Type | AN | 3 | Y | HDR | |
| 2 | Sender ID | AN | 10 | Y | CRDAVCDP | |
| 3 | Receiver ID | AN | 10 | Y | NVCAEDR | |
| 4 | File Date | DT | 8 | Y | CCYYMMDD | |
| 5 | File Sequence | N | 6 | Y | | Increments by one per file. |
| 6 | Environment | A | 1 | Y | P, T | |
| 7 | Layout Version | AN | 5 | Y | 1.0 | |

# CLM

| Seq | Field | Type | Max Length | Required | Values | Notes |
|---|---|---|---|---|---|---|
| 1 | Record Type | AN | 3 | Y | CLM | |
| 2 | Encounter ID | AN | 18 | Y | VCD + CCYYMMDD + 7 digits | |
| 3 | Frequency Code | A | 1 | Y | O, A, V | O original, A adjustment, V void. |
| 4 | Prior Encounter ID | AN | 18 | C | | Required for A and V, and for an O that replaces a void. |
| 5 | DENTRAC Claim Number | AN | 12 | Y | | |
| 6 | EPID | N | 10 | Y | | Test data 9000000001 upward. |
| 7 | Billing Provider ID | N | 10 | Y | | |
| 8 | Rendering Provider ID | N | 10 | N | | |
| 9 | Received Date | DT | 8 | Y | CCYYMMDD | |
| 10 | Finalized Date | DT | 8 | Y | CCYYMMDD | |
| 11 | Claim Status | A | 1 | Y | P, D, Z | |
| 12 | Total Billed | DEC | 11 | Y | 9999999.99 | |
| 13 | Total Allowed | DEC | 11 | Y | | |
| 14 | Total Paid | DEC | 11 | Y | | Excludes interest. |
| 15 | Interest Amount | DEC | 9 | N | | |
| 16 | Payment Date | DT | 8 | C | | Blank for denied claims. |
| 17 | Payment Method | A | 3 | C | EFT, CHK | |
| 18 | Payment Reference | AN | 20 | C | | EFT trace number or cheque number. |
| 19 | Late Adjustment Indicator | A | 1 | Y | Y, N | |
| 20 | Resubmission Indicator | A | 1 | Y | Y, N | |
| 21 | Service Line Count | N | 3 | Y | | |

# SVC

| Seq | Field | Type | Max Length | Required | Values | Notes |
|---|---|---|---|---|---|---|
| 1 | Record Type | AN | 3 | Y | SVC | |
| 2 | Encounter ID | AN | 18 | Y | | Same as the parent CLM. |
| 3 | Line Number | N | 3 | Y | | |
| 4 | Date of Service | DT | 8 | Y | | |
| 5 | Procedure Code | AN | 5 | Y | VCDP Dental Procedure List | |
| 6 | Tooth Number | AN | 2 | C | 1 to 32, A to T | |
| 7 | Surface | A | 5 | C | M, O, D, B, L, I, F | |
| 8 | Quadrant | AN | 2 | N | UR, UL, LR, LL | New field; no DENTRAC source identified yet. |
| 9 | Units | N | 3 | Y | | |
| 10 | Billed Amount | DEC | 9 | Y | | |
| 11 | Allowed Amount | DEC | 9 | Y | | |
| 12 | Paid Amount | DEC | 9 | Y | | |
| 13 | Line Status | A | 1 | Y | P, D | |
| 14 | Denial Reason Code | AN | 4 | C | | Required when Line Status is D. |

# TRL

| Seq | Field | Type | Max Length | Required | Values | Notes |
|---|---|---|---|---|---|---|
| 1 | Record Type | AN | 3 | Y | TRL | |
| 2 | Encounter Count | N | 7 | Y | | CLM records. |
| 3 | Service Line Count | N | 8 | Y | | SVC records. |
| 4 | Total Billed | DEC | 13 | Y | | |
| 5 | Total Paid | DEC | 13 | Y | | Voids count as zero. |
| 6 | Total Interest | DEC | 11 | Y | | |
| 7 | File Sequence | N | 6 | Y | | Repeats the header. |

# Code Sets

| Field | Code | Meaning |
|---|---|---|
| Frequency Code | O | Original |
| Frequency Code | A | Adjustment (replaces the prior encounter in place) |
| Frequency Code | V | Void |
| Claim Status | P | Paid |
| Claim Status | D | Denied |
| Claim Status | Z | Finalized with zero payment |
| Payment Method | EFT | Electronic funds transfer |
| Payment Method | CHK | Cheque |
