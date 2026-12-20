# Eligibility File Layout, Legacy (pipe-delimited)

Source for `Eligibility-File-Layout-Legacy.xlsx`. Fields are separated by the pipe character. There is no header or trailer record.

## Fields

| Field No | Field Name | Max Length | Type | Required | Format | Allowed Values | Description |
|---|---|---|---|---|---|---|---|
| 1 | SUB_ID | 9 | N | Y | Digits, no padding | 0 to 9 | Subscriber number assigned by the employer. |
| 2 | DEP_SEQ | 1 | N | Y | Single digit | 0 = subscriber; 1 to 9 = dependents | Dependent sequence within the family. |
| 3 | LNAME | 30 | AN | Y | Free text | Any except pipe | Last name. |
| 4 | FNAME | 20 | AN | Y | Free text | Any except pipe | First name. |
| 5 | MI | 1 | AN | N | Letter | A to Z | Middle initial. |
| 6 | DOB | 10 | DT | Y | MM/DD/YYYY | Valid calendar date | Date of birth. |
| 7 | SEX | 1 | N | Y | Code | 1 = male; 2 = female; 0 = unknown | Sex as reported by the employer. |
| 8 | REL | 1 | AN | Y | Code | E = employee; S = spouse; C = child; O = other | Relationship to the employee. |
| 9 | ADDR1 | 35 | AN | Y | Free text | Any except pipe | Street address. |
| 10 | ADDR2 | 35 | AN | N | Free text | Any except pipe | Second address line. |
| 11 | CITY | 25 | AN | Y | Free text | Any except pipe | City. |
| 12 | ST | 2 | AN | Y | Code | Two-letter postal state code | State. |
| 13 | ZIP5 | 5 | N | Y | Five digits | 0 to 9 | ZIP code. ZIP+4 is not carried. |
| 14 | GRP_NO | 8 | N | Y | Digits, no leading zeros | Active PlanCore 6 groups | PlanCore 6 group number. |
| 15 | PLAN_ID | 4 | AN | Y | Code | PlanCore 6 plan identifiers | Plan the member is enrolled in. |
| 16 | COV_TIER | 1 | N | Y | Code | 1 = employee only; 2 = employee and spouse; 3 = employee and children; 4 = family | Coverage tier. |
| 17 | EFF_DT | 10 | DT | Y | MM/DD/YYYY | Valid calendar date | Coverage effective date. |
| 18 | TERM_DT | 10 | DT | N | MM/DD/YYYY or blank | Valid calendar date | Coverage termination date. Blank when open. |
| 19 | ACTION | 3 | AN | Y | Code | ADD; CHG; DEL | Type of change. |
| 20 | REASON | 20 | AN | N | Free text | Any except pipe | Reason supplied by the employer. Not validated. |
| 21 | PCP_NO | 8 | AN | N | Code | PlanCore 6 provider numbers | Primary care provider number. |
| 22 | OTH_INS | 1 | AN | N | Code | Y = other insurance; blank = none or unknown | Other insurance flag. |

## Notes

| Topic | Rule |
|---|---|
| Delimiter | Pipe character. A field may not contain a pipe. |
| Record terminator | Carriage return and line feed. |
| Header and trailer | None. The record count is not transmitted. |
| File name | ELIG_<group number>_<MMDDYYYY>.txt.pgp, with a letter suffix when more than one file is sent on a day. |
| Encryption | PGP with the plan public key; transferred by FTP. |
| Character set | ASCII. Characters outside ASCII are replaced with a question mark by the clearinghouse. |
