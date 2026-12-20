!title Business Requirements Document
!subtitle VCDP Claims Encounter Outbound Feed
!meta Cedar Ridge Dental Administrators
!meta Veterans Community Dental Program (VCDP) Claims Operations and Information Technology
!meta Version 1.0
!meta Issue date: 23 November 2026
!meta Synthetic test document. Not real programme data.
!pagebreak

# 1. Document Control

## 1.1 Revision History

<!-- widths: 12,18,25,45 -->
| Version | Date | Author | Summary of Changes |
|---|---|---|---|
| 0.1 | 30 October 2026 | Amara Lindgren, Business Analyst | First draft after the NVCA encounter data workshop. |
| 0.4 | 13 November 2026 | Amara Lindgren, Business Analyst | Adjustment and void handling added; balancing section rewritten after review by Finance. |
| 1.0 | 23 November 2026 | Amara Lindgren, Business Analyst | Issued for approval. |

## 1.2 Approvals

<!-- widths: 34,22,20,24 -->
| Role | Name | Decision | Date |
|---|---|---|---|
| Claims Operations Manager | Victor Amsel | Approved | 24 November 2026 |
| Program Director, VCDP Operations | Owen Marchetti | Approved | 24 November 2026 |
| Finance Controller, Government Programs | Beatrix Holloway | Approved with comments | 25 November 2026 |
| DENTRAC Platform Owner | Samir Okonjo | Pending | |

# 2. Background

Cedar Ridge Dental Administrators pays dental claims for the Veterans Community Dental Program (VCDP) on DENTRAC and reports them to the National Veterans Care Agency (NVCA). Today DENTRAC job DTCLM500 writes a weekly fixed-width extract of claims paid in the previous week, every Sunday at 03:00 Eastern Time, and sends it to the NVCA Programme Claims Warehouse. The extract carries paid claims only, one row per service line, with no adjustments, no voids and no totals. NVCA has told Cedar Ridge that the warehouse feed will be replaced by a daily encounter feed into the NVCA Encounter Data Repository (EDR) from 1 July 2027.

NVCA uses encounter data to reconcile what it is invoiced each month, to monitor utilization and to report to oversight bodies. In 2026 the monthly reconciliation found differences in 9 of 12 months, mainly because adjusted and voided claims never reached NVCA. Each difference took Finance about three days to explain.

The new feed is daily, carries paid and denied claims, adjustments and voids, validates procedure codes against the VCDP Dental Procedure List, carries full payment details and balancing totals, and receives a response file from NVCA that accepts or rejects each encounter.

# 3. Scope

## 3.1 In Scope

- Daily encounter file from DENTRAC to the NVCA EDR through the Secure Exchange Gateway (SXG).
- Original, adjustment and void encounters.
- Procedure code, tooth and surface validation before sending.
- Payment fields: amounts, payment date, method and reference, interest.
- File balancing to the DENTRAC payment register.
- Processing the NVCA response file, rejects and resubmission.
- Monthly acceptance statistics.

## 3.2 Out of Scope

- Provider payment itself, remittance advice and 1099 reporting.
- Claims adjudication rules and the dental fee schedule.
- History conversion: claims paid before go-live are not resent.
- Changes to the NVCA EDR.

# 4. Stakeholders

<!-- widths: 34,22,44 -->
| Role | Name | Interest |
|---|---|---|
| Claims Operations Manager | Victor Amsel | Owns claim correction and the business outcome. |
| Finance Controller, Government Programs | Beatrix Holloway | Monthly invoice reconciliation with NVCA. |
| DENTRAC Platform Owner | Samir Okonjo | Owns the extract jobs and the payment register. |
| Integration Architect | Keiko Danvers | Designs the outbound feed and response processing. |
| NVCA Encounter Data Manager | Ignatius Mbeki-Rowe | Owns the EDR intake and the response file. |
| Business Analyst | Amara Lindgren | Author. |

# 5. Business Requirements

## 5.1 Reporting Obligation

<!-- widths: 12,74,14 -->
| Req ID | Requirement | Priority |
|---|---|---|
| BR-001 | The plan shall report every adjudicated VCDP dental claim to NVCA. | Must |

## 5.2 Selection and Timing

<!-- widths: 12,74,14 -->
| Req ID | Requirement | Priority |
|---|---|---|
| BR-002 | The system shall send one encounter file to NVCA every calendar day containing every VCDP claim finalized in DENTRAC on the previous calendar day. | Must |
| BR-003 | Claims that are pended or under review shall not be sent until they are finalized. | Must |
| BR-004 | Denied claims shall be sent with the DENTRAC denial reason code for each denied service line. | Should |

## 5.3 Encounter Identity, Adjustments and Voids

<!-- widths: 12,74,14 -->
| Req ID | Requirement | Priority |
|---|---|---|
| BR-005 | Each claim shall be sent with an Encounter ID assigned by Cedar Ridge that is unique across all VCDP encounters. | Must |
| BR-006 | When a finalized claim is adjusted, the system shall send an adjustment encounter that carries the original Encounter ID and the complete corrected claim. | Must |
| BR-007 | When a finalized claim is adjusted, the system shall void the original encounter and send the corrected claim as a new encounter with a new Encounter ID. | Must |
| BR-008 | When a claim is voided in DENTRAC, the system shall send a void encounter for the original Encounter ID with every amount set to zero. | Must |
| BR-009 | Adjustments that arrive late shall be flagged. | Should |

## 5.4 Procedure Code Validation

<!-- widths: 12,74,14 -->
| Req ID | Requirement | Priority |
|---|---|---|
| BR-010 | The system shall validate the procedure code on every service line against the VCDP Dental Procedure List in effect on the date of service. | Must |
| BR-011 | The system shall check that a tooth number, and where required a surface, is present when the procedure on the list requires one. | Must |
| BR-012 | Encounters with invalid procedure codes shall be handled according to the code validation rules. | Must |
| BR-013 | An encounter that fails procedure code validation shall not be sent and shall be held for correction. | Must |

## 5.5 Payment Fields

<!-- widths: 12,74,14 -->
| Req ID | Requirement | Priority |
|---|---|---|
| BR-014 | Each service line shall carry billed, allowed and paid amounts, and each claim shall carry the payment date, payment method and payment reference number. | Must |
| BR-015 | For claims paid by electronic funds transfer, the payment reference number shall be the EFT trace number; for claims paid by cheque, the cheque number. | Must |
| BR-016 | Interest paid on a late-paid claim shall be reported in its own field and shall not be included in the paid amount. | Must |

## 5.6 Balancing

<!-- widths: 12,74,14 -->
| Req ID | Requirement | Priority |
|---|---|---|
| BR-017 | The trailer of each file shall carry the number of encounters, the number of service lines and the total paid amount in the file. | Must |
| BR-018 | The total paid amount in each daily file shall equal the VCDP total in the DENTRAC daily payment register for the same day, less voids. | Must |
| BR-019 | Each file shall balance. | Must |

## 5.7 Response, Rejects and Resubmission

<!-- widths: 12,74,14 -->
| Req ID | Requirement | Priority |
|---|---|---|
| BR-020 | The system shall load every NVCA response file and record the accepted or rejected status of every encounter it lists. | Must |
| BR-021 | Rejected encounters shall be corrected and resubmitted. | Must |
| BR-022 | The system shall report encounter acceptance statistics to VCDP leadership in a timely fashion. | Should |

# 6. Non-Functional Requirements

<!-- widths: 12,74,14 -->
| Req ID | Requirement | Priority |
|---|---|---|
| NFR-001 | The daily encounter file shall be sent to SXG by 12:00 Eastern Time. | Must |
| NFR-002 | The system shall build a daily file of up to 60,000 service lines in 90 minutes or less. | Must |
| NFR-003 | The feed shall have high performance and reliability. | Should |
| NFR-004 | Encounter files and response files shall be retained for 10 years. | Must |
| NFR-005 | Encounter files shall be encrypted in transit and at rest. | Must |

# 7. Interface Requirements

<!-- widths: 12,74,14 -->
| Req ID | Requirement | Priority |
|---|---|---|
| IR-001 | Encounter files shall be delivered through SXG to the folder /vcdp/encounter/out as pipe-delimited text in the layout agreed with NVCA. | Must |
| IR-002 | NVCA requires the daily encounter file in the EDR inbound folder no later than 10:00 Eastern Time. | Must |
| IR-003 | NVCA shall return a response file within two business days of each encounter file, and Cedar Ridge shall load it on the day it arrives. | Must |

# 8. Assumptions and Open Points

1. Volumes: about 11,500 claims and 34,000 service lines per day on average; up to 60,000 lines on the first business day after a holiday.
2. NVCA will publish the VCDP Dental Procedure List as a file each quarter. Who loads it into DENTRAC is not yet agreed.
3. Claims paid before 1 July 2027 that are adjusted after go-live will be sent as adjustments even though the original was only sent in the weekly extract. NVCA has not confirmed it can accept an adjustment for an encounter it never received.
4. The weekly extract stops after the last Sunday before go-live.
