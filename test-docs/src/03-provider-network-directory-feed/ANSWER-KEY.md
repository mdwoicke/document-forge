# Answer key: pack 03, VCDP Provider Directory Feed

Synthetic test document. Not real programme data. The flaws listed here are deliberate. None of them is labelled in the documents.

## Requirement counts

- **BRD: 28 requirements.** <!-- count BRD: 28 --> PDR-001 to PDR-024 (24), PNF-001 to PNF-004 (4).
- **FRD: 20 functional requirements**, FR-101 to FR-120. <!-- count FRD: 20 -->

## Planted flaws in the BRD

**Vague (3):** PDR-023 ("Directory data shall be accurate": no measure; the background quotes a 23% error rate but sets no target), PDR-024 ("corrected promptly"), PNF-004 ("user-friendly").

**Conflicting (3 pairs):**
- PDR-002 (event within 15 minutes of approval) against PDR-004 (changes reach NVCA within one hour). The FRD declares PDR-004 superseded without a BRD change.
- PDR-006 (send a termination on its effective date) against PDR-007 (send it as soon as approved, with a future effective date). The FRD follows PDR-007 and leaves open whether PDS hides the entry early.
- PDR-018 (confirm accepting-new-patients status every 90 days) against PDR-019 (send Unknown when not confirmed in the last 30 days). The FRD adds a third value: FR-117 uses 120 days.

**Duplicated (1):** PDR-022 repeats PDR-020 and PDR-021 (quarterly extract by county and specialty) with a weaker priority (Should against Must).

**Missing an owner (2):** PDR-011 ("Credential expirations shall be monitored": by Credentialing? Network Management?), PDR-024 (who corrects NVCA errors). FRD open item 1: the failed event queue and the Network Management data queue have no owner.

**Missing a rule (2):** PDR-011 (what happens when a credential is about to expire or has expired, beyond the license case in PDR-012; the layout carries a sedation permit expiration date with no rule at all); PDR-014 ("NVCA specialty codes as agreed": no mapping in the BRD; the FRD and layout tables have no NVCA code for orthodontist and dental anesthesiologist).

## Correct decomposition of the biggest requirement

**PDR-001 "The directory shall always reflect the current Cedar Ridge VCDP network."** "Always" and "reflect" are not testable, and the requirement has no actor. It should become:

1. **Detect:** pick up every approved provider, location and specialty change in ProvMaster (FR-101).
2. **Build entries:** one directory entry per provider, location and specialty, applying the listing rules: credential valid, at least one half-day a week at the location, address geocoded, specialty mapped (PDR-013 to PDR-016; FR-112 to FR-115).
3. **Publish changes:** ADD, CHG and TRM events within one agreed time limit, with event id and sequence (PDR-002, PDR-004, PDR-005; FR-102, FR-103, FR-105).
4. **Terminate correctly:** provider, location and license-expiry terminations with the right effective dates (PDR-006 to PDR-008, PDR-012; FR-106, FR-107, FR-110).
5. **Keep status fresh:** accepting-new-patients status and its confirmation date (PDR-017 to PDR-019; FR-116, FR-117).
6. **Reconcile:** nightly full snapshot so PDS can correct drift (PDR-003; FR-118).
7. **Handle failures:** retries, failed events and PDS business errors routed to a named owner (PDR-024; FR-104, section 8).
8. **Measure:** a directory accuracy target and how it is measured, replacing PDR-023.

## Traceability findings (FRD against BRD)

- **Business requirements with no functional requirement (9):** <!-- untraced: PDR-001, PDR-004, PDR-006, PDR-018, PDR-023, PDR-024, PNF-002, PNF-003, PNF-004 --> PDR-001, PDR-004, PDR-006, PDR-018, PDR-023, PDR-024, PNF-002, PNF-003, PNF-004. PNF-003 (mutual TLS and OAuth) has no functional or design coverage.
- **Inconsistent values:** adequacy extract on the 10th day after quarter end (FR-119) against the 15th (PDR-020); confirmation window 30, 90 or 120 days; FR-113 turns "one half-day each week" into "at least 4 hours", an unconfirmed interpretation.
- **Partial coverage:** FR-111 (weekly list of licenses expiring within 60 days) covers only licenses and names no recipient, so PDR-011 is still open.

## Other documents

- **Layout:** sedationPermitExpirationDate and wheelchairAccessible have no requirement behind them; specialty codes ORT and DEN have no NVCA code; the legacy roster holds name and address in single cells that must be split (Legacy Roster Columns sheet), and its Notes column has no target.
- **Current-state flow:** 11 steps across Dental Practice, Network Management, ProvMaster and NVCA Directory Team; the manual monthly query, spreadsheet clean-up, encrypted e-mail and hand load by NVCA are the steps the new feed removes; the rejected-row loop back to Provider Relations (dashed red) waits for the next monthly cycle.

## Also present, not planted

Findings a careful reviewer (or the app) may raise that were not designed as test flaws. Do not score them as false positives.

- PNF-002 "without delay" is vague, though it carries a volume figure (2,000 events an hour).
- FR-103 numbers events in one global sequence, while FR-105 orders and blocks per directory entry; a single stuck entry could stall the global sequence that NVCA uses to detect gaps (E409).
- PDR-012 (remove the day after license expiry) and FR-110 (TRM effective the following day) agree, but the nightly job timing against the 02:00 snapshot is not stated.
- The BRD keeps the monthly roster until the feed runs a full month without a sequence gap (assumption 4), but names no one to decide it.
