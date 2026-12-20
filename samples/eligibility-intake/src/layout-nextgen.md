# Eligibility File Layout, Next Generation (300-byte fixed width)

Source for `Eligibility-File-Layout-NextGen.xlsx`. Start and End positions are computed by the build script from the lengths, in order, and each record must total 300 bytes.

## Header (HDR)

| Field Name | Length | Type | Required | Format | Allowed Values | Description |
|---|---|---|---|---|---|---|
| Record Type | 3 | AN | Y | Literal | HDR | Identifies the header record. |
| Sender ID | 15 | AN | Y | Left-justified, space-filled | TIDEWATERDX | Identifier of the sending clearinghouse. |
| Receiver ID | 15 | AN | Y | Left-justified, space-filled | HARBORVIEWHP | Identifier of the receiving health plan. |
| Employer Group Number | 10 | AN | Y | Zero-filled | Configured group numbers | Harborview employer group number. Must match the group number in the file name. |
| File Creation Date | 8 | DT | Y | CCYYMMDD | Valid calendar date | Date the clearinghouse created the file. Must match the date in the file name. |
| File Creation Time | 6 | N | Y | HHMMSS | 000000 to 235959 | Time the clearinghouse created the file, Eastern Time. |
| File Control Number | 9 | N | Y | Zero-filled | 000000001 to 999999999 | Unique number for each file sent for the group. Repeated in the trailer. |
| Replaces Control Number | 9 | N | N | Zero-filled | Spaces or a prior file control number | File control number of the file this file replaces, when it is a resubmission. |
| File Type | 1 | AN | Y | Code | F = full file; C = change-only file | Whether the file lists every covered member or only changes. |
| Layout Version | 4 | AN | Y | Literal | 0200 | Version of this layout. |
| Environment Indicator | 1 | AN | Y | Code | P = production; T = test | Test files must never be loaded to production. |
| Filler | 219 | AN | N | Spaces | Spaces | Reserved. |

## Detail (DTL)

| Field Name | Length | Type | Required | Format | Allowed Values | Description |
|---|---|---|---|---|---|---|
| Record Type | 3 | AN | Y | Literal | DTL | Identifies a detail record. |
| Subscriber ID | 11 | AN | Y | Left-justified | A to Z, 0 to 9 | Harborview subscriber identifier shared by all members of the family. |
| Member Suffix | 2 | N | Y | Zero-filled | 00 = subscriber; 01 to 99 = dependents | Identifies the member within the family. |
| Member Last Name | 35 | AN | Y | Left-justified, space-filled | Letters, space, hyphen, apostrophe | Member's last name. |
| Member First Name | 25 | AN | Y | Left-justified, space-filled | Letters, space, hyphen, apostrophe | Member's first name. |
| Member Middle Initial | 1 | AN | N | Letter or space | A to Z | Member's middle initial. |
| Date of Birth | 8 | DT | Y | CCYYMMDD | Valid calendar date not in the future | Member's date of birth. |
| Gender Code | 1 | AN | Y | Code | M = male; F = female; X = non-binary; U = unknown | Member's gender as reported by the employer. |
| Relationship Code | 2 | AN | Y | Code | SU = subscriber; SP = spouse; DP = domestic partner; CH = child; OD = other dependent | Member's relationship to the subscriber. SU only with suffix 00. |
| Disabled Dependent Indicator | 1 | AN | N | Code | Y = disabled dependent; N or space = not applicable | Marks a dependent who remains eligible because of a disability. |
| Address Line 1 | 40 | AN | Y | Left-justified, space-filled | Printable characters | Residential street address. |
| Address Line 2 | 40 | AN | N | Left-justified, space-filled | Printable characters | Apartment, suite or unit. |
| City | 25 | AN | Y | Left-justified, space-filled | Letters, space, hyphen, period | City of residence. |
| State Code | 2 | AN | Y | Code | Two-letter postal state code | State of residence. |
| ZIP Code | 9 | N | Y | Five digits followed by four digits or four spaces | 0 to 9 | ZIP code with optional ZIP+4. |
| Phone Number | 10 | N | N | Ten digits | 0 to 9 | Member's primary telephone number. |
| Employer Group Number | 10 | AN | Y | Zero-filled | Must equal the header group number | Harborview employer group number. |
| Plan Code | 6 | AN | Y | Code | Plan codes configured for the group | Benefit plan the member is enrolled in. |
| Coverage Level Code | 3 | AN | Y | Code | EMP = employee only; ESP = employee and spouse or partner; ECH = employee and children; FAM = family | Coverage tier for the family. |
| Coverage Effective Date | 8 | DT | Y | CCYYMMDD | Valid calendar date | First day of coverage, or the date a change takes effect. |
| Coverage Termination Date | 8 | DT | N | CCYYMMDD or spaces | Valid calendar date | Last day of coverage. Spaces when coverage is open. Required when the maintenance type code is T. |
| Maintenance Type Code | 1 | AN | Y | Code | A = addition; C = change; T = termination | Type of change carried by the record. |
| Maintenance Reason Code | 2 | AN | Y | Code | 01 = new hire; 02 = qualifying life event; 03 = open enrollment; 04 = demographic correction; 05 = end of employment; 06 = death; 07 = loss of dependent status; 08 = reinstatement; 99 = other | Reason for the change. |
| Employment Status Code | 1 | AN | Y | Code | A = active; C = continuation coverage; R = retiree; L = leave of absence | Subscriber's employment status with the group. |
| Hire Date | 8 | DT | N | CCYYMMDD or spaces | Valid calendar date | Subscriber's date of hire. Subscriber records only. |
| PCP Identifier | 10 | AN | N | Left-justified, space-filled | Harborview provider identifiers | Primary care provider chosen by the member. |
| COB Indicator | 1 | AN | Y | Code | Y = other coverage; N = no other coverage; U = unknown | Whether the member has other health coverage (coordination of benefits). |
| Other Coverage Carrier ID | 10 | AN | N | Left-justified, space-filled | Carrier identifiers published by the clearinghouse | Identifier of the other carrier when the COB indicator is Y. |
| Government Coverage Indicator | 1 | AN | N | Code | Y = enrolled in a government health programme; N = not enrolled; space = unknown | Whether the member also holds government health coverage, used for coordination of benefits. |
| Language Preference Code | 3 | AN | N | Code | Three-letter language code | Member's preferred language for correspondence. |
| Filler | 13 | AN | N | Spaces | Spaces | Reserved. |

## Trailer (TRL)

| Field Name | Length | Type | Required | Format | Allowed Values | Description |
|---|---|---|---|---|---|---|
| Record Type | 3 | AN | Y | Literal | TRL | Identifies the trailer record. |
| Employer Group Number | 10 | AN | Y | Zero-filled | Must equal the header group number | Harborview employer group number. |
| File Control Number | 9 | N | Y | Zero-filled | Must equal the header file control number | Repeats the header file control number. |
| Total Record Count | 9 | N | Y | Zero-filled | 000000003 or more | Number of records in the file, including the header and trailer. |
| Detail Record Count | 9 | N | Y | Zero-filled | 000000001 or more | Number of detail records in the file. |
| Addition Count | 9 | N | Y | Zero-filled | 0 to 9 | Number of detail records with maintenance type code A. |
| Change Count | 9 | N | Y | Zero-filled | 0 to 9 | Number of detail records with maintenance type code C. |
| Termination Count | 9 | N | Y | Zero-filled | 0 to 9 | Number of detail records with maintenance type code T. |
| Control Total | 15 | N | Y | Zero-filled | 0 to 9 | Sum of the coverage effective dates of all detail records, each read as an eight-digit number. |
| Filler | 218 | AN | N | Spaces | Spaces | Reserved. |
