// The one-line introduction of every tab: what the view is and what a person does there. <TabPanel> looks the line up
// by `${idBase}.${tabId}` and shows it at the top of the panel, so a screen gets its tab intros without any code of its
// own. A tab that already opens with a sentence of its own saying the same thing has no entry here.
// Keep each line to one or two plain sentences. Say what is on the tab, then what to do with it.

export const TAB_INTRO: Record<string, string> = {
  // Stage 3, Quality gate (idBase "q")
  'q.overview': 'Where the requirements stand as a whole: how the scores spread, which requirements are weakest, and what the source does not say. The other tabs are where you fix what this one shows.',
  'q.scores': 'Every requirement with its scores for ambiguity, testability and completeness, and what is wrong with its wording. Where there is a suggested rewrite, compare it with the current wording and accept it if it is right.',
  'q.pairs': 'Requirements that conflict or say the same thing, side by side with the sentences they came from. Settle a conflict by answering the question it raised, and a duplicate by merging the two in Understand.',
  'q.questions': 'What the source leaves unclear, as questions grouped by the role that can answer. Answer a question, record a working assumption, or prepare a pack to send.',

  // Stage 4, Design (idBase "dz")
  'dz.capabilities': 'The capability map: what the solution must be able to do, in numbered groups. Each capability shows how many requirements it answers.',
  'dz.components': 'The systems and parts that deliver the capabilities, grouped by system. Each shows whether it is new, changed, reused or retired, a first effort estimate and what it depends on.',
  'dz.interfaces': 'Every file or message that passes between systems: who sends it to whom, and its protocol, format, file name, frequency and volume.',
  'dz.data': 'Every field of the file layouts, record by record: position, length, type, whether it is required, its allowed values and whether it holds personal information.',
  'dz.mappings': 'How each field of the source layout becomes a field of the target layout, with the transformation rule and whether the field is new, changed, unchanged or dropped.',
  'dz.flows': 'The process flows, drawn step by step. Choose a flow to read it, zoom into a step, or ask for a change to a future-state flow in words.',
  'dz.risks': 'Risks, assumptions, issues and dependencies raised so far, each with its probability, impact, owner and mitigation. The same items appear in the Plan stage, where they can be edited.',
  'dz.glossary': 'The business and technical terms this project uses, with their definitions and any other names for the same thing.',

  // Stage 6, Test cases (idBase "tc")
  'tc.cases': 'Every test case, listed under the requirement it proves. Use the Open button on a row to read its steps and expected result, and to see what still stops it being automated.',
  'tc.coverage': 'How much of each capability has stories, has tests, was executed and is passing. Select a cell that falls short to see the requirements behind it.',

  // Stage 8, Plan (idBase "plan")
  'plan.sprints': 'The stories placed in sprints, in the order they can be built. Each sprint shows its dates and the points planned into it, against what the team is expected to finish.',
  'plan.release': 'The road from the build sprints to go-live and the weeks after it: integration testing, user acceptance testing, cutover and hypercare, with their dates.',
  'plan.deps': 'Which stories must finish before others can start, and the longest chains of them. Try moving a story to a later sprint to see whether go-live moves; nothing is saved.',
  'plan.update': 'Who the documents name and in which role, and which roles still have no name. An author or admin can fill in the missing names here, and a short update for sponsors is at the end.',
  'plan.raid': 'What could go wrong, what is assumed, what has already gone wrong and what the work waits on, in one list. Check that each item has the right owner and a mitigation that would work.',
  'plan.ceremonies': 'The Scrum events of this project: when each one happens in a sprint, how long it takes and who attends, with the sprint calendar and an agenda for each event.',

  // Stage 9, Jira (idBase "jira")
  'jira.export': 'Take the backlog to Jira as a file you import yourself. Four steps: check the file, preview its rows, download it, then follow the import instructions.',
  'jira.push': 'Send the backlog straight to a Jira Cloud site. Test the connection, check how each field lands, then do a dry run that lists every change before anything is created.',
  'jira.history': 'A record of what this project has sent to Jira, push by push, with who sent it and when. If the latest push went wrong, this is where to undo it.',

  // Stage 11, Test progress (idBase "prog")
  'prog.coverage': 'For each capability, how many requirements have stories, have tests, were executed and are passing. Below that, every requirement with its own test results.',
  'prog.failures': 'The tests that failed in recent runs, and every defect raised on this project. Raise a defect for any failed test case that has none open.',
  'prog.runs': 'Every set of results loaded so far, newest first, with where it came from and its pass, fail and blocked counts.',
  'prog.record': 'Three ways to bring results in: upload report files, key in manual and acceptance results, or let a pipeline deliver them on its own.',

  // Traceability (idBase "tm")
  'tm.matrix': 'One row for each requirement: the sentence it came from, the stories that build it, the tests that prove it, and whether it has been tested and accepted.',
  'tm.river': 'The counted requirements as one picture, from their source sentences to stories, tests and results. A stream that stops early is a gap: choose it to list the requirements in it.',
  'tm.stories': 'One row for each story: the requirements it builds, the tests that cover it and its Jira issue.',

  // Governance (idBase "gov")
  'gov.audit': 'What has been done on this project, newest first, up to the latest 500 actions: who did it, when, at which stage, and whether a model wrote the result. Filter by person, action or stage.',
  'gov.removed': 'The way back for anything taken out of the project by hand. Find the item, see what was removed along with it, and put it back if it is still needed.',
  'gov.evals': "How this project's current items score against a fixed set of cases, case by case, and how the total changed since the previous run. Use it to see whether a new prompt or model made the drafts better or worse.",

  // Share (idBase "share")
  'share.prepare': 'Each card is one kind of pack, with the roles or outside parties it can go to and how many items each would get. Choose Review pack to check and edit one before you save it.',
  'share.packs': 'The packs prepared so far, newest first. Download one or copy its email to send it yourself, then import the reply when it comes back.',

  // Register (the tab list of RegisterScreen; keyed "register.<tab id>"). The other eight tabs open with their own sentence.
  'register.setup': 'Start here. Upload the register workbook and say which column holds which field. Nothing is imported until you press Import or Replace the register.',
};

export const tabIntro = (idBase: string, id: string): string | undefined => TAB_INTRO[`${idBase}.${id}`];
