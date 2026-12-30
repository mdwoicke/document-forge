# Test pack 01: VCDP Eligibility Feed Modernization

Synthetic test document. Not real programme data.

Cedar Ridge Dental Administrators (invented) replaces the nightly fixed-width VEES eligibility extract from the National Veterans Care Agency (invented) into its DENTRAC mainframe claims platform (invented) with an 834-style daily change feed from UEP (invented): new person identifier (EPID) with a crosswalk, four coverage tiers, retroactive changes, dependants linked to a sponsor, file and record acknowledgements, resubmission, reconciliation and a parallel run. Every organisation, programme, system, person, file name, volume and date is invented. Test members are named TESTMEMBER and numbered from 900000001 (VEES) and 9000000001 (EPID).

Built by `node --experimental-strip-types --experimental-sqlite --disable-warning=ExperimentalWarning test-docs/build-test-docs.ts` from the sources in `test-docs/src/01-eligibility-enrollment-feed/`.

| File | Intended document type (`SourceDocType`) | What it is |
|---|---|---|
| BRD-eligibility-feed-modernization-v1.docx | brd (primary) | Business Requirements Document, version 1.0, 54 requirements (BR, NFR, DR, IR). |
| FRD-eligibility-feed-v1.docx | frd | Functional Requirements Document, 44 functional requirements tracing to the BRD, validation rules, crosswalk, tier mapping, error codes. |
| current-gen-tech-spec-VEES-extract.docx | spec-template | Prior-generation technical specification of the legacy VEES extract. Its outline is the template for the next-generation spec. |
| layout-legacy-VEES-fixed-width.xlsx | file-layout | Legacy 300-byte fixed-width layout: Header, Detail, Trailer (with Start and End positions) and Code Values. |
| layout-nextgen-enrollment-feed.xlsx | file-layout | Next-generation delimited/JSON layout: HDR, MBR, TRL, Code Sets and a partly filled Legacy to NextGen Mapping sheet. |
| requirements-tracker.xlsx | requirements-sheet | Working tracker that overlaps the BRD, drops some rows and adds four candidate rows. |
| kickoff-notes.md | meeting-notes | Delivery kickoff notes, 16 November 2026. |
| BRD-eligibility-feed-modernization-v2.docx | brd (later version of the primary) | Version 2.0 of the BRD for the change ripple: 5 reworded, 3 added, 2 removed. Upload it as version 2 of the v1 BRD. |
| ANSWER-KEY.md | (not an input) | What the quality gate, traceability and change detection should find. |
