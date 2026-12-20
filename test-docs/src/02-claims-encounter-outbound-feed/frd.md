!title Functional Requirements Document
!subtitle VCDP Claims Encounter Outbound Feed: DENTRAC to NVCA EDR
!meta Cedar Ridge Dental Administrators
!meta Version 0.9 (review draft)
!meta Issue date: 4 December 2026
!meta Synthetic test document. Not real programme data.
!pagebreak

# 1. Introduction

This document describes the functions needed to build the daily VCDP encounter feed defined in the Claims Encounter Outbound Feed BRD, version 1.0. Functional requirements trace to the BRD. The new components are the Encounter Builder (ENB), a DENTRAC batch job family that selects and formats encounters, and the Response Loader (RSL), which reads NVCA response files.

Design decision taken for this draft: adjustments are sent as a void of the original encounter followed by a new encounter (the BR-007 approach). BR-006 is not implemented. This needs confirming with Claims Operations and NVCA before sign-off.

# 2. Selection

<!-- widths: 12,66,22 -->
| FR ID | Requirement | Traces To |
|---|---|---|
| FR-001 | ENB shall run daily at 04:00 Eastern Time and select every VCDP claim whose DENTRAC finalized date is the previous calendar day. | BR-002 |
| FR-002 | ENB shall treat claim status P (paid), D (denied) and Z (zero paid) as finalized. Status H (held), R (review) and S (suspended) shall not be selected. | BR-003 |
| FR-003 | ENB shall select every claim adjusted or voided on the previous calendar day, including claims originally paid before go-live. | BR-006, BR-008 |
| FR-004 | ENB shall assign each new encounter an Encounter ID of the form VCD followed by the file date and a 7-digit sequence, for example VCD202707010000001. | BR-005 |

# 3. Adjustments and Voids

<!-- widths: 12,66,22 -->
| FR ID | Requirement | Traces To |
|---|---|---|
| FR-005 | For an adjusted claim, ENB shall write a void encounter (frequency code V) for the most recent accepted Encounter ID of the claim, followed by an original encounter (frequency code O) with a new Encounter ID and the Prior Encounter ID field set to the voided Encounter ID. | BR-007 |
| FR-006 | For a voided claim, ENB shall write a void encounter (frequency code V) for the most recent accepted Encounter ID, with billed, allowed, paid and interest amounts set to 0.00. | BR-008 |
| FR-007 | ENB shall set the Late Adjustment Indicator to Y on any void or replacement encounter written more than 180 days after the original encounter's payment date. | BR-009 |
| FR-008 | ENB shall not write a void for an Encounter ID that NVCA rejected; the rejected encounter shall be corrected through the resubmission process instead. | BR-021 |

# 4. Validation Before Sending

<!-- widths: 12,66,22 -->
| FR ID | Requirement | Traces To |
|---|---|---|
| FR-009 | ENB shall check each service line procedure code against the VCDP Dental Procedure List table effective on the date of service. A code not on the list, or not effective on the date of service, fails with code P10. | BR-010 |
| FR-010 | When the list marks a procedure as tooth required, a blank tooth number fails with code P20. When it marks the procedure as surface required, a blank surface fails with code P21. | BR-011 |
| FR-011 | Tooth numbers shall be 1 to 32 for permanent teeth or A to T for primary teeth; any other value fails with code P22. | BR-011 |
| FR-012 | An encounter with one or more failing service lines shall be written to the encounter hold table with every failure code and shall not be included in the file. | BR-013 |
| FR-013 | Held encounters shall be re-checked every day and included in the next file once all service lines pass. | BR-013 |

# 5. Payment Fields

<!-- widths: 12,66,22 -->
| FR ID | Requirement | Traces To |
|---|---|---|
| FR-014 | ENB shall populate Billed Amount, Allowed Amount and Paid Amount on every SVC record from the DENTRAC line amounts, with two decimal places and no currency symbol. | BR-014 |
| FR-015 | ENB shall populate Payment Date, Payment Method (EFT or CHK) and Payment Reference on every CLM record. For EFT the reference is the EFT trace number; for CHK, the cheque number. Denied claims carry blank payment fields. | BR-014, BR-015 |

# 6. Balancing and File Build

<!-- widths: 12,66,22 -->
| FR ID | Requirement | Traces To |
|---|---|---|
| FR-016 | ENB shall write one HDR record, all CLM and SVC records grouped by encounter, and one TRL record. | IR-001 |
| FR-017 | The TRL record shall carry the encounter count, service line count, total billed, total paid and total interest for the file. | BR-017 |
| FR-018 | Before sending, ENB shall compare total paid less voided paid in the file with the VCDP total of the DENTRAC daily payment register. A difference of more than 0.00 shall stop the file and alert the DENTRAC on-call engineer. | BR-018, BR-019 |
| FR-019 | ENB shall name each file VCDP_ENC_{CCYYMMDD}_{nn}.txt and place it in /vcdp/encounter/out. | IR-001 |
| FR-020 | ENB shall send the file by 06:00 Eastern Time. | NFR-001 |

# 7. Response Processing

<!-- widths: 12,66,22 -->
| FR ID | Requirement | Traces To |
|---|---|---|
| FR-021 | RSL shall poll /vcdp/encounter/resp hourly and load each response file the day it arrives. | IR-003 |
| FR-022 | RSL shall record, for each Encounter ID in the response, the status A (accepted) or R (rejected) and up to five NVCA reject reason codes. | BR-020 |
| FR-023 | RSL shall place every rejected encounter in the Claims Operations encounter correction queue. | BR-021 |
| FR-024 | After correction, ENB shall resubmit the encounter with the same Encounter ID and the Resubmission Indicator set to Y. | BR-021 |
| FR-025 | RSL shall flag any Encounter ID sent more than 5 business days earlier that has no response. | BR-023 |
| FR-026 | RSL shall produce a monthly acceptance report showing encounters sent, accepted, rejected, resubmitted and outstanding. | BR-022 |

# 8. Code Tables

## 8.1 Validation Failure Codes (Cedar Ridge, not sent)

<!-- widths: 15,85 -->
| Code | Meaning |
|---|---|
| P10 | Procedure code not on the VCDP Dental Procedure List for the date of service. |
| P20 | Tooth number required and missing. |
| P21 | Surface required and missing. |
| P22 | Tooth number not valid. |

## 8.2 Sample of the VCDP Dental Procedure List (test values)

<!-- widths: 15,45,13,13,14 -->
| Code | Description | Tooth Required | Surface Required | Effective From |
|---|---|---|---|---|
| K3011 | Routine check-up examination | N | N | 20250101 |
| K3012 | Emergency examination | N | N | 20250101 |
| K3105 | Scale and polish, adult | N | N | 20250101 |
| K4201 | Filling, metal, single surface | Y | Y | 20250101 |
| K4210 | Filling, tooth-coloured, single surface, back tooth | Y | Y | 20250101 |
| K4402 | Crown, all-ceramic | Y | N | 20250101 |
| K6001 | Full denture, upper | N | N | 20270101 |
| K7701 | Tooth removal, uncomplicated | Y | N | 20250101 |

## 8.3 NVCA Reject Reason Codes (from NVCA, partial)

<!-- widths: 15,85 -->
| Code | Meaning |
|---|---|
| N01 | Member not eligible on date of service. |
| N02 | Duplicate Encounter ID. |
| N05 | Prior Encounter ID not found. |
| N09 | Paid amount greater than allowed amount. |
