# Document Forge: five-minute demo

The demo uses the bundled synthetic sample, **Harborview Eligibility File Intake** (key `HEFI`), with the **Recorded replay (offline)** provider. No model, no internet and no real Jira are needed. Everything in the sample is invented.

The sample replays from its 57 recorded model calls, matched by exact request, so every computer gets the same requirements, backlog, tests and documents, and nothing is drafted by the built-in rules. The top bar's model badge reads **Replay · recorded outputs** throughout.

Every number below was read from the owner's running app (`GET /api/projects/HEFI/...`) on 14 December 2026, on a sample prepared with `scripts\drive.ts` as in step 3. Two kinds of figure can differ on your prepared project, so read them on screen before the demo:

- **Dates.** A new project starts its sprints on the first Monday after the day it is loaded. The sample on the owner's app starts on Monday 14 December 2026, which gives go-live on 21 September 2027. Load it on another day and every date moves with it.
- **Answers.** The drive script accepts blocking questions as assumptions without stating a value, which is why 16 show in amber. Answer one by hand and the counts change.

## Pre-demo checklist (15 minutes before)

1. **Fresh data folder, separate port.** Run the demo on its own data folder and port, so it never touches a live instance on 4850:

   ```powershell
   $env:FORGE_DEMO_PASSWORD = 'choose-a-demo-password'
   ```

   ```powershell
   node --experimental-strip-types --experimental-sqlite --disable-warning=ExperimentalWarning server/src/index.ts --data C:\ForgeDemo\data --port 4870
   ```

2. **Fake Jira**, in a second PowerShell window in the project folder:

   ```powershell
   node --experimental-strip-types --experimental-sqlite --disable-warning=ExperimentalWarning server/src/jira/fake-server.ts --project HEFI
   ```

3. **Prepare the project** in a third window. This loads the sample, runs and approves every stage with replay, fails if anything had to be drafted by the built-in rules, and loads all 12 recorded test runs. It does **not** load BRD version 2; that happens live in the last beat.

   ```powershell
   node scripts/drive.ts --base http://localhost:4870 --user admin --password choose-a-demo-password --project HEFI --provider mock --load-sample --results --expect-replay
   ```

4. **Jira settings.** Sign in as `admin`. In **Settings > Jira**, set the site to `http://127.0.0.1:4899` (plain http is accepted only for a site on this computer), any email, and the API token `fake-token`. Save. On the project's **Jira** stage, choose **Test the connection** and check it passes, then choose **Run a dry run** once to see it work.

5. **Read the figures on your prepared project** and note any that differ from this script: the Plan tiles (stage 8), the verdict sentence (stage 11) and the badge in the top bar.

6. **Pick your examples** and write them on a sticky note:
   - A test case that verifies a must-have requirement, for the trace. Open **Test cases** and pick one with a clear title.
   - The requirement "The plan shall process eligibility updates within one business day of receipt." (BR-027 in the BRD). Note its REQ id on the **Understand** screen.
   - An open question addressed to a named role on the **Quality gate** screen, and, if there is one, a question flagged "This role is not named in the documents".

7. **Browser.** Open `http://localhost:4870` in a full-screen window, signed in as `admin`, on the **HEFI** project. Close other tabs. Set the zoom so the stage list and source panel both show.

8. **Keep a file handy** for beat 1: `samples\eligibility-intake\files\BRD-Eligibility-File-Intake-v1.docx`, and a spare empty project called "Demo intake" (Projects > **New project**).

9. **Backup plan.** Take screenshots of each beat's main screen on the prepared project. If the server stops, present from those.

## The script (5:00)

### Beat 1. Drop a BRD, see what was understood (0:00 to 0:30)

- **Click:** Projects > "Demo intake" > **Intake** > **Choose files**, pick the v1 BRD. When the "What I read" summary appears, point at the sentence count and the masked personal details. Then switch to **HEFI** > **Understand**.
- **Say:** "I drop in the BRD. It reads every sentence and masks personal details before anything else sees them. On the full sample it read 8 documents, 723 sentences, and pulled out 122 atomic requirements, each with its type, priority and the sentence it came from."
- **If slow:** skip the upload. Go straight to HEFI > **Intake** and show the prepared "What I read" summary, then **Understand**.

### Beat 2. The trace thread, full screen, and Back (0:30 to 1:05)

- **Click:** **Test cases**, click your chosen test, or select it and press `T`. The trace strip opens under the work and the cited BRD sentence lights up in the source panel. Press `Shift+X`: the trace goes full screen with every card in full. Click the requirement card to open it, then the **Back to Test cases** button in the top bar (or `Alt+Left`).
- **Say:** "Pick any test. This thread runs from the test, to the story, to the requirement, to the exact BRD sentence that justifies it. Full screen shows the whole chain. And Back takes me to the page I came from, not just the previous stage."
- **If slow:** trace from the requirement on **Understand** instead; it has fewer links to load.

### Beat 3. The quality gate asks instead of guessing (1:05 to 1:35)

- **Click:** **Quality gate**. Show the score summary, then the questions grouped by role. Point at one amber question and its role. If a question says "This role is not named in the documents", point at **Send to this role**. Show **Accept as assumption** and **Save answer** without clicking. Point at the top bar badge: **25 answers needed**.
- **Say:** "Where the BRD is vague or contradicts itself, it does not guess. It writes 34 questions, each addressed to the role that can answer it, and flags any role the documents never name. 16 blocking questions were accepted without saying what is assumed, so they stay amber and count against readiness. A requirement with a wrong trace or an open conflict has its score held at 60, however well it reads."
- **If slow:** stay on the score summary and read one weak requirement and its suggested rewrite.

### Beat 4. Next-generation technical specification (1:35 to 2:00)

- **Click:** at the bottom of Quality gate, **Next: 4. Design** (or `Alt+N`), then go to **Documents** > **Open the specification**. Scroll the contents. Point at the **Carried**, **Changed** and **New** tags on the section headings, and at one amber conflict or open question box.
- **Say:** "The prior-generation spec is the template. The new one keeps its outline and says, section by section, what carried over, what changed and what is new, each paragraph cited back to the BRD. Anything unsettled is in amber, never written as fact. It is one of 31 documents drawn from the same graph, so they cannot disagree."
- **If slow:** show the Documents library and say "thirty-one documents, all from the same graph".

### Beat 5. Backlog, then the Jira dry run (2:00 to 2:30)

- **Click:** **Backlog** > **Split view**, choose the "one business day" requirement and show its stories. Then **Jira** > **Run a dry run**. Point at the create count.
- **Say:** "'Process within one business day' is not one story. It is the real work behind it. The sample backlog is 176 stories and 483 sub-tasks, 547 points. Before anything touches Jira, a dry run shows exactly what would be created. Nothing is written until someone confirms, and only a reviewer or an admin can confirm a rollback."
- **If slow:** skip the dry run and show **Download CSV** and the import steps on the same screen. If the fake Jira is down, say "the push is tested against a local fake; a real site is a configuration step".

### Beat 6. Plan: the critical path and a what-if (2:30 to 3:10)

- **Click:** **Plan**. Read the tiles: 172 of 176 stories in sprints, 4 after go-live; 18 sprints; go-live 21 September 2027; 16 points on the critical path, no slack; go-live set by STO-130. Open the **Dependencies** tab and read the line at the top: "Go-live on 21 Sept 2027 is set by STO-130 (Alert operations before an acknowledgement misses the 30-minute target) in sprint 18, which waits on STO-128." Choose **Play the path** and let it step two or three stories, then **Pause**. Focus one story on the lane, choose **Slip one sprint**, and read the "What if" line: whether go-live moves and which sprints would go over capacity.
- **Say:** "The plan puts ready work first, respects dates other parties committed to, skips US holidays, and puts retiring the old FTP route after go-live. This is the critical path: five stories, STO-124 to STO-130, 16 points from sprint 14 to sprint 18, every one with zero slack. It ends with the alert that operations get before an acknowledgement misses its 30-minute target, and that story sets go-live. Slip one story and it shows at once what moves and where we would be over capacity. Nothing is saved."
- **If slow:** read the tiles and the "Go-live is set by" line, and skip the what-if.

### Beat 7. Stakeholders (3:10 to 3:30)

- **Click:** the **Stakeholders** tab on Plan. Point at the **Role or title** column and at one link under **Where found**, which opens the source sentence.
- **Say:** "Everyone named in the documents, 15 people and roles across the 8 documents, found in sign-off tables, attendee lists and owners. The names are captured at intake and stored encrypted on this machine. For new uploads they are removed from the text before any model sees it."
- **If slow:** say the line over the table and move on.

### Beat 8. Coverage and the automation project (3:30 to 4:05)

- **Click:** **Test cases** > **Coverage** tab. Click the amber cell under **Passing** for **File-Level Validation** and choose **Open its tests**. Then **Automation**: drag the file list wider, open one complete file test, and point at **Download project (.zip)** and the **Run it** section.
- **Say:** "Every capability, every requirement: does it have a story, a test, a result, a pass? Here one requirement still has a test that has not run, and another passes only on an unconfirmed value: one click opens its tests. From the same graph it writes a runnable test project. A test is only marked complete when its rule, its data and its asserted outcome match its title: 16 in the sample, and where the reject reason is still to be confirmed the test says so. 11 more are scripted but wait for a confirmed expected value. The rest are generated as skipped tests that say what they need. Nothing is faked."
- **If slow:** show the **Run it** commands and move on.

### Beat 9. Can we ship? (4:05 to 4:35)

- **Click:** **Test progress**. Point at the notice at the top, then read the verdict sentence aloud. Point at the **Must-have coverage** criterion and at one requirement tagged **Passing, but unconfirmed**.
- **Say:** read the verdict exactly:

  > Reference run: not yet ready, because 2 must-have requirements have a failing test (REQ-008, REQ-056), plus 43 passing only on unconfirmed questions or conflicts and 4 failed tests have no defect logged.

  The notice above it reads: "These results are the shipped reference run of the sample, not a run against your system. They show how the dashboard works and are not evidence for sign-off."

  Then: "These are the sample's shipped reference results, and the app says so: they can never make the verdict 'ready', and the first real run replaces them. In the reference run 240 of 245 planned tests ran and 236 passed, 98 percent. It still says not yet, because a pass that rests on an open question does not prove anything, and a failed test with no defect counts as an open defect."
- **If slow:** read the verdict sentence and move on.

### Beat 10. The ripple when BRD version 2 arrives (4:35 to 5:00)

- **Click:** **Change** > **Use the sample's version 2**. Show the counts of added, changed and removed requirements, then the stale list with its paths. Point at **Approve the ripple**; do not click unless there is time.
- **Say:** "The business sends version 2. It compares sentence by sentence, shows which requirements changed, and every story, test, document and Jira issue that goes stale, with the path that made it stale. Nothing changes until someone approves. Then it regenerates only what is stale, stage by stage, never overwrites a human edit without a side-by-side review, and ends with a 'check by hand' list of items that may no longer read true."
- **If slow:** say "comparison takes a few seconds" and talk over it. To show the finished state, open the **VEEF** project's **Change** screen on a server that has it: its version 2 ripple is **Applied**, with 156 stale items regenerated and 35 items to check by hand.

Close: "Every item, from BRD sentence to test result, in one graph. A person approves every step."

## Two-minute short version

Use the same preparation. Four beats, 30 seconds each.

1. **Understand (0:00 to 0:30).** HEFI > **Understand**. "It read the BRD, masked personal details, and pulled out 122 atomic requirements, each tied to its sentence."
2. **Trace and quality gate (0:30 to 1:00).** **Test cases**, select a test, `Shift+X` for the full-screen thread to the BRD sentence. Then **Quality gate**: one amber question to a named role. "It traces everything, and where the BRD is unclear it asks the right person instead of guessing."
3. **Plan and readiness (1:00 to 1:30).** **Plan** > **Dependencies**: the critical path, 16 points with no slack, and the story that sets go-live. Then **Test progress** and read the verdict. "A plan that knows its chain, and a straight answer to 'can we ship?' with evidence."
4. **Ripple (1:30 to 2:00).** **Change** > **Use the sample's version 2**. "When the BRD changes, it shows exactly what goes stale, and waits for a person to approve."

## After the demo

- Stop the server and the fake Jira with **Ctrl+C** in their windows.
- The demo data folder (`C:\ForgeDemo\data` above) can be deleted. The fake Jira keeps nothing after it stops.
