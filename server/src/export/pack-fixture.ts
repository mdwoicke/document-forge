// Hand-made share packs (shared/share.ts) for the exporter tests and for looking at the rendered pages: a questions
// pack for one role (items of very different lengths, two of them blocking), an assumptions pack with Confirm / Correct
// tick boxes and a decisions pack with options A, B and Neither.
import type { DocModel } from '../../../shared/types.ts';
import type { PackModel } from '../../../shared/share.ts';

export const PACK_OPTS = { projectName: 'Eligibility File Intake', projectKey: 'ELIG', date: '2027-01-04' };

function base(type: DocModel['type'], title: string): Omit<DocModel, 'blocks'> {
  return { type, title, projectId: 'prj-elig', version: 1, generatedAt: '2027-01-04T09:00:00.000Z', stale: false, staleRefs: [], stats: { cited: 0, assumptions: 0, edited: 0 } };
}

const HOW_TO_REPLY = [
  'Write your answer in the shaded box beside each item. A few words is fine; say so if you are not sure.',
  'Leave an item blank if it is not yours to answer, and tell us who should answer it instead.',
  'Save the file and send it back as a reply to the email it came with, keeping the reference in the subject.',
];

export function questionsPack(): PackModel {
  return {
    ...base('share-pack', 'Open questions for the Enrollment Operations Manager'),
    pack: {
      ref: 'ELIG-PK-007', kind: 'questions', title: 'Open questions for the Enrollment Operations Manager',
      projectName: 'Eligibility File Intake', preparedFor: 'Enrollment Operations Manager', from: 'Business Analyst, Eligibility File Intake',
      date: '2027-01-04', replyBy: '2027-01-15',
      ask: 'We have eight open questions about how the weekly eligibility file is handled today. Two of them block the build from starting; the rest shape the detailed design.',
      howToReply: HOW_TO_REPLY,
      figures: [{ label: 'Questions', value: '8' }, { label: 'Blocking', value: '2' }, { label: 'Minutes to answer', value: '20' }],
      note: 'Thank you for your time on this. Where an answer depends on someone else in your team, a name is just as useful as the answer itself.',
    },
    blocks: [
      { id: 'pk:h:q', t: 'h', level: 1, text: 'Questions' },
      { id: 'pk:p:q', t: 'p', text: 'Each question says why we are asking. Blocking questions are marked; we cannot start the build until they are answered.' },
      {
        id: 'pk:table:q', t: 'table', sheet: 'Questions', columns: ['Ref', 'Question', 'Why we are asking', 'Your answer'],
        reply: { refColumn: 0, answerColumns: [3] },
        rows: [
          { cells: ['Q-01', 'Should a weekly file be rejected as a whole when more than a set share of its records fail validation, and if so, what share?', 'Today one bad record holds up nothing; the new intake could stop a whole file. The threshold decides how often your team is called.', ''], tag: 'BLOCKING' },
          { cells: ['Q-02', 'Who signs off a corrected file before it is loaded again?', 'Needed for the approval step.', ''] },
          { cells: ['Q-03', 'Which employer groups send files outside the Monday 06:00 window, how late do they usually arrive, and does a late file still count for the week it was meant for or for the following week? Please list any groups that have a written agreement about late delivery, any that send a file only when something has changed, and any that you have agreed may skip a week during the holiday period. If the answer differs between the commercial book and the public-sector book, tell us both, because the scheduler treats them as two separate calendars and the acknowledgement letters quote different service levels for each.', 'The scheduler and the acknowledgement letter both depend on the delivery window; a wrong assumption here means letters that quote the wrong date to members.', ''], tag: 'BLOCKING' },
          { cells: ['Q-04', 'Is gender code U still in use?', 'Three source documents disagree.', ''] },
          { cells: ['Q-05', 'How long must a rejected file be kept, and where?', 'Retention drives the storage design and the audit report.', ''] },
          { cells: ['Q-06', 'When a member appears in two employer files in the same week, which file wins?', 'Duplicate coverage is the most common manual fix today, according to the process walkthrough.', ''] },
          { cells: ['Q-07', 'Do you need a daily summary email, or is the dashboard enough?', 'Optional reporting.', ''] },
          { cells: ['Q-08', 'Which team owns the reference table of plan codes, and how often does it change?', 'The intake checks every record against it; a stale table rejects good records.', ''] },
        ],
      },
    ],
  };
}

export function assumptionsPack(): PackModel {
  return {
    ...base('share-pack', 'Working assumptions to confirm: Enrollment Operations'),
    pack: {
      ref: 'ELIG-PK-008', kind: 'assumptions', title: 'Working assumptions to confirm',
      projectName: 'Eligibility File Intake', preparedFor: 'Enrollment Operations Manager', from: 'Business Analyst',
      date: '2027-01-04', replyBy: '2027-01-12',
      ask: 'The design rests on five working assumptions nobody has confirmed yet. Please tick Confirm or Correct for each, and tell us what is right where it is not.',
      howToReply: [
        'Tick Confirm when the assumption is right as written, or Correct when it is not.',
        'When you tick Correct, write what is right in the box beside it.',
        'Send the file back as a reply to the email, keeping the reference in the subject.',
      ],
      figures: [{ label: 'Assumptions', value: '5' }, { label: 'Blocking', value: '1' }],
    },
    blocks: [
      { id: 'pa:h', t: 'h', level: 1, text: 'Assumptions' },
      {
        id: 'pa:table', t: 'table', sheet: 'Assumptions', columns: ['Ref', 'We are assuming', 'Confirm or correct', 'What is right (if not)'],
        reply: { refColumn: 0, answerColumns: [3], choiceColumn: 2, choices: ['Confirm', 'Correct'] },
        rows: [
          { cells: ['A-01', 'Each employer group sends one full file each week, never a change-only file.', '', ''], tag: 'BLOCKING' },
          { cells: ['A-02', 'Business days follow the employer group calendar, not the federal holiday calendar.', '', ''] },
          { cells: ['A-03', 'A member ID is always nine letters and digits.', '', ''] },
          { cells: ['A-04', 'Acknowledgement letters go out within two business days of a file arriving, including files that are later rejected and resent with corrections by the employer group.', '', ''] },
          { cells: ['A-05', 'Rejected records are corrected by the employer group, not by your team.', '', ''] },
        ],
      },
    ],
  };
}

export function decisionsPack(): PackModel {
  return {
    ...base('share-pack', 'Decisions needed: Product Owner'),
    pack: {
      ref: 'ELIG-PK-009', kind: 'decisions', title: 'Decisions needed',
      projectName: 'Eligibility File Intake', preparedFor: 'Product Owner', from: 'Solution Architect',
      date: '2027-01-04', replyBy: '2027-01-08',
      ask: 'Three requirements contradict each other. Please choose one option for each, or tick Neither and tell us what you want instead.',
      howToReply: ['Tick one option for each decision.', 'Add a reason, or describe another option, in the box beside it.', 'Reply to the email with the file attached.'],
      figures: [{ label: 'Decisions', value: '3' }],
    },
    blocks: [
      { id: 'pd:h', t: 'h', level: 1, text: 'Decisions' },
      {
        id: 'pd:table', t: 'table', sheet: 'Decisions', columns: ['Ref', 'Decision needed', 'Your choice', 'Reason, or another option'],
        reply: { refColumn: 0, answerColumns: [3], choiceColumn: 2, choices: ['A', 'B', 'Neither'] },
        rows: [
          { cells: ['D-01', 'REQ-014 and REQ-022 disagree on when a file is late.\nA: Late after Monday 06:00 (REQ-014).\nB: Late after Monday 23:59 (REQ-022).', '', ''], tag: 'BLOCKING' },
          { cells: ['D-02', 'Two requirements describe the same acknowledgement letter with different content.\nA: Keep REQ-031 (summary only).\nB: Keep REQ-047 (summary and every rejected record).', '', ''] },
          { cells: ['D-03', 'Where should corrected files be uploaded?\nA: The existing SFTP folder.\nB: A new upload page on the employer portal.', '', ''] },
        ],
      },
    ],
  };
}

/** A questions pack long enough to run over several pages (items near a page end, a header row repeated). */
export function longQuestionsPack(): PackModel {
  const p = questionsPack();
  const t = p.blocks[2];
  if (t.t !== 'table') return p;
  const extra = Array.from({ length: 10 }, (_, k) => ({
    cells: [`Q-${String(9 + k).padStart(2, '0')}`, k % 3 === 0
      ? 'When the intake rejects a record, should the employer group see the rejection reason in the portal straight away, or only in the weekly acknowledgement letter that follows the file?'
      : `Follow-up question ${k + 1} about the file layout.`, k % 2 ? 'Shapes the error report.' : '', ''],
  }));
  return { ...p, blocks: [p.blocks[0], p.blocks[1], { ...t, rows: [...t.rows, ...extra] }] };
}
