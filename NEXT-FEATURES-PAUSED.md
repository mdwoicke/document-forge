# Nine new features plus document refresh: all live (15 Dec 2026)

All of these are live on port 4850. At the last restart, 1,361 unit tests and 45 browser tests passed.

| # | Feature | Where to find it |
|---|---|---|
| 1 | Impact pins | Design > Flows |
| 2 | Generation slider | Documents > tech spec > Compare generations |
| 3 | Test wall | Test progress |
| 4 | Long poles | Plan |
| 5 | Split view | Backlog > Watch it split |
| 6 | Talk to the diagram | Design > Flows > Change this flow |
| 7 | Storyboard | Governance > Agent cards, or Home |
| 8 | Role home | Home in the left rail |
| 9 | Decision trail | Decisions in the left rail |
| + | Document refresh with deltas by document | Documents > Refresh documents |

## Not yet verified
- Live model paths, each tested only with a stand-in provider:
  - flowedit@1
  - decisions@1
  - re-drafting tech spec sections from refresh
- Decision-trail accuracy beyond its one in-sample transcript.

## Known limits
- VEEF's kickoff notes were scrubbed before staff names were removed (profile 1), so the decision trail refuses them until they are uploaded again.
- No project had saved document versions, so the first refresh only saves a baseline.
- The refresh agent changed one line in `server/src/pipeline/engine.ts` (staleScope skips section nodes), so a stale-only Documents run re-drafts only the marked sections. Remove that line to revert.

## Rule
Build the web app only with the scratchpad `safe-build.sh`, never into the live `web/dist`. Back up `data/forge.db` before every restart.

# Three more features, live 19 Dec 2026
Traceability (left rail, dated review package), Review gates (Plan tab), Objectives (left rail). No model is used. 1,601 unit and 62 browser tests pass; FORGE_WEB_DIST points a server at a test build.
Not verified: Jira build status against a real Jira; Word and Excel exports opened in Office; screen reader.
Known: the Coverage map still counts the sample's reference run, Traceability does not. A malformed % in an API address returns 500 (older behaviour).

# Two more features, live 19 Dec 2026 (evening)
Questions (left rail: open questions with age and follow-up time) and Plan > Who waits on whom (baseline, slip alerts, what waits on what). The first version drew a box-and-arrow map; it was replaced the same night by two lists with bars ("What holds up the most work", "What each epic is waiting for"). Scrum wording corrected (Scrum Events, Daily Scrum, Refinement, forecast, story points). 1,846 unit and 87 browser tests pass.
Not verified: Jira dates against a real Jira; screen reader.
Known: moving the sprint start can raise many alerts at once; documents already generated keep the old Scrum wording until refreshed; the 5-day follow-up time is a placeholder.
