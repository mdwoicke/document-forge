# Technical Specification: DENTRAC Weekly Paid Claims Extract (DTCLM500)

Synthetic test document. Not real programme data.

| Item | Value |
|---|---|
| System | DENTRAC (Cedar Ridge Dental Administrators) |
| Program | Veterans Community Dental Program (VCDP) |
| Version | 2.1, 6 May 2024 |
| Author | Nadia Feliciano, Systems Analyst |

## 1. Purpose

Describes the weekly extract of paid VCDP claims from DENTRAC to the NVCA Programme Claims Warehouse. It is the current-generation specification and the starting point for the daily encounter feed.

## 2. Scope

Covers job DTCLM500, its file and its transfer. It does not cover claims adjudication, payment or remittance.

## 3. Architecture

DTCLM500 runs in the DENTRAC Sunday batch. It reads the DENTRAC claim line table for VCDP lines with a paid date in the previous Sunday to Saturday week and writes one 250-byte record per paid service line, after one header record. The file is PGP encrypted and sent over the dedicated file transfer link to the NVCA warehouse landing area. NVCA loads it on Monday.

## 4. File Layout

See the workbook "DENTRAC Weekly Paid Claims Extract Layout". In short: a header with the week ending date, then detail lines. There is no trailer and no control total. Member identity is the VEES member number and suffix.

## 5. Processing Rules

- Only claim lines in status P (paid) are extracted. Denied lines and zero-paid lines are skipped.
- A claim adjusted after it was extracted is not re-sent. Voids are not sent.
- The paid amount includes any prompt-pay interest.
- Procedure codes are copied as keyed by the provider. No validation is done.
- Lines are written in claim number and line number order.

## 6. Error Handling

DTCLM500 has no business error handling. If the job abends, the DENTRAC on-call engineer restarts it from the start; the file is rebuilt in full. NVCA reports load problems by e-mail to the Claims Operations shared mailbox, usually within the week.

## 7. Scheduling

| Step | Time (Eastern) |
|---|---|
| DTCLM500 extract | Sunday 03:00 |
| Transfer to NVCA | Sunday 04:00 |
| NVCA warehouse load | Monday, NVCA schedule |

## 8. Security

PGP encryption with a 4096-bit key pair; dedicated encrypted circuit; files kept for 26 weekly generations on DENTRAC.

## 9. Operations

Average volume in 2024: 61,000 detail lines per week, file size about 15 MB. Restart from the start only. Contact: DENTRAC batch on-call through the Cedar Ridge service desk.

## 10. Known Issues

1. Adjusted and voided claims never reach NVCA, so the NVCA warehouse overstates paid amounts after a claim is reduced or recovered.
2. Interest is hidden in the paid amount, which NVCA cannot separate during invoice reconciliation.
3. Invalid procedure codes keyed by providers are sent as received.
