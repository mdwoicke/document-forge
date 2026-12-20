# Delivery Forge sample project: Harborview Eligibility File Intake

Everything in this folder is **synthetic**. Harborview Health Plan, PlanCore 6, Meridian Enrollment Hub, Tidewater Data Exchange, the employer groups, the people named in sign-off tables and every number are invented.

## Build

```
node samples/build-samples.ts                 # build every file, then re-open and verify them (exit code 1 on failure)
node samples/build-samples.ts --verify-only   # verify what is on disk
node samples/build-samples.ts --results-only  # regenerate results/ with the default test ids
```

The sources are Markdown under `eligibility-intake/src/`. The script converts them with `docx` and `exceljs`, writes `CHANGES-v1-to-v2.md` and `sample.json`, and verifies with `mammoth`, `exceljs`, `fast-xml-parser` and `diff`. The generated files are committed alongside the sources so the app can load the sample without building it.

## Layout

| Path | What it is |
|---|---|
| `eligibility-intake/sample.json` | Manifest: project name, key `HEFI`, description, files with their intended `docType`, which file is primary, the later version of the primary, and where the results are. |
| `eligibility-intake/files/BRD-Eligibility-File-Intake-v1.docx` | Primary BRD, version 1.0. 12 pages in Word, about 4,000 words, 57 requirements (BR-001 to BR-045, NFR-001 to NFR-006, DR-001 to DR-003, IR-001 to IR-003). |
| `eligibility-intake/files/BRD-Eligibility-File-Intake-v2.docx` | Version 2.0 of the BRD, built from the v1 source through the patch list `V2_PATCHES` in the build script. 58 requirements. |
| `eligibility-intake/CHANGES-v1-to-v2.md` | The exact v1 to v2 change list (generated from the same patch list). Change detection is judged against it. |
| `eligibility-intake/files/Requirements-Capability-Map.xlsx` | Sheets "Requirements" (61 rows: the 57 BRD rows plus BR-051 to BR-054, which the BRD lacks) and "Capability Map" (1.0 to 7.0 with sub-capabilities). |
| `eligibility-intake/files/TechSpec-Eligibility-Intake-PlanCore6-PriorGen.docx` | Prior-generation technical specification (8 pages, sections 1 to 13). Use as the `spec-template`: it describes the old nightly pipe-delimited batch. |
| `eligibility-intake/files/Eligibility-File-Layout-NextGen.xlsx` | 300-byte fixed-width layout: "Header (HDR)" 12 fields, "Detail (DTL)" 31 fields, "Trailer (TRL)" 10 fields; each record contiguous from 1 to 300. |
| `eligibility-intake/files/Eligibility-File-Layout-Legacy.xlsx` | Legacy pipe-delimited layout, 22 fields with different names and codes, plus a Notes sheet. |
| `eligibility-intake/files/Current-State-Flow.drawio` | Uncompressed draw.io diagram: 4 swimlanes, 14 steps, 14 connectors, including the red dashed manual e-mail reject loop. |
| `eligibility-intake/files/Kickoff-Meeting-Notes.md` | One page of kickoff notes. |
| `eligibility-intake/files/Companion-Guide-Excerpt.md` | Clearinghouse file submission rules (naming, windows, size, control totals). |
| `eligibility-intake/results/` | 12 recorded test runs, `manifest.json` and `test-model.json` (the test ids, titles and capabilities the runs were generated from). |
| `eligibility-intake/recordings/` | Model responses recorded from a live run of the pipeline on this sample (one JSON file per task and chunk). The app imports them at start, and the mock provider replays them, so the full package can be rebuilt offline. |
| `eligibility-intake/recorded-run.json` | What a replay of those recordings must reproduce: calls and item counts per stage for v1 and v2, the v2 change list and the stale set. `tests/integration/sample-replay.test.ts` checks against it. |
| `eligibility-intake/src/` | Markdown sources for all of the above. |

### `sample.json` shape

```
{ name, key, description, synthetic: true,
  files: [{ file, docType, format, primary?, version?, title }],        // file paths relative to eligibility-intake/
  laterVersions: [{ file, docType, format, versionOf, version, title, changes }],
  results: { dir, manifest, testIdPattern, note } }
```

`docType` values are the `SourceDocType` values in `shared/types.ts`. The v2 BRD is not in `files`; it is meant to be uploaded later as version 2 of the primary document to demonstrate the change ripple.

### `results/manifest.json` shape

An array, in run order: `{ file, date, ranAt, format, label }`, where `format` is `junit`, `playwright-json` or `cucumber-json` (the `TestRunSummary.format` values). Every file name starts with its ISO date, for example `2026-11-23-run-01-junit.xml`.

## Recorded test results

**The TC ids in `results/` match the recorded run of the sample pipeline.** They were regenerated from the replayed project's real test cases (245 tests, each mapped to the capability its requirement derives from), and that test model is saved in `results/test-model.json`, which `--verify-only` checks against. Without that file the generator falls back to 120 default ids, six per sub-capability, titled `TC-0001 <short title>`. To regenerate after the recordings change:

```ts
import { generateResults } from './samples/build-samples.ts';
generateResults(testIds, capabilitiesByTest, 'samples/eligibility-intake/results', { titles });
// testIds: string[]; capabilitiesByTest: Record<string, string> such as { 'TC-0031': '4.1' }; titles is optional
```

Importing the module does not run the build. The generator is seeded, so the same inputs always give the same files. The story it writes:

- 12 runs from 23 November to 11 December 2026: JUnit XML on odd runs, Playwright JSON on even runs, Cucumber JSON on run 7.
- Run 1 executes about a fifth of the tests and most fail; run 12 executes all but five and nearly all pass (default ids: 25 executed and 3 passed in run 1; 115 executed and 112 passed, 2 flaky, 1 failed in run 12).
- A load-to-core cluster (the first 8 tests whose capability starts with `4`) fails in every run until run 9 and passes from run 9 on. In run 5 the PlanCore 6 test region is down and those tests are skipped as blocked.
- 3 tests flip between pass and fail repeatedly. In Playwright runs, a flaky test's failure is followed by a passing retry, so Playwright reports it as `flaky`.
- 5 tests are never run: they are absent from every file.
- Titles start with the TC id; Playwright specs also carry the tag `@TC-nnnn`, and Cucumber scenarios carry a `@TC-nnnn` tag.

The verification step checks the story for the test model in use (`test-model.json`, or the default ids): 12 runs, one Cucumber run, 5 never-run, exactly 3 tests with 3 or more pass/fail flips, the cluster failing before run 9 and passing from run 9, and Playwright `stats` adding up.

## Recordings and replay

The recordings come from one live run with the Claude provider (CLI transport). Only responses for the current prompt versions are exported:

```
node scripts/export-recordings.ts --db <data dir>/forge.db --out samples/eligibility-intake/recordings --clean
```

A replay needs no model: create the sample (`POST /api/projects/sample`), pick the mock provider and run the stages, for example with `node scripts/drive.ts --provider mock --expect-replay`. Every call is then served from a recording and no item comes from the built-in heuristic. When a prompt version changes, its recordings stop matching and must be recorded again.

## Answer key: what the quality gate should find in BRD v1

**Vague (6):** BR-007 ("user-friendly"), BR-016 ("appropriately"), BR-024 ("where possible"), BR-030 ("in a timely manner"), BR-037 ("appropriate"), BR-044 ("easy to use", "appropriate staff", "in a timely manner").

**Compound (3):** BR-027 "The plan shall process eligibility updates within one business day of receipt." ("process" hides receive, validate, translate, load and acknowledge, and the actor is the plan, not the system); BR-015 (plan code valid for group, subscriber exists or is added, relationship code consistent with suffix); BR-033 (notify the clearinghouse, quarantine, create a work item). NFR-003 (in transit and at rest) and NFR-004 (audit and access) are also compound but less hidden.

**Conflicting pairs (2):** BR-011 (reject when more than 5% fail) against BR-035 (10% or more); NFR-005 (retain 10 years) against DR-003 (7 years). The prior-generation spec also says 7 years.

**Near-duplicate pairs (2):** BR-042 and BR-043 (daily reconciliation report); BR-001 and IR-001 (SFTP receipt into a folder per group).

**Concrete boundaries (4):** BR-005 (200 MB), BR-006 (250,000 detail records), BR-010 (record length 300 bytes), BR-014 (effective date not more than 90 days in the future). Others: BR-031 (60 days), BR-039 (30 days), NFR-001 (100,000 records in 60 minutes), NFR-002 (99.5%).

**Gaps the BRD never answers:**
- Who approves the override of a rejected file (BR-034). Answered by kickoff note 1.
- What happens on a holiday (BR-002, BR-027; the glossary defines a business day as Monday to Friday only). Answered by kickoff note 2.
- The acknowledgement file layout, naming and timing (BR-040, BR-041, IR-002). The companion guide (3.7) says response content is agreed separately; the workbook row BR-053 gives a 30-minute timing the BRD lacks.
- The schedule that defines an "expected" file for alerting (BR-045), the retroactive period in BR-030, and the dependent eligibility rules in BR-018.
- Control total checking and test-file handling appear only in the workbook (BR-052, BR-051), not in the BRD.
- Duplicate-file detection is missing in v1 even though the business problem names it (added as BR-046 in v2).

**Cross-document inconsistencies:** the companion guide sends Saturday full files while BR-002 polls on business days only; it splits files only above 500,000 records while BR-006 allows 250,000; kickoff note 3 says the clearinghouse wants acknowledgements for accepted files only, which **contradicts BR-040** (every file, accepted or rejected). Kickoff notes 4 to 7 foreshadow the v2 changes and leave retention open.

**Prior-generation spec, for carried / changed / new tagging:** nightly batch at 02:00, pipe-delimited file with no header or trailer, FTP with PGP, row-level rejects only, manual e-mail reject review, no acknowledgement, no name-and-date-of-birth matching, dependents not terminated automatically. Expected: security, file layout, validation, load, error handling and scheduling are changed; acknowledgements, file-level validation, suspense and monitoring of expected files are new; the mapping to PlanCore 6 tables is largely carried.
