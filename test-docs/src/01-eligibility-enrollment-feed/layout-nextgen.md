# Cover

| Item | Value |
|---|---|
| Workbook | VCDP Enrollment Feed Layout, next generation (UEP to Cedar Ridge) |
| Notice | Synthetic test document. Not real programme data. |
| Owner | Keiko Danvers, Integration Architect, Cedar Ridge (layout content from NVCA Interface Control Document draft 0.9) |
| Status | Working draft. Mapping sheet incomplete. |
| Version | 0.7, 12 November 2026 |

# File Structure

| Item | Value |
|---|---|
| Format | Pipe-delimited text (one record per line, CRLF line ends, UTF-8) or JSON (one document per file, same field names in camel case) |
| Delimiter | Vertical bar. Fields must not contain a vertical bar; NVCA strips it. |
| File name | VCDP_ENR_{type}_{CCYYMMDD}_{nnn}.{ext}, type D daily change or F full audit, ext txt or json |
| Record order | One HDR, then MBR records, then one TRL |
| Daily file | Business days, delivered by 06:00 Eastern Time. Change records only. |
| Full audit file | First calendar day of each month. Every enrolled member, all as transaction type ADD. |
| Maximum size | 25,000 MBR records for a daily file; 450,000 for a full audit file |
| Example MBR line | MBR, 1, ADD, 9000000001, blank, N, SELF, blank, TESTMEMBER, ALPHA (fields shown comma separated here for readability) |

# HDR

| Seq | Field | JSON Element | Type | Max Length | Required | Values | Notes |
|---|---|---|---|---|---|---|---|
| 1 | Record Type | recordType | AN | 3 | Y | HDR | |
| 2 | Sender ID | senderId | AN | 10 | Y | NVCAUEP | |
| 3 | Receiver ID | receiverId | AN | 10 | Y | CRDAVCDP | |
| 4 | File Type | fileType | A | 1 | Y | D, F | |
| 5 | File Date | fileDate | DT | 8 | Y | CCYYMMDD | Used for retroactive limits. |
| 6 | File Sequence Number | fileSequence | N | 6 | Y | 1 to 999999 | Separate sequences for D and F files. |
| 7 | Environment | environment | A | 1 | Y | P, T | T means test. |
| 8 | Layout Version | layoutVersion | AN | 5 | Y | 1.0 | |
| 9 | Created Timestamp | createdTimestamp | DT | 14 | Y | CCYYMMDDHHMMSS | Eastern Time. |

# MBR

| Seq | Field | JSON Element | Type | Max Length | Required | Values | Notes |
|---|---|---|---|---|---|---|---|
| 1 | Record Type | recordType | AN | 3 | Y | MBR | |
| 2 | Record Sequence | recordSequence | N | 6 | Y | 1 upward | Unique within the file. |
| 3 | Transaction Type | transactionType | A | 3 | Y | ADD, CHG, TRM | |
| 4 | EPID | epid | N | 10 | Y | 10 digits | Test range 9000000001 to 9000099999. |
| 5 | Prior EPID | priorEpid | N | 10 | C | 10 digits | Required when Identity Merge Flag is Y. |
| 6 | Identity Merge Flag | identityMergeFlag | A | 1 | Y | Y, N | |
| 7 | Relationship Code | relationshipCode | A | 4 | Y | SELF, SP, CH, OD | See Code Sets. |
| 8 | Sponsor EPID | sponsorEpid | N | 10 | C | 10 digits | Required when Relationship Code is not SELF. |
| 9 | Last Name | lastName | AN | 35 | Y | | Mixed case allowed. |
| 10 | First Name | firstName | AN | 25 | Y | | |
| 11 | Middle Name | middleName | AN | 25 | N | | |
| 12 | Name Suffix | nameSuffix | AN | 10 | N | | |
| 13 | Date of Birth | dateOfBirth | DT | 8 | Y | CCYYMMDD | |
| 14 | Gender Code | genderCode | A | 1 | Y | M, F, X, U | X is new; DENTRAC holds M, F, U only. |
| 15 | Address Line 1 | addressLine1 | AN | 55 | Y | | |
| 16 | Address Line 2 | addressLine2 | AN | 55 | N | | |
| 17 | City | city | AN | 30 | Y | | |
| 18 | State | state | A | 2 | Y | | |
| 19 | ZIP Code | zipCode | N | 9 | Y | 5 or 9 digits | |
| 20 | Phone | phone | N | 10 | N | | |
| 21 | Email | email | AN | 80 | N | | New; no DENTRAC field today. |
| 22 | Care Region Code | careRegionCode | AN | 3 | Y | R01 to R18 | Replaces the VEES facility code. |
| 23 | Tier Code | tierCode | AN | 2 | C | T1, T2, T3, T4 | Required for ADD. |
| 24 | Coverage Effective Date | coverageEffectiveDate | DT | 8 | Y | CCYYMMDD | |
| 25 | Coverage End Date | coverageEndDate | DT | 8 | C | CCYYMMDD or 99991231 | Required for TRM. |
| 26 | Eligibility Reason Code | eligibilityReasonCode | AN | 4 | Y | See Code Sets | |
| 27 | Retroactive Indicator | retroIndicator | A | 1 | Y | Y, N | Y when effective date is before file date. |
| 28 | Continuation Indicator | continuationIndicator | A | 1 | N | Y, N, blank | Dependants only. |
| 29 | Disabled Dependant Indicator | disabledDependantIndicator | A | 1 | N | Y, N, blank | Dependants only. Use not yet defined. |
| 30 | Resubmission Indicator | resubmissionIndicator | A | 1 | Y | Y, N | Y when correcting a rejected record. |
| 31 | Preferred Language | preferredLanguage | A | 3 | N | ENG, SPA, OTH | |

# TRL

| Seq | Field | JSON Element | Type | Max Length | Required | Values | Notes |
|---|---|---|---|---|---|---|---|
| 1 | Record Type | recordType | AN | 3 | Y | TRL | |
| 2 | Member Record Count | memberRecordCount | N | 6 | Y | | Count of MBR records. |
| 3 | Add Count | addCount | N | 6 | Y | | |
| 4 | Change Count | changeCount | N | 6 | Y | | |
| 5 | Termination Count | terminationCount | N | 6 | Y | | |
| 6 | File Sequence Number | fileSequence | N | 6 | Y | | Repeats the header value. |

# Code Sets

| Field | Code | Meaning | DENTRAC Value |
|---|---|---|---|
| Relationship Code | SELF | Veteran (sponsor) | V |
| Relationship Code | SP | Spouse | S |
| Relationship Code | CH | Child | C |
| Relationship Code | OD | Other dependant | |
| Tier Code | T1 | Preventive | VCD01 |
| Tier Code | T2 | Basic Restorative | VCD02 |
| Tier Code | T3 | Comprehensive | VCD03 |
| Tier Code | T4 | Comprehensive Plus Prosthodontics | VCD04 |
| Eligibility Reason Code | STD1 | Standard VCDP enrollment | |
| Eligibility Reason Code | APL1 | Approved on appeal | |
| Eligibility Reason Code | PLT7 | 2027 pilot cohort | |
| Eligibility Reason Code | TRN1 | Transferred from another NVCA programme | |
| Eligibility Reason Code | DEPN | Dependant of an eligible veteran | |
| Gender Code | X | Unspecified or another gender | |

# Legacy to NextGen Mapping

| Legacy Field | Legacy Position | NextGen Field | Transformation Rule | Status | Owner | Notes |
|---|---|---|---|---|---|---|
| Record Type | 1 | Record Type | D becomes MBR | Agreed | Keiko Danvers | |
| Member Number | 2-10 | EPID | Look up in the NVCA one-time crosswalk file | Agreed | Desmond Hallward | Conversion only. |
| Suffix | 11-12 | Relationship Code and Sponsor EPID | Suffix 00 gives SELF; other suffixes take the sponsor EPID of suffix 00 | Open | | Relationship comes from the Relationship field, not the suffix. Which wins? |
| Last Name | 13-37 | Last Name | Direct | Agreed | Keiko Danvers | |
| First Name | 38-52 | First Name | Direct | Agreed | Keiko Danvers | |
| Middle Initial | 53 | Middle Name | Direct | Agreed | Keiko Danvers | |
| Date of Birth | 54-61 | Date of Birth | Direct | Agreed | Keiko Danvers | |
| Gender | 62 | Gender Code | Direct | Agreed | Keiko Danvers | X has no legacy source. |
| Address Line 1 | 63-92 | Address Line 1 | Direct | Agreed | Keiko Danvers | |
| Address Line 2 | 93-122 | Address Line 2 | Direct | Agreed | Keiko Danvers | |
| City | 123-142 | City | Direct | Agreed | Keiko Danvers | |
| State | 143-144 | State | Direct | Agreed | Keiko Danvers | |
| ZIP Code | 145-153 | ZIP Code | Drop trailing 0000 | Agreed | Keiko Danvers | |
| Home Phone | 154-163 | Phone | Direct | Agreed | | |
| Facility Code | 164-166 | Care Region Code | | Open | | NVCA to supply facility to region table. |
| Coverage Code | 167 | Tier Code | See FRD 6.2 | Open | Jordan Pike | Code 3 not mapped. |
| Coverage Effective Date | 168-175 | Coverage Effective Date | Direct | Agreed | Keiko Danvers | |
| Coverage End Date | 176-183 | Coverage End Date | Spaces become 99991231 | Agreed | Keiko Danvers | |
| Eligibility Category | 184-185 | Eligibility Reason Code | | Open | | No crosswalk from categories to reason codes. |
| Relationship | 186 | Relationship Code | V to SELF, S to SP, C to CH | Agreed | Keiko Danvers | |
| Student Indicator | 187 | | | | | |
| Handicap Indicator | 188 | Disabled Dependant Indicator | Probably direct | Open | | |
| Last Update Date | 189-196 | | Not carried | Agreed | Keiko Danvers | |
| Last Update User | 197-204 | | Not carried | Agreed | | |
| | | Email | No legacy source | New | | |
| | | Retroactive Indicator | No legacy source | New | | |
| | | Continuation Indicator | No legacy source | New | | |
| | | Preferred Language | | | | |
