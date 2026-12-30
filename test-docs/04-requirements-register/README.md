# Test pack 04: VCDP requirements register

Synthetic test document. Not real programme data.

A reviewed requirements register for the Veterans Community Dental Program (invented), kept by Cedar Ridge Dental Administrators (invented), for the register lane of Document Forge (Intake, tick "This workbook is a requirements register"). Every organisation, programme, system, person, file and number is invented. One row is one requirement that must reach Jira word for word; the workbook is messy on purpose, so the Jira debt check has something to find.

Built by `node --experimental-strip-types --experimental-sqlite --disable-warning=ExperimentalWarning test-docs/build-register-docs.ts` (deterministic: two builds give the same bytes; the other packs are not rebuilt). `--wave2` builds only the wave 2 files. The sha256 of requirements-register.xlsx and feature-form-template.docx is pinned in the script: every run checks it and no build writes either file if its bytes would change. The rows are defined in `server/src/reqregister/fixture.ts`, so the unit tests seed exactly what is in the workbook.

| File | What it is |
|---|---|
| requirements-register.xlsx | Three sheets. **Register**: a title on row 1, the synthetic line on row 2, the header on row 3 (Capability, Capability Blueprint, Source, Final Requirement, Solution, Future State Process Map, Technical Inventory Item, Feature, New for new system, Notes), 62 rows and one blank row after the 30th. **Blueprint**: the capability map, 30 numbered nodes over levels 1 to 4 (1.3 Member portal struck through as a whole, 1.2.2 Welcome kit struck through on its number, 2.3.2 with " and appeals" struck through inside the title). Capability numbers are text cells. **Flow Inventory**: 8 flows (FL-01 to FL-08) with a hyperlink to each flow file. |
| feature-form-template.docx | A feature form template: 9 headings in a different order and wording from the built-in outline, one of which ("Delivery notes for the vendor") matches no block. |
| flows/*.drawio | Wave 2 (Register > Flows). Four draw.io files: three named after Flow Inventory entries (FL-01-enrollment-intake, FL-04-credentialing, FL-06-referral, the file names the inventory links to) and whiteboard-sketch.drawio, which matches no flow. Tech-dev callouts with references spelled several ways, one with no reference, one reference used twice, ordinary shapes, a shape with markup and one whose label starts like a formula; FL-04 has two pages, the second stored compressed as draw.io does. Plain XML, LF line endings. |
| current-system-baseline.xlsx | Wave 2 (Register > Baseline). A current-system Jira mapping document: sheet **Current system** with a title on row 1, the synthetic line on row 2 and the header on row 3 (Key, Summary, Description, Feature), 40 items: 15 whose Description is word for word a register row's requirement, 8 near copies, 17 unrelated (hostile cells among them), under 6 old feature names. Map Key as the key, Description as the text (Summary is a short title) and Feature as the group. A second sheet, About. |
| ANSWER-KEY.md | What each messy row is and what the check must say about it, and what the wave 2 files hold. |

Feature forms in wave 2 do not draw the flow picture: under the future-state heading the form names the flow file of each cited flow and lists the tech-dev callouts a person linked to the feature on Register > Flows (or says none is linked yet). The callout rule of Register > Flows is ASSUMED until the team's real flow files arrive.

Row ids: on a first import the rows get R-0001 to R-0062 in sheet order (the blank row gets no id). The sheet row of R-n is n + 3 for n up to 30 and n + 4 after the blank row.

Expected counts after a first import: 62 rows, 30 capabilities, 4 descoped (1.2.2, 1.3, 1.3.1, 1.3.2), 1 partly struck, 8 flows, 2 rows under a descoped capability with no decision (R-0016, R-0018). Solution as typed: 42 Dev (any spelling), 9 Config, 7 Business Process, 1 blank, 3 not one of the three.
