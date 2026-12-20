# Jira area: research notes (checked 2026-12-13)

Every fact below was checked against the vendor's own documentation or machine-readable API spec on the date above. Anything that could not be confirmed is listed under "Not confirmed", and the code treats it defensively.

Primary sources:
- Jira Cloud platform REST v3 OpenAPI spec: https://developer.atlassian.com/cloud/jira/platform/swagger-v3.v3.json (downloaded and queried directly; the HTML reference pages are too large to fetch whole)
- CSV import: https://support.atlassian.com/jira-cloud-administration/docs/import-data-from-a-csv-file/
- Work type hierarchy: https://support.atlassian.com/jira-cloud-administration/docs/configure-the-issue-type-hierarchy/
- Rate limiting: https://developer.atlassian.com/cloud/jira/platform/rate-limiting/
- Basic auth: https://developer.atlassian.com/cloud/jira/platform/basic-auth-for-rest-apis/
- ADF: https://developer.atlassian.com/cloud/jira/platform/apis/document/structure/ and the node pages (`nodes/heading/`, `nodes/listItem/`, `nodes/table_cell/`)
- Entity properties: https://developer.atlassian.com/cloud/jira/platform/jira-entity-properties/
- Xray Cloud: https://docs.getxray.app/display/XRAYCLOUD/Authentication+-+REST+v2, https://us.xray.cloud.getxray.app/doc/graphql/createtest.doc.html, https://us.xray.cloud.getxray.app/doc/graphql/addteststep.doc.html
- Zephyr Scale Cloud OpenAPI spec: https://support.smartbear.com/zephyr-scale-cloud/api-docs/api.cloud.stripped.yml (linked from https://support.smartbear.com/zephyr-scale-cloud/api-docs/)

## (a) CSV import (support.atlassian.com, "Import data from a CSV file")

Confirmed:
- Hierarchy in one file needs a **"Work item ID"** column (older UI and SPEC: "Issue ID") holding a unique sequential number per row, and a **"Parent"** column that holds the Work item ID of the parent row.
- "the parent work items must appear before their subtasks or child work items in the file." Rows are therefore written parents first (by hierarchy level, then rank).
- Sub-tasks use the same Parent column; nothing extra is needed.
- Rank is not retained by the importer ("Work item rank will not be retained").
- Multiple values: repeat the column header once per value ("entering each label in a separate column"); the number of repeated headers must equal the largest number of values on any row.
- Multi-line values and commas: wrap in double quotes; a literal quote is doubled. We always quote every field, use CRLF line ends and a UTF-8 BOM (RFC 4180 plus the BOM Excel needs to read UTF-8).
- Dates follow the Java SimpleDateFormat pattern entered in the wizard's "Date format in import file" step. The export writes no date columns, so no format choice is forced on the user.
- Epic Link / Epic Name are deprecated in favour of Parent (already in SPEC section 2).

Not confirmed (coded defensively):
- **Story Points** is not mentioned on the CSV page. Community answers say the field only appears in the mapping list when it is on the project's create screen, and team-managed projects call it "Story point estimate". The export writes a plain number with a `.` decimal separator and the import guide tells the user to map it to whichever of the two fields their project has.
- **Sprint**: the page does not describe importing sprint names. The export writes "Sprint N" and the guide says to leave the column unmapped unless the sprints already exist under those names.
- Whether Jira accepts a standard-level work item as the Parent of another standard-level item. The hierarchy page lists the default levels (Sub-task -1, Story 0, Epic 1; extra levels above Epic only on Premium and Enterprise) but does not say. The export therefore never makes a Story-level row the parent of another Story-level row (see "Hierarchy decisions" below).

## (b) Jira Cloud REST v3 (from the OpenAPI spec)

| Endpoint | Confirmed facts used |
|---|---|
| `POST /rest/api/3/issue` | Body is `IssueUpdateDetails` (`fields`, `update`, `properties: EntityProperty[] {key, value}`, `transition`). 201 returns `CreatedIssue {id, key, self}`. `description` and multi-line (`textarea`) custom fields take ADF; single-line `textfield` custom fields take a plain string. A sub-task needs a sub-task issue type and `parent` holding the parent's ID or key. |
| `POST /rest/api/3/issue/bulk` | "Creates upto **50** issues". Body `{ issueUpdates: IssueUpdateDetails[] }`. 201 returns `CreatedIssues { issues: CreatedIssue[], errors: BulkOperationErrorResult[] }`, each error with `failedElementNumber`, `status`, `elementErrors`. |
| `PUT /rest/api/3/issue/{issueIdOrKey}` | Edit; 204 (or 200 with `returnIssue`). Query `notifyUsers`. "The parent field may be set by key or ID." Parent removal through `update.parent.set.none`. Transitions are ignored. |
| `DELETE /rest/api/3/issue/{issueIdOrKey}` | 204. "An issue cannot be deleted if it has one or more subtasks" unless `deleteSubtasks=true`. Rollback deletes children first and never sets `deleteSubtasks`, so it can never remove a sub-task someone else added. |
| `GET /rest/api/3/issue/{issueIdOrKey}` | Query `fields`, `properties` (comma-separated property keys). |
| `POST /rest/api/3/search/jql` | Body `jql`, `fields[]` (default is `id` only), `maxResults` (default 50), `nextPageToken` (null on the first page), `properties[]` (up to 5 property keys), `reconcileIssues[]` (up to 50 ids for read-after-write consistency). Response `issues`, `nextPageToken` (null on the last page, expires in 7 days), `isLast`. The JQL must be **bounded** (`order by key` alone is rejected). The legacy `GET /rest/api/3/search` is marked "Currently being removed". |
| Issue properties | `PUT/GET/DELETE /rest/api/3/issue/{key}/properties/{propertyKey}`; value is a non-empty JSON blob of at most 32768 characters. |
| `GET /rest/api/3/myself` | Current user; 401 on bad credentials. |
| `GET /rest/api/3/project/{projectIdOrKey}` | 404 when the project does not exist or is not visible. |
| `GET /rest/api/3/issue/createmeta/{projectIdOrKey}/issuetypes` | Paged (`startAt`, `maxResults`, `total`), items under `issueTypes` (also `createMetaIssueType`), each with `id`, `name`, `subtask`, `hierarchyLevel`. |
| `GET /rest/api/3/issue/createmeta/{projectIdOrKey}/issuetypes/{issueTypeId}` | Paged field metadata under `fields` (also `results`), each `{fieldId, key, name, required, schema, operations}`. |
| `GET /rest/api/3/field` | Array of `{id, key, name, custom, schema}`. |
| `POST /rest/api/3/issueLink` | Body `{type: {name}, inwardIssue: {key}, outwardIssue: {key}}`; 201 with no body. `GET /rest/api/3/issueLinkType` lists `{id, name, inward, outward}`. |

Auth (basic-auth page): `Authorization: Basic base64(email:api_token)`; passwords are deprecated.

Rate limiting (rate-limiting page): HTTP 429 with `Retry-After` in seconds (some 503s carry it too), plus `X-RateLimit-*` and `RateLimit-Reason`. Recommended: honour Retry-After as the minimum wait, exponential backoff with jitter, cap the attempts, retry only idempotent requests. The client retries a 429 at most 3 times (a 429 means the request was not processed, so a retried create cannot duplicate). It never retries a create after a timeout or 5xx: the next dry run recovers anything that was created through the label search.

ADF (structure and node pages): root `{version: 1, type: "doc", content: [...]}`; `heading` needs `attrs.level` 1-6 and inline content; `listItem` content is paragraph / lists / codeBlock; `tableCell` and `tableHeader` content is one or more block nodes (paragraph etc.); `text` carries optional `marks` such as `strong`; `hardBreak` is inline. `adf.ts` always puts a paragraph inside list items and table cells.

Entity properties (entity-properties page): JQL on `issue.property[...]` works only when a Connect or Forge app indexes the property. A plain REST client cannot rely on it, so link recovery searches by the label `forge-<projectKey>` (bounded with `project = KEY`) and asks for `properties: ["forge"]` in the search, then matches the property value (`{forgeProjectId, nodeId}`) locally.

Not confirmed:
- Whether bulk create returns `issues` in request order. The code does not rely on it: after each bulk call it reads the new issues back (`key in (...)` with `properties: ["forge"]` and `reconcileIssues` set to the new ids) and matches keys to nodes by the `forge` property. Only if that read-back fails does it fall back to position.
- The Story Points field id varies per site (`customfield_10016` is common but not guaranteed); `testConnection` reports whether the mapped custom field ids exist in `GET /rest/api/3/field`. Custom fields (story points, acceptance criteria, Forge ID) are sent only when the per-type create metadata (`createmeta/{project}/issuetypes/{id}`) lists them, because a field that is not on a type's screen makes Jira refuse the whole issue. The same list is used for edits; the separate edit metadata endpoint is not read.
- The direction of the `POST /issueLink` "Tests" link: the push sends `inwardIssue` = story and `outwardIssue` = test. Atlassian's issue linking model (https://developer.atlassian.com/cloud/jira/platform/issue-linking-model/) reads the link as "outward issue <outward description> inward issue", so for the default wording (outward "tests", inward "is tested by") this reads "the test tests the story", the same direction as the CSV link column below. Checked against the documentation (December 2026), not against a real site.
- `POST /issueLink` returns 201 with no body, so the push records the link as (type, test key, story key). Rollback finds the link id in the test issue's `issuelinks` field and calls `DELETE /rest/api/3/issueLink/{linkId}` before it deletes issues. The fake Jira implements both.

## Issue links in the CSV import (checked December 2026)

Sources:
- Jira Cloud, "Map CSV data to Jira fields": https://support.atlassian.com/jira-software-cloud/docs/mapping-csv-data-to-jira-fields/ . On the mapping step a column is mapped to a link with "Map to a link type"; the dropdown lists link descriptions such as blocks, is blocked by, clones, duplicates, relates to (and any site link type). Mapping a column to the work item ID field "is a required field if you want to import work item links".
- Atlassian knowledge base, "How to import issue links from a CSV file in Jira": https://support.atlassian.com/jira/kb/how-to-import-issue-links-from-a-csv-file-in-jira/ (labelled Data Center). The column name does not set the link type (any header works; the type is chosen on the mapping step). A link column holds the other issue, either the key of an existing issue or an Issue ID defined in the same file. The value is treated as the outward link description; inward links cannot be chosen (open request JRASERVER-61571).

Decision: test rows get one extra column, `Outward issue link (Tests)` (the name follows the mapped `testLinkType`), holding the Issue ID of the story. With the outward wording "tests", the import reads "this test tests that story". The header looks like Jira's own export header so people recognise it, but because the header does not set the type, the in-app guide, the Excel guide and the README all say to map it by hand (Cloud: Map to a link type, then "tests"; Data Center: link type Tests). The `tests-<story id>` label stays as a fallback. The validator flags a link value that is neither an Issue ID in the file nor an issue key.

Not confirmed:
- The Cloud page does not say in words that a link column may name an Issue ID from the same file; only the Data Center article does. Both say an Issue ID column is needed for links.
- "Tests" is not one of Jira's default link types (Blocks, Cloners, Duplicate, Relates are). On a site without it, map the column to "relates to"; the guides say so.
- Importing the same file twice creates the links twice (the importer does not de-duplicate, per the Data Center article).

## Hierarchy decisions (what the export and push do)

- Levels used: Sub-task (-1), Story level (0), Epic (1), optional level above Epic (2, Premium/Enterprise only).
- Parent epic (l0): with `flattenParentEpic` (default true) it is not emitted; its epics carry the label `parent-epic-<id>` and the guide says so. If set to false and an l0 type (for example "Initiative") is mapped, it is emitted as a level above Epic.
- More than one parent: Jira allows one. The export and the push use the parent linked first (edges come back in creation order) unless a person chose another one on the Export tab; the choice is stored in `jira_parent_choices`, beside the export, and never changes the backlog graph. Every such item is listed as a warning with its parents, the one used and why.
- Feature (l2): if an issue type is mapped for l2, it is emitted. If not (default), the feature is not emitted at all (no empty Story-level issue); its stories take the Epic as Parent, carry the label `feature-<id>` and name the feature in the description. No Story-level row is ever the Parent of another Story-level row.
- Tests: "Test" is a standard work type, so it cannot be the child of a Story. In the CSV a test row has a Parent only when the mapped test type is a sub-task type; otherwise it names the story's Issue ID in the issue link column (above) and also carries the label `tests-<story id>` and a "Tests story" line. `validateRows` rejects any Parent that is not exactly one hierarchy level up. During push, tests are never parented: they are linked to the story with an issue link ("Tests" when the site has that link type, else "Relates").
- Data Center: the CSV also carries Epic Name (on epic rows), Epic Link (the epic's Epic Name, on story rows) and "Parent (sub-tasks only)" for the Data Center importer, which links stories to epics by Epic Name and uses Parent Id only for sub-tasks (Atlassian knowledge base articles on importing epics and stories in one CSV; not re-checked on a Data Center site). The REST push targets Jira Cloud only.

## (c) Xray Cloud and Zephyr Scale Cloud

Xray Cloud (docs.getxray.app and the GraphQL reference):
- Confirmed: `POST https://xray.cloud.getxray.app/api/v2/authenticate` with `{client_id, client_secret}` returns the token as a JSON string (quoted).
- Confirmed: `createTest(testType, steps, unstructured, gherkin, preconditionIssueIds, folderPath, jira: JSON!)` and `addTestStep(issueId: String!, versionId: Int, step: CreateStepInput!, position: Int): Step`.
- Not confirmed from Xray's reference (examples and community posts only): the GraphQL URL `https://xray.cloud.getxray.app/api/v2/graphql`, the `Authorization: Bearer <token>` header, and the `CreateStepInput` field names `action`, `data`, `result`. The base URL is configurable (`jira.xrayBaseUrl`) and the adapter sits behind the `XrayApi` interface.
- Flow used: the Test issue is created through Jira REST (issue type from the mapping, normally "Test"), then each step is added with `addTestStep`. Rollback deletes the Test issue through Jira, which removes its steps.

Zephyr Scale Cloud (SmartBear OpenAPI spec):
- Confirmed: base URLs `https://api.zephyrscale.smartbear.com/v2` (plus `eu.`, `au.`, `de.` regional hosts); `Authorization: Bearer <token>`.
- Confirmed: `POST /testcases` with required `projectKey`, `name` (optional `objective`, `precondition`, `labels`, ...) returns `{id, key, self}`. Creation adds one empty step, so steps are written with `POST /testcases/{testCaseKey}/teststeps` and `mode: "OVERWRITE"`, `items: [{inline: {description, testData, expectedResult}}]`, at most 100 steps per request.
- Confirmed: `POST /testcases/{testCaseKey}/links/issues` with `{issueId: <integer Jira issue id>}` links the case to the story.
- Confirmed: the spec has **no endpoint to delete a test case**. Rollback cannot remove Zephyr test cases; it reports them by key so a person can archive them in Zephyr.
- Updates to existing Zephyr test cases are not pushed (the update endpoint replaces the whole case); the dry run marks them skip with a reason.
