# Cover

| Item | Value |
|---|---|
| Workbook | VCDP Provider Directory Feed Layout (ProvMaster to NVCA PDS) |
| Notice | Synthetic test document. Not real programme data. |
| Owner | Keiko Danvers, Integration Architect |
| Format | JSON event per directory entry over HTTPS; nightly snapshot as JSON Lines file; quarterly adequacy extract as pipe-delimited text |
| Version | 0.4, 5 December 2026 |

# Event Envelope

| Seq | Element | Type | Max Length | Required | Values | Notes |
|---|---|---|---|---|---|---|
| 1 | eventId | AN | 36 | Y | UUID | |
| 2 | sequenceNumber | N | 12 | Y | | Increases by one per event. |
| 3 | eventType | A | 3 | Y | ADD, CHG, TRM | |
| 4 | eventTimestamp | DT | 20 | Y | ISO date-time, UTC | |
| 5 | approvalTimestamp | DT | 20 | Y | ISO date-time, UTC | From ProvMaster. |
| 6 | effectiveDate | DT | 10 | Y | CCYY-MM-DD | |
| 7 | directoryEntryId | AN | 20 | Y | | Provider id + location id + specialty. |

# Provider

| Seq | Element | Type | Max Length | Required | Values | Notes |
|---|---|---|---|---|---|---|
| 1 | providerId | N | 10 | Y | | Cedar Ridge network provider number. Test range 7700000001 upward. |
| 2 | lastName | AN | 35 | Y | | Test data uses TESTPROVIDER. |
| 3 | firstName | AN | 25 | Y | | |
| 4 | degree | AN | 6 | Y | DDS, DMD | |
| 5 | gender | A | 1 | N | M, F, X, U | |
| 6 | languages | AN | 60 | N | | Comma separated. |
| 7 | licenseNumber | AN | 15 | Y | | |
| 8 | licenseState | A | 2 | Y | | |
| 9 | licenseExpirationDate | DT | 10 | Y | | |
| 10 | credentialingApprovalDate | DT | 10 | Y | | |
| 11 | recredentialingDueDate | DT | 10 | Y | | Approval date plus 36 months. |
| 12 | sedationPermitExpirationDate | DT | 10 | N | | New field; rule for expiry not defined. |

# Location

| Seq | Element | Type | Max Length | Required | Values | Notes |
|---|---|---|---|---|---|---|
| 1 | locationId | N | 8 | Y | | ProvMaster location id. |
| 2 | practiceName | AN | 60 | Y | | |
| 3 | addressLine1 | AN | 55 | Y | | Standardised. |
| 4 | addressLine2 | AN | 55 | N | | |
| 5 | city | AN | 30 | Y | | |
| 6 | state | A | 2 | Y | | |
| 7 | zipCode | N | 9 | Y | | |
| 8 | countyCode | N | 5 | Y | | Used for adequacy. |
| 9 | latitude | DEC | 10 | Y | 5 decimal places | |
| 10 | longitude | DEC | 11 | Y | 5 decimal places | |
| 11 | phone | N | 10 | Y | | |
| 12 | wheelchairAccessible | A | 1 | N | Y, N, U | |

# Directory Entry

| Seq | Element | Type | Max Length | Required | Values | Notes |
|---|---|---|---|---|---|---|
| 1 | directoryEntryId | AN | 20 | Y | | |
| 2 | nvcaSpecialtyCode | AN | 4 | Y | See Specialty Codes | |
| 3 | acceptingNewPatients | A | 1 | Y | Y, N, E, U | |
| 4 | acceptingConfirmedDate | DT | 10 | Y | | Last confirmation by the practice. |
| 5 | hoursPerWeek | N | 3 | Y | | Patient hours at this location. |
| 6 | entryStartDate | DT | 10 | Y | | |
| 7 | entryEndDate | DT | 10 | N | | |

# Specialty Codes

| ProvMaster | Description | NVCA Code |
|---|---|---|
| GEN | General dentist | DS01 |
| PED | Pediatric dentist | DS02 |
| END | Endodontist | DS03 |
| PER | Periodontist | DS04 |
| PRO | Prosthodontist | DS05 |
| OMS | Oral and maxillofacial surgeon | DS06 |
| ORT | Orthodontist | |
| DEN | Dental anesthesiologist | |

# Adequacy Extract

| Seq | Field | Type | Max Length | Required | Notes |
|---|---|---|---|---|---|
| 1 | Quarter | AN | 6 | Y | CCYYQn |
| 2 | County Code | N | 5 | Y | |
| 3 | NVCA Specialty Code | AN | 4 | Y | |
| 4 | Provider Count | N | 6 | Y | Distinct providers. |
| 5 | Accepting New Patients Count | N | 6 | Y | Entries with status Y. |
| 6 | Location Count | N | 6 | Y | |

# Legacy Roster Columns

| Column | Legacy Header | Notes | New Element |
|---|---|---|---|
| A | Provider Number | | providerId |
| B | Provider Name | Last, First in one cell | lastName, firstName |
| C | Degree | | degree |
| D | Specialty | ProvMaster code | nvcaSpecialtyCode |
| E | Practice Name | | practiceName |
| F | Address | Street, city, state and ZIP in one cell | addressLine1, city, state, zipCode |
| G | Phone | | phone |
| H | Accepting New Patients | Yes or No | acceptingNewPatients |
| I | Effective Date | | entryStartDate |
| J | Notes | Free text from the analyst | |
