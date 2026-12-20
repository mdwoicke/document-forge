# Cover

| Item | Value |
|---|---|
| Workbook | DENTRAC Weekly Paid Claims Extract Layout (DTCLM500) |
| Notice | Synthetic test document. Not real programme data. |
| Owner | DENTRAC Platform Engineering, Cedar Ridge Dental Administrators |
| Target | NVCA Programme Claims Warehouse |
| Record length | 250 bytes, fixed width, ASCII |
| Records | One header (H), then one detail (D) per paid service line. No trailer. |
| Frequency | Weekly, Sunday 03:00 Eastern Time, claims paid Sunday to Saturday of the prior week |
| Version | 2.1, 6 May 2024 |

# Header

| Field | Length | Type | Required | Values | Notes |
|---|---|---|---|---|---|
| Record Type | 1 | A | Y | H | |
| Extract Date | 8 | N | Y | CCYYMMDD | |
| Week Ending Date | 8 | N | Y | CCYYMMDD | Saturday of the reported week. |
| Program Code | 4 | A | Y | VCDP | |
| Filler | 229 | AN | N | spaces | |

# Detail

| Field | Length | Type | Required | Values | Notes |
|---|---|---|---|---|---|
| Record Type | 1 | A | Y | D | |
| Claim Number | 12 | AN | Y | | DENTRAC claim number. |
| Line Number | 3 | N | Y | 001 to 099 | |
| Member Number | 9 | N | Y | | VEES member number. Test data uses 900000001 upward. |
| Suffix | 2 | N | Y | 00 to 09 | |
| Provider Number | 10 | N | Y | | Cedar Ridge network provider number. |
| Provider Name | 30 | AN | Y | | Test data uses TESTPROVIDER names. |
| Date of Service | 8 | N | Y | CCYYMMDD | |
| Procedure Code | 5 | AN | Y | | Not validated. |
| Tooth Number | 2 | AN | N | | |
| Surface | 5 | A | N | M, O, D, B, L, I, F combinations | |
| Billed Amount | 9 | N | Y | 9(7)V99 | Implied decimal. |
| Paid Amount | 9 | N | Y | 9(7)V99 | Implied decimal. Includes any interest. |
| Paid Date | 8 | N | Y | CCYYMMDD | |
| Check Number | 10 | AN | N | | Blank for EFT payments. |
| Claim Status | 1 | A | Y | P | Paid only; denied claims are not extracted. |
| Facility Code | 3 | AN | Y | | NVCA parent facility of the member. |
| Filler | 123 | AN | N | spaces | |
