# Answer key: pack 02, VCDP Claims Encounter Outbound Feed

Synthetic test document. Not real programme data. The flaws listed here are deliberate. None of them is labelled in the documents.
<!-- dangling: BR-023 -->

## Requirement counts

- **BRD: 30 requirements.** <!-- count BRD: 30 --> BR-001 to BR-022 (22), NFR-001 to NFR-005 (5), IR-001 to IR-003 (3).
- **FRD: 26 functional requirements**, FR-001 to FR-026. <!-- count FRD: 26 -->

## Planted flaws in the BRD

**Vague (3):** BR-019 ("Each file shall balance": against what, to what tolerance?), BR-022 ("in a timely fashion", and "VCDP leadership" is not a named role), NFR-003 ("high performance and reliability", no figures).

**Conflicting (2 pairs):**
- BR-006 (an adjustment carries the original Encounter ID and replaces the claim in place) against BR-007 (void the original and send a new encounter with a new Encounter ID). The next-generation layout supports both: frequency code A "replaces the prior encounter in place" and O with a Prior Encounter ID.
- NFR-001 (file sent to SXG by 12:00) against IR-002 (NVCA needs it in its inbound folder by 10:00). The FRD adds a third time: FR-020 says 06:00.

**Duplicated (1):** BR-019 repeats BR-017 and BR-018 (trailer totals and balancing to the payment register) in vaguer words.

**Missing an owner (2):** BR-021 ("Rejected encounters shall be corrected and resubmitted": by Claims Operations, Provider Services or the provider? No time limit); BR-013 ("held for correction", by whom?). Assumption 2 also leaves open who loads the quarterly procedure list into DENTRAC.

**Missing a rule (2):** BR-009 ("Adjustments that arrive late shall be flagged": "late" is not defined; only FR-007 defines it, as more than 180 days after the original payment date); BR-012 ("handled according to the code validation rules": the rules are not in the BRD; FR-009 to FR-011 and the P-codes are the only definition).

**Open dependency stated as an assumption:** assumption 3 (adjustments to claims whose originals were only sent in the weekly extract) has no requirement and NVCA has not confirmed it. NVCA reject reason N05 (prior Encounter ID not found) is the likely result.

## Correct decomposition of the biggest requirement

**BR-001 "The plan shall report every adjudicated VCDP dental claim to NVCA."** The actor is "the plan"; "report" and "every adjudicated claim" hide the whole pipeline. It should become:

1. **Select:** every claim finalized (paid, denied, zero paid) on the previous calendar day, plus every claim adjusted or voided that day; pended and review claims excluded (BR-002, BR-003; FR-001 to FR-003).
2. **Identify:** assign the Encounter ID and frequency code, and choose one adjustment model, void-and-replace or adjust-in-place (BR-005 to BR-008; FR-004 to FR-006).
3. **Validate:** procedure code against the list effective on the date of service, tooth and surface where required; hold failures (BR-010 to BR-013; FR-009 to FR-013).
4. **Populate payments:** billed, allowed, paid per line; payment date, method and reference per claim; interest separately (BR-014 to BR-016; FR-014, FR-015).
5. **Build and balance:** trailer counts and totals; paid total less voids equals the DENTRAC payment register (BR-017 to BR-019; FR-016 to FR-018).
6. **Transmit:** through SXG by one agreed deadline (NFR-001 against IR-002; FR-019, FR-020).
7. **Process the response:** load the NVCA response, record accept or reject per encounter (BR-020, IR-003; FR-021, FR-022).
8. **Correct and resubmit:** named owner, time limit, same or new Encounter ID (BR-021; FR-023, FR-024).
9. **Report:** monthly acceptance statistics to a named role (BR-022; FR-026).

## Traceability findings (FRD against BRD)

- **Business requirements with no functional requirement (9):** <!-- untraced: BR-001, BR-004, BR-012, BR-016, NFR-002, NFR-003, NFR-004, NFR-005, IR-002 --> BR-001, BR-004, BR-012, BR-016, NFR-002, NFR-003, NFR-004, NFR-005, IR-002. BR-016 (interest reported separately) is the costly one: the layout has an Interest Amount field, but no FR says how to fill it, and the legacy extract folds interest into the paid amount.
- **Dangling trace:** FR-025 (flag encounters with no response after 5 business days) traces to BR-023, which does not exist.
- **Design decision against a requirement:** the FRD introduction chooses void-and-replace (BR-007) and states that BR-006 is not implemented, but FR-003 still traces to BR-006.
- **Inconsistent values:** send time 06:00 (FR-020), 10:00 (IR-002), 12:00 (NFR-001); late adjustment threshold appears only in FR-007 (180 days).
- **Likely defect in the design:** FR-024 resubmits a corrected encounter with the same Encounter ID, while NVCA reason N02 rejects duplicate Encounter IDs. Whether a resubmission is a duplicate is not agreed.
- **Layout gaps:** SVC Quadrant has no DENTRAC source; frequency code A is defined in Code Sets although the FRD never sends it.

## Current-generation spec, for carried / changed / new tagging

Weekly to daily (changed); paid lines only to paid, denied and zero-paid claims (changed); no adjustments or voids (new: BR-006 to BR-008); interest inside the paid amount (changed: BR-016); no procedure code validation (new: BR-010 to BR-013); no trailer or control totals (new: BR-017 to BR-019); e-mailed load problems (changed: response file, BR-020, IR-003); PGP over the dedicated link (changed: SXG); member identity by VEES member number (changed: EPID, which depends on pack 01).

## Also present, not planted

Findings a careful reviewer (or the app) may raise that were not designed as test flaws. Do not score them as false positives.

- NFR-004 keeps encounter files 10 years; the legacy spec keeps 26 weekly generations. A retention change, not a conflict.
- BR-018 balances "less voids" while the layout's TRL Total Paid says "voids count as zero"; consistent in effect but worded two ways.
- FR-001 runs at 04:00 and selects the previous calendar day, so a claim finalized after midnight but before 04:00 waits a day. Not specified either way.
- The encounter feed identifies members by EPID, which depends on pack 01's crosswalk being live first; no dependency is stated.
