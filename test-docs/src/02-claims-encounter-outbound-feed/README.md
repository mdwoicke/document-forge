# Test pack 02: VCDP Claims Encounter Outbound Feed

Synthetic test document. Not real programme data.

Cedar Ridge Dental Administrators (invented) replaces its weekly fixed-width paid claims extract to the National Veterans Care Agency (invented) with a daily encounter feed into the NVCA Encounter Data Repository (invented): paid and denied claims, adjustments and voids, procedure code validation against an invented procedure list (codes K3011 and so on), payment and interest fields, late-arriving adjustments, NVCA rejects and resubmission, and balancing totals. Every organisation, system, person, code and figure is invented.

Built by `node --experimental-strip-types --experimental-sqlite --disable-warning=ExperimentalWarning test-docs/build-test-docs.ts` from `test-docs/src/02-claims-encounter-outbound-feed/`.

| File | Intended document type (`SourceDocType`) | What it is |
|---|---|---|
| BRD-claims-encounter-outbound-feed.docx | brd (primary) | Business Requirements Document, version 1.0, 30 requirements. |
| FRD-claims-encounter-outbound-feed.docx | frd | Functional Requirements Document, review draft 0.9, 26 functional requirements with code tables. |
| layout-legacy-weekly-paid-claims.xlsx | file-layout | Legacy 250-byte fixed-width weekly extract: Header and Detail (no trailer). |
| layout-nextgen-daily-encounter.xlsx | file-layout | Next-generation pipe-delimited layout: HDR, CLM, SVC, TRL and Code Sets. |
| current-gen-spec-weekly-claims-extract.md | spec-template | Short current-generation technical specification of the weekly extract. |
| ANSWER-KEY.md | (not an input) | What the quality gate and traceability should find. |
