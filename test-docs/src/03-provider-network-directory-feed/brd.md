!title Business Requirements Document
!subtitle VCDP Provider Directory Feed
!meta Cedar Ridge Dental Administrators, Network Management
!meta Version 1.0, 1 December 2026
!meta Synthetic test document. Not real programme data.
!pagebreak

# 1. Document Control

<!-- widths: 12,18,25,45 -->
| Version | Date | Author | Summary of Changes |
|---|---|---|---|
| 0.2 | 3 November 2026 | Tobias Wren, Business Analyst | First draft. |
| 0.7 | 20 November 2026 | Tobias Wren, Business Analyst | Credentialing and accepting-new-patients sections added after review with Provider Relations. |
| 1.0 | 1 December 2026 | Tobias Wren, Business Analyst | Issued for approval. |

# 2. Background

Cedar Ridge Dental Administrators maintains the dental provider network for the Veterans Community Dental Program (VCDP). Provider data is held in ProvMaster, the Cedar Ridge provider data management system. Veterans find a VCDP dentist through the National Veterans Care Agency (NVCA) public Dentist Finder, which NVCA fills from the Provider Directory Service (PDS).

Today Network Management runs a roster query in ProvMaster on the first business day of each month. An analyst cleans the output in a spreadsheet, removes providers who are not yet credentialed, and sends it to NVCA by encrypted e-mail by the fifth business day. NVCA staff load it into PDS by hand. A provider who joins, moves or leaves the network can therefore be wrong in the Dentist Finder for up to seven weeks. In the 2026 secret-shopper review, 23% of sampled listings had a wrong address, phone number or accepting-new-patients status.

NVCA now offers an event interface to PDS. This project replaces the monthly roster with a near-real-time directory feed, sends credential dates and accepting-new-patients status, and adds a quarterly network adequacy extract.

# 3. Scope

In scope: directory events for provider, location and specialty adds, changes and terminations; nightly full snapshot; credential dates; accepting-new-patients status; quarterly network adequacy extract; handling errors returned by PDS.

Out of scope: provider credentialing itself; provider contracting and fee schedules; the NVCA Dentist Finder user interface; claims and eligibility feeds.

# 4. Stakeholders

<!-- widths: 34,24,42 -->
| Role | Name | Interest |
|---|---|---|
| Director, Network Management | Helena Sorvino | Business owner. |
| Provider Relations Manager | Dmitri Castellanos | Practice contact and attestation. |
| Credentialing Manager | Yusra Adeyemi | Credential dates and expirations. |
| ProvMaster Product Owner | Felix Turnbull | Source system changes. |
| Integration Architect | Keiko Danvers | Event interface design. |
| NVCA Provider Directory Lead | Corinne Waverly | PDS interface and adequacy reporting. |
| Business Analyst | Tobias Wren | Author. |

# 5. Business Requirements

## 5.1 Directory Currency

<!-- widths: 12,74,14 -->
| Req ID | Requirement | Priority |
|---|---|---|
| PDR-001 | The directory shall always reflect the current Cedar Ridge VCDP network. | Must |
| PDR-002 | The system shall send a directory event to NVCA within 15 minutes of a provider, location or specialty add, change or termination being approved in ProvMaster. | Must |
| PDR-003 | The system shall send a full directory snapshot to NVCA every night at 02:00 Eastern Time. | Must |
| PDR-004 | Changes to provider directory data shall reach NVCA within one hour. | Must |
| PDR-005 | Each event shall carry an event identifier and a sequence number so that NVCA can detect missing and duplicate events. | Must |

## 5.2 Terminations

<!-- widths: 12,74,14 -->
| Req ID | Requirement | Priority |
|---|---|---|
| PDR-006 | A provider termination shall be sent on its effective date, so that the provider stays listed until the last day they see VCDP patients. | Must |
| PDR-007 | A provider termination shall be sent as soon as it is approved in ProvMaster, carrying the future termination effective date. | Must |
| PDR-008 | When a service location closes, every directory entry at that location shall be ended with the closure date. | Must |

## 5.3 Credentials

<!-- widths: 12,74,14 -->
| Req ID | Requirement | Priority |
|---|---|---|
| PDR-009 | The system shall send the license number, license state and license expiration date of every listed provider. | Must |
| PDR-010 | The system shall send the recredentialing due date, which is 36 months after the most recent credentialing committee approval date. | Must |
| PDR-011 | Credential expirations shall be monitored. | Must |
| PDR-012 | A provider whose license has expired shall be removed from the directory on the day after the expiration date. | Must |

## 5.4 Locations and Specialties

<!-- widths: 12,74,14 -->
| Req ID | Requirement | Priority |
|---|---|---|
| PDR-013 | Each directory entry shall represent one provider at one service location with one specialty. | Must |
| PDR-014 | Specialty shall be reported using the NVCA specialty codes as agreed. | Must |
| PDR-015 | A provider shall be listed at a service location only if they see patients there at least one half-day each week. | Must |
| PDR-016 | Service location addresses shall be standardised and geocoded to latitude and longitude before they are sent. | Must |

## 5.5 Accepting New Patients

<!-- widths: 12,74,14 -->
| Req ID | Requirement | Priority |
|---|---|---|
| PDR-017 | Each directory entry shall carry an accepting-new-patients status of Yes, No or Existing Patients Only. | Must |
| PDR-018 | Provider Relations shall confirm each practice's accepting-new-patients status every 90 days. | Must |
| PDR-019 | When a practice has not confirmed its accepting-new-patients status in the last 30 days, the system shall send the status as Unknown. | Must |

## 5.6 Network Adequacy

<!-- widths: 12,74,14 -->
| Req ID | Requirement | Priority |
|---|---|---|
| PDR-020 | The system shall produce a network adequacy extract for NVCA each quarter, delivered by the 15th calendar day after quarter end. | Must |
| PDR-021 | The network adequacy extract shall give, for each county, the number of providers in each specialty and how many of them are accepting new patients. | Must |
| PDR-022 | The system shall provide NVCA with a quarterly extract of providers by county and specialty. | Should |

## 5.7 Data Quality and Errors

<!-- widths: 12,74,14 -->
| Req ID | Requirement | Priority |
|---|---|---|
| PDR-023 | Directory data shall be accurate. | Must |
| PDR-024 | Errors returned by NVCA shall be corrected promptly. | Should |

# 6. Non-Functional Requirements

<!-- widths: 12,74,14 -->
| Req ID | Requirement | Priority |
|---|---|---|
| PNF-001 | The event interface shall be available 99.9% of the time, measured monthly, excluding NVCA maintenance windows. | Must |
| PNF-002 | The system shall handle up to 2,000 directory events an hour without delay. | Must |
| PNF-003 | Calls to PDS shall use mutual TLS and OAuth client credentials issued by NVCA. | Must |
| PNF-004 | The solution shall be user-friendly for Network Management staff. | Could |

# 7. Assumptions

1. ProvMaster records an approval timestamp for every provider, location and specialty change.
2. NVCA will supply the specialty code list and a test PDS environment by 1 February 2027.
3. Volumes: about 6,800 providers at 4,100 service locations, giving about 9,300 directory entries; about 900 changes a month.
4. The monthly roster continues until the new feed has run for one full month without a sequence gap.
