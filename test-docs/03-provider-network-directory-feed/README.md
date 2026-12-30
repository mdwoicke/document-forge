# Test pack 03: VCDP Provider Directory Feed

Synthetic test document. Not real programme data.

Cedar Ridge Dental Administrators (invented) replaces a monthly provider roster spreadsheet, e-mailed to the National Veterans Care Agency (invented), with a near-real-time directory feed from ProvMaster (invented) to the NVCA Provider Directory Service (invented): adds, changes and terminations, credential dates, location and specialty logic, accepting-new-patients status and a quarterly network adequacy extract. Every organisation, system, person, code and figure is invented. Test providers are named TESTPROVIDER and numbered from 7700000001.

Built by `node --experimental-strip-types --experimental-sqlite --disable-warning=ExperimentalWarning test-docs/build-test-docs.ts` from `test-docs/src/03-provider-network-directory-feed/`.

| File | Intended document type (`SourceDocType`) | What it is |
|---|---|---|
| BRD-provider-directory-feed.pdf | brd (primary) | Business Requirements Document, version 1.0, 28 requirements (PDR and PNF), as a PDF. |
| FRD-provider-directory-feed.md | frd | Functional Requirements Document, working draft 0.8, 20 functional requirements (FR-101 to FR-120). |
| layout-provider-directory-feed.xlsx | file-layout | Event envelope, Provider, Location, Directory Entry, Specialty Codes, Adequacy Extract and the legacy roster columns. |
| flow-current-state.drawio | current-state-flow | Current-state monthly roster process: 4 swimlanes, 11 steps, 11 connectors including the rejected-row loop. |
| ANSWER-KEY.md | (not an input) | What the quality gate and traceability should find. |

The PDF is written with `pdfkit` (already a dependency) rather than the app's own exporter in `server/src/export/pdf.ts`, because that exporter adds its own title page and "Generated with Delivery Forge" line, which a source BRD from a client must not carry.
