# Functional Requirements Document: VCDP Provider Directory Feed

Synthetic test document. Not real programme data.

| Item | Value |
|---|---|
| Organisation | Cedar Ridge Dental Administrators, Network Management |
| Version | 0.8 (working draft) |
| Date | 8 December 2026 |
| Author | Tobias Wren, Business Analyst, with Keiko Danvers, Integration Architect |
| Traces to | BRD, VCDP Provider Directory Feed, version 1.0 |

## 1. Overview

A new Directory Publisher service (DPUB) listens for approved changes in ProvMaster, builds directory entries, and calls the NVCA Provider Directory Service (PDS) event API. It also builds the nightly snapshot and the quarterly network adequacy extract. This draft assumes the 15-minute timing in PDR-002; PDR-004 is treated as superseded.

## 2. Events

| FR ID | Requirement | Traces To |
|---|---|---|
| FR-101 | DPUB shall read the ProvMaster change log every 5 minutes and pick up every change with an approval timestamp since the last run. | PDR-002 |
| FR-102 | DPUB shall send one event per directory entry affected by a change, with event type ADD, CHG or TRM. | PDR-002, PDR-013 |
| FR-103 | Each event shall carry an event id (UUID), a sequence number that increases by one per event across all entries, the event timestamp and the ProvMaster approval timestamp. | PDR-005 |
| FR-104 | When PDS returns HTTP 5xx or does not answer within 10 seconds, DPUB shall retry 3 times at 1, 5 and 15 minutes, then place the event on the failed event queue and alert the integration support team. | PNF-001 |
| FR-105 | DPUB shall send events in sequence order and shall not send event n+1 for the same directory entry until event n is acknowledged. | PDR-005 |

## 3. Terminations

| FR ID | Requirement | Traces To |
|---|---|---|
| FR-106 | DPUB shall send a TRM event when a termination is approved, with the termination effective date. PDS hides the entry from the Dentist Finder from that date. | PDR-007 |
| FR-107 | When a location is closed in ProvMaster, DPUB shall send a TRM event for every directory entry at that location with the closure date as the effective date. | PDR-008 |

## 4. Credentials

| FR ID | Requirement | Traces To |
|---|---|---|
| FR-108 | DPUB shall include license number, license state, license expiration date, credentialing approval date and recredentialing due date in every provider block. | PDR-009, PDR-010 |
| FR-109 | DPUB shall calculate the recredentialing due date as the credentialing approval date plus 36 months. | PDR-010 |
| FR-110 | Every night DPUB shall send a TRM event, effective the following day, for each entry whose provider's license expiration date is today. | PDR-012 |
| FR-111 | DPUB shall produce a weekly list of providers whose license expires in the next 60 days. | PDR-011 |

## 5. Locations and Specialties

| FR ID | Requirement | Traces To |
|---|---|---|
| FR-112 | DPUB shall build one directory entry per provider, location and specialty combination that is active in ProvMaster. | PDR-013 |
| FR-113 | DPUB shall include a provider at a location only when the ProvMaster weekly schedule for that location has at least 4 hours of patient time. | PDR-015 |
| FR-114 | DPUB shall standardise addresses with the Cedar Ridge address service and send latitude and longitude to 5 decimal places. A location that cannot be geocoded shall not be sent and shall go to the Network Management data queue. | PDR-016 |
| FR-115 | DPUB shall map ProvMaster specialty codes to NVCA specialty codes using the table in section 7. | PDR-014 |

## 6. Accepting New Patients, Snapshot and Adequacy

| FR ID | Requirement | Traces To |
|---|---|---|
| FR-116 | DPUB shall send the accepting-new-patients status as Y, N, E (existing patients only) or U (unknown). | PDR-017 |
| FR-117 | DPUB shall send status U for a practice whose last confirmation date in ProvMaster is more than 120 days ago. | PDR-019 |
| FR-118 | DPUB shall send a full snapshot file of all active directory entries to PDS at 02:00 Eastern Time every night. | PDR-003 |
| FR-119 | DPUB shall produce the network adequacy extract on the 10th calendar day after quarter end with one row per county and NVCA specialty code. | PDR-020, PDR-021, PDR-022 |
| FR-120 | The adequacy extract shall give provider count, entries accepting new patients, and the number of service locations. | PDR-021 |

## 7. Specialty Mapping

| ProvMaster Specialty | Description | NVCA Specialty Code |
|---|---|---|
| GEN | General dentist | DS01 |
| PED | Pediatric dentist | DS02 |
| END | Endodontist | DS03 |
| PER | Periodontist | DS04 |
| PRO | Prosthodontist | DS05 |
| OMS | Oral and maxillofacial surgeon | DS06 |
| ORT | Orthodontist | |
| DEN | Dental anesthesiologist | |

## 8. PDS Error Responses

| Code | Meaning | DPUB Action |
|---|---|---|
| E400 | Schema error in event | Send to failed event queue. |
| E409 | Sequence gap or duplicate | Resend from the last acknowledged sequence. |
| E422 | Business rule failure, for example unknown specialty code | Send to Network Management data queue. |
| E503 | PDS unavailable | Retry as FR-104. |

## 9. Open Items

1. Owner of the failed event queue and the Network Management data queue is not named.
2. NVCA codes for orthodontist and dental anesthesiologist are not yet provided.
3. Whether a TRM sent ahead of its effective date hides the entry immediately in the Dentist Finder is to be confirmed by NVCA.
