# Cover

| Item | Value |
|---|---|
| Workbook | VCDP Eligibility Feed Modernization, Requirements Tracker |
| Notice | Synthetic test document. Not real programme data. |
| Maintained by | Jordan Pike, Senior Business Analyst |
| Last updated | 20 November 2026 |
| Note | Working list. The BRD is the baseline; rows marked Candidate are not yet in the BRD. |

# Requirements

| ID | Requirement | Category | Priority | Owner | Status | Source | Comments |
|---|---|---|---|---|---|---|---|
| BR-001 | Feed received only through SXG. No e-mail or media. | File Receipt | Must | Graham Whitlow | Baselined | BRD 7.1 | |
| BR-002 | Poll SXG every 30 minutes, 05:00 to 23:00 ET, 7 days. | File Receipt | Must | Keiko Danvers | Baselined | BRD 7.1 | Renata asked whether 15 minutes is possible. |
| BR-003 | One daily change file per business day, one full audit file monthly. | File Receipt | Must | Keiko Danvers | Baselined | BRD 7.1 | |
| BR-004 | Log arrival time, name, size and record count for each file. | File Receipt | Must | Keiko Danvers | Baselined | BRD 7.1 | |
| BR-005 | Alert Enrollment Ops if daily file missing at 09:00 ET on a business day. | Monitoring | Should | Lucia Brandt | Baselined | BRD 7.1 | |
| BR-006 | Reject files that break the naming convention. | Validation | Must | Keiko Danvers | Baselined | BRD 7.1 | |
| BR-007 | Validate every file against the new layout before loading. | Validation | Must | Keiko Danvers | Baselined | BRD 7.2 | |
| BR-008 | Reject file when trailer count does not match. | Validation | Must | Keiko Danvers | Baselined | BRD 7.2 | |
| BR-009 | Reject file when sequence number is out of order. | Validation | Must | Keiko Danvers | Baselined | BRD 7.2 | FRD holds the file for 4 hours instead. Check with Lucia. |
| BR-010 | Reject whole file when more than 3% of member records fail; otherwise partial load. | Validation | Must | Lucia Brandt | Baselined | BRD 7.2 | Threshold discussed in workshop 3. |
| BR-012 | Reject record when effective date is after end date. | Validation | Must | Keiko Danvers | Baselined | BRD 7.2 | |
| BR-014 | Use EPID as the member identifier. | Identity | Must | Desmond Hallward | Baselined | BRD 7.3 | |
| BR-015 | Maintain VEES member number to EPID crosswalk. | Identity | Must | Keiko Danvers | Baselined | BRD 7.3 | |
| BR-016 | Carry claims history across the identifier change. | Identity | Must | Samir Okonjo | Baselined | BRD 7.3 | Frequency limits and annual maximums. |
| BR-017 | Resolve crosswalk exceptions before the next daily file. | Identity | Must | | Baselined | BRD 7.3 | Owner open: see BRD open question 2. |
| BR-018 | Reject EPID already linked to another member unless merge flagged. | Identity | Must | Desmond Hallward | Baselined | BRD 7.3 | |
| BR-019 | Assign one of four coverage tiers from the feed tier code. | Coverage | Must | Owen Marchetti | Baselined | BRD 7.4 | |
| BR-020 | Convert VEES coverage codes to tiers at conversion. | Coverage | Must | Jordan Pike | Baselined | BRD 7.4 | Mapping for code 3 not agreed. |
| BR-021 | Terminations effective end of month. | Coverage | Must | Owen Marchetti | Baselined | BRD 7.4 | |
| BR-022 | Accept retro changes up to 12 months back. | Retro | Must | Owen Marchetti | Baselined | BRD 7.5 | |
| BR-023 | Recovery work item per paid claim affected by a retro termination. | Retro | Must | Victor Amsel | Baselined | BRD 7.5 | |
| BR-024 | Notify Claims Ops of retro changes. | Retro | Should | Victor Amsel | Baselined | BRD 7.5 | Daily list? |
| BR-025 | Reject records more than 180 days retro. | Retro | Must | Owen Marchetti | Baselined | BRD 7.5 | |
| BR-026 | Dependants need an active sponsor EPID. | Dependants | Must | Lucia Brandt | Baselined | BRD 7.6 | |
| BR-027 | Terminate dependants with the sponsor unless continuation Y. | Dependants | Must | Lucia Brandt | Baselined | BRD 7.6 | |
| BR-029 | Process updates within one business day. | Load | Must | Owen Marchetti | Baselined | BRD 7.7 | |
| BR-030 | Load order terminations, changes, adds. | Load | Must | Samir Okonjo | Baselined | BRD 7.7 | |
| BR-031 | Change records update only changed fields. | Load | Should | Samir Okonjo | Baselined | BRD 7.7 | |
| BR-032 | File-level acknowledgement for every file. | Acknowledgement | Must | Keiko Danvers | Baselined | BRD 7.8 | |
| BR-033 | Record-level acknowledgement for every rejected record. | Acknowledgement | Must | Keiko Danvers | Baselined | BRD 7.8 | |
| BR-034 | Work rejected records within two business days. | Errors | Must | | Baselined | BRD 7.9 | NVCA or Cedar Ridge? |
| BR-035 | Resubmit a corrected record in a later daily file. | Errors | Must | Renata Folau | Baselined | BRD 7.9 | |
| BR-036 | Daily reconciliation report per file. | Reconciliation | Must | Lucia Brandt | Baselined | BRD 7.10 | Same as IR-003. |
| BR-037 | Monthly full audit file compared with DENTRAC. | Reconciliation | Must | Lucia Brandt | Baselined | BRD 7.10 | |
| BR-038 | Status dashboard for Enrollment Ops. | Reporting | Could | Lucia Brandt | Baselined | BRD 7.10 | |
| BR-039 | 30-day parallel run with daily comparison. | Cutover | Must | Marisol Venn | Baselined | BRD 7.11 | |
| BR-040 | Switch off VEES only after 99.8% match for 10 business days. | Cutover | Must | Theresa Calloway | Baselined | BRD 7.11 | |
| BR-041 | Files received on a federal holiday are processed on the next business day. | File Receipt | Must | Lucia Brandt | Candidate | Workshop 4 | Raised as BRD open question 1. |
| BR-042 | Files flagged as test (environment T) are never loaded to production DENTRAC. | Validation | Must | Keiko Danvers | Candidate | FRD draft | FR-009 already covers it. |
| BR-044 | Trigger an ID card request for each new member enrolled through the feed. | Load | Should | Lucia Brandt | Candidate | Workshop 2 | BRD puts ID cards out of scope. Confirm with Owen. |
| BR-045 | Show only the last four digits of the EPID on reports that leave Cedar Ridge. | Security | Must | Graham Whitlow | Candidate | Security review | |
| NFR-001 | Daily file to file-level acknowledgement within 2 hours for up to 25,000 records. | Performance | Must | Keiko Danvers | Baselined | BRD 8 | |
| NFR-002 | Full audit file within 8 hours for up to 450,000 records. | Performance | Must | Keiko Danvers | Baselined | BRD 8 | |
| NFR-004 | Encrypt in transit and at rest. | Security | Must | Graham Whitlow | Baselined | BRD 8 | |
| NFR-005 | Log every access to member data; keep logs 6 years. | Security | Must | Graham Whitlow | Baselined | BRD 8 | |
| NFR-007 | Keep files and acknowledgements 7 years. | Security | Must | Graham Whitlow | Baselined | BRD 8 | |
| DR-001 | EPID is 10 digits and assigned only by NVCA. | Data | Must | Desmond Hallward | Baselined | BRD 9 | |
| DR-003 | Store coverage end dates exactly as sent. | Data | Must | Samir Okonjo | Baselined | BRD 9 | Does this clash with BR-021? |
| DR-004 | Effective-dated history of tier, dates and sponsor link. | Data | Must | Samir Okonjo | Baselined | BRD 9 | |
| IR-001 | Daily file pipe-delimited or JSON per ICD 0.9. | Interface | Must | Renata Folau | Baselined | BRD 10 | |
| IR-002 | Acknowledgements returned through SXG. | Interface | Should | Keiko Danvers | Baselined | BRD 10 | |
| IR-003 | Daily reconciliation report to NVCA and Enrollment Ops. | Interface | Must | Lucia Brandt | Baselined | BRD 10 | |
