# Cover

| Item | Value |
|---|---|
| Workbook | VEES Fixed-Width Eligibility Extract Layout |
| Notice | Synthetic test document. Not real programme data. |
| Owner | DENTRAC Platform Engineering, Cedar Ridge Dental Administrators |
| Source system | VEES extract job VEESX010 (NVCA) |
| Target | DENTRAC dataset VCDP.ELIG.INBOUND |
| Record length | 300 bytes, fixed width, ASCII after transfer |
| Records | One header (H), one detail (D) per covered person, one trailer (T) |
| Version | 3.2, 14 March 2025 |
| Sample record | D90000000100TESTMEMBER ALPHA... (start of a detail row for a fictional test veteran, member 900000001, suffix 00) |

# Header

| Field | Length | Type | Required | Values | Notes |
|---|---|---|---|---|---|
| Record Type | 1 | A | Y | H | |
| Extract Date | 8 | N | Y | CCYYMMDD | Date VEESX010 ran. |
| Run Number | 6 | N | Y | 000001 to 999999 | Increments every run; not checked by DENTRAC. |
| Source System | 8 | AN | Y | VEES | Left aligned, space filled. |
| Program Code | 4 | A | Y | VCDP | |
| Filler | 273 | AN | N | spaces | |

# Detail

| Field | Length | Type | Required | Values | Notes |
|---|---|---|---|---|---|
| Record Type | 1 | A | Y | D | |
| Member Number | 9 | N | Y | 900000001 to 999999999 in test data | VEES member number of the veteran. Dependants carry the veteran's number. |
| Suffix | 2 | N | Y | 00 to 09 | 00 is the veteran; 01 to 09 are dependants. |
| Last Name | 25 | A | Y | | Upper case. |
| First Name | 15 | A | Y | | Upper case. |
| Middle Initial | 1 | A | N | | |
| Date of Birth | 8 | N | Y | CCYYMMDD | |
| Gender | 1 | A | Y | M, F, U | |
| Address Line 1 | 30 | AN | Y | | |
| Address Line 2 | 30 | AN | N | | |
| City | 20 | A | Y | | |
| State | 2 | A | Y | Postal state code | |
| ZIP Code | 9 | N | Y | | Right filled with zeros when only 5 digits are known. |
| Home Phone | 10 | N | N | | |
| Facility Code | 3 | AN | Y | | NVCA parent facility that manages the veteran's care. |
| Coverage Code | 1 | N | Y | 1, 2, 3 | 1 Preventive, 2 Comprehensive, 3 Interim (frozen). |
| Coverage Effective Date | 8 | N | Y | CCYYMMDD | |
| Coverage End Date | 8 | N | N | CCYYMMDD or spaces | Spaces when coverage is open. |
| Eligibility Category | 2 | AN | Y | A1, A2, B1, B2, D1 | See Code Values. |
| Relationship | 1 | A | Y | V, S, C | V veteran, S spouse, C child. |
| Student Indicator | 1 | A | N | Y, N, space | Children 19 to 23 only. |
| Handicap Indicator | 1 | A | N | Y, N, space | |
| Last Update Date | 8 | N | Y | CCYYMMDD | Date the person last changed in VEES. |
| Last Update User | 8 | AN | N | | VEES user id. |
| Filler | 96 | AN | N | spaces | |

# Trailer

| Field | Length | Type | Required | Values | Notes |
|---|---|---|---|---|---|
| Record Type | 1 | A | Y | T | |
| Detail Count | 9 | N | Y | | Number of D records. |
| Member Number Hash Total | 15 | N | Y | | Sum of Member Number over all D records. |
| Extract Date | 8 | N | Y | CCYYMMDD | Same as header. |
| Filler | 267 | AN | N | spaces | |

# Code Values

| Field | Code | Meaning |
|---|---|---|
| Coverage Code | 1 | Preventive |
| Coverage Code | 2 | Comprehensive |
| Coverage Code | 3 | Interim (no new enrollments since July 2021; DENTRAC treats as Comprehensive) |
| Relationship | V | Veteran |
| Relationship | S | Spouse |
| Relationship | C | Child |
| Eligibility Category | A1 | Full dental, category A |
| Eligibility Category | A2 | Full dental, category A, pending annual review |
| Eligibility Category | B1 | Limited dental, category B |
| Eligibility Category | B2 | Limited dental, category B, pending annual review |
| Eligibility Category | D1 | Dependant of an eligible veteran |
| Gender | M | Male |
| Gender | F | Female |
| Gender | U | Unknown |
