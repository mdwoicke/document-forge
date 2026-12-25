// Plain words for the action codes in the package's audit-log.csv. The Governance screen keeps its own list
// (ACTION_WORDS in GovernanceScreen.tsx); the server cannot import it, so keep the wording the same. An action that is
// in neither list is spelled out from its code.
const WORDS: Record<string, string> = {
  'project.create': 'Created the project', 'project.update': 'Changed the project settings', 'project.exit-criteria': 'Changed an exit criterion',
  'sample.load': 'Loaded the sample project', 'sample.reset': 'Reset the sample project',
  'intake.upload': 'Uploaded a document', 'intake.version': 'Uploaded a new version of a document', 'intake.doc-update': 'Changed a document type', 'intake.doc-delete': 'Deleted an uploaded document',
  'stage.run': 'Ran a stage', 'stage.run.start': 'Started a stage run', 'stage.run.failed': 'A stage run failed', 'stage.approve': 'Approved a stage', 'stage.reopen': 'Sent a stage back',
  'node.edit': 'Edited an item', 'node.create': 'Added an item', 'node.retire': 'Removed an item', 'node.remove': 'Removed items', 'node.restore': 'Restored items', 'edge.add': 'Linked two items', 'edge.remove': 'Removed a link',
  'question.answer': 'Answered a question', 'question.accept': 'Accepted a question as an assumption',
  'decisions.read': 'Read meetings for decisions', 'decisions.accept': 'Accepted a decision from a meeting', 'decisions.dismiss': 'Dismissed a decision from a meeting',
  'proposal.accept': 'Accepted a regenerated item', 'proposal.dismiss': 'Dismissed a regenerated item',
  'document.edit': 'Edited a document block', 'document.revert': 'Reverted a document block', 'document.snapshot': 'Saved a document version', 'document.snapshot-delete': 'Deleted a saved document version',
  'document.export': 'Exported a document', 'document.export-package': 'Downloaded the document package', 'storyboard.export': 'Downloaded the storyboard slides',
  'document.conflict.keep-edit': 'Kept a human edit over new text', 'document.conflict.accept-generated': 'Took regenerated text over an edit',
  'plan.replan': 'Replanned the sprints',
  'jira.export': 'Downloaded the Jira import file', 'jira.mapping': 'Changed the Jira mapping', 'jira.site': 'Changed the Jira site', 'jira.dry-run': 'Ran a Jira dry run',
  'jira.push': 'Pushed to Jira', 'jira.push-refused': 'A Jira push was refused', 'jira.rollback': 'Rolled back a Jira push',
  'automation.download': 'Downloaded the automation pack',
  'results.ingest': 'Loaded test results', 'results.manual': 'Recorded manual test results', 'results.run-delete': 'Deleted a test run',
  'results.token-rotate': 'Issued a new results upload token', 'results.token-issue': 'Issued the first results upload token',
  'defect.raise': 'Raised a defect', 'defect.update': 'Updated a defect', 'stakeholders.view': 'Viewed the stakeholder register',
  'stakeholders.edit': 'Changed the stakeholder register', 'stakeholders.export': 'Downloaded the stakeholder register',
  'ripple.propose': 'Proposed a change ripple', 'ripple.approve': 'Approved a change ripple', 'ripple.dismiss': 'Dismissed a change ripple',
  'trace.package': 'Built a traceability review package',
  'gates.lead-time': 'Set a review lead time', 'gates.type': 'Switched a review type on or off', 'gates.flag-confirm': 'Confirmed a review is needed', 'gates.flag-dismiss': 'Dismissed a suggested review',
  'gates.flag-add': 'Added a review by hand', 'gates.flag-reopen': 'Reopened a review decision', 'gates.bulk-confirm': 'Confirmed all suggested reviews of one type',
  'objectives.add': 'Added an objective by hand', 'objectives.confirm': 'Confirmed an objective', 'objectives.dismiss': 'Marked a suggestion as not an objective', 'objectives.reopen': 'Reopened an objective decision',
  'objectives.link-confirm': 'Confirmed a requirement serves an objective', 'objectives.link-dismiss': 'Dismissed a suggested link to an objective', 'objectives.link-add': 'Tied a requirement to an objective by hand',
  'objectives.link-remove': 'Removed a requirement from an objective', 'objectives.bulk-confirm': 'Confirmed all suggested requirements of an objective', 'objectives.jira-read': 'Read build status from Jira', 'objectives.export': 'Exported the objectives report',
};
export const actionWords = (a: string): string => WORDS[a] ?? (a.charAt(0).toUpperCase() + a.slice(1)).replace(/[._-]+/g, ' ');
