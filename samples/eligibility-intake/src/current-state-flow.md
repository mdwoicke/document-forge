# Current-State Flow: Eligibility File Intake (PlanCore 6, pipe-delimited)

Source for `Current-State-Flow.drawio`. Lanes run top to bottom in the order listed. Kind is one of start, step, decision, end. Next lists target step ids, with an optional connector label after a colon.

## Lanes

| Lane | Type |
|---|---|
| Employer Group | people |
| Clearinghouse | process |
| Enrollment Operations | people |
| PlanCore 6 | system |

## Steps

| Id | Lane | Column | Kind | Label | Next |
|---|---|---|---|---|---|
| S1 | Employer Group | 1 | start | HR system produces weekly enrollment change extract | S2 |
| S2 | Employer Group | 2 | step | Upload extract to clearinghouse portal | S3 |
| S3 | Clearinghouse | 3 | step | Convert extract to Harborview pipe-delimited layout | S4 |
| S4 | Clearinghouse | 4 | step | Encrypt with PGP and send by FTP to Harborview | S5 |
| S5 | PlanCore 6 | 5 | step | 02:00 nightly batch decrypts and stages all files (ELGIN010) | S6 |
| S6 | PlanCore 6 | 6 | step | Validate each row (ELGIN020) | S7 |
| S7 | PlanCore 6 | 7 | decision | Row valid? | S8:Yes; S9:No |
| S8 | PlanCore 6 | 8 | step | Apply ADD, CHG, DEL to member tables (ELGIN030) | S13 |
| S9 | PlanCore 6 | 8 | step | Write row to reject report RPT-ELG-REJ, e-mailed 06:00 (ELGIN040) | S10 |
| S10 | Enrollment Operations | 9 | step | Analyst reviews reject report in shared mailbox | S11 |
| S11 | Enrollment Operations | 10 | step | E-mail group contact or clearinghouse asking for correction | S12 |
| S12 | Employer Group | 10 | step | Correct data and resubmit through the portal | S2:Resubmit |
| S13 | PlanCore 6 | 11 | step | Coverage updated in member tables; no acknowledgement sent | S14 |
| S14 | Enrollment Operations | 12 | end | Monthly manual count reconciliation in spreadsheet | |
