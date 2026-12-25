// Ready-made questions about people, objectives, sharing, Jira, documents, automation and the register.
import { objectivesOf } from '../../datasets/areas/objectives.ts';
import { jiraOf, packsOf, pushesOf } from '../../datasets/areas/delivery.ts';
import { automationOf, boardOf, documentsOf } from '../../datasets/areas/documents.ts';
import { scoresOf } from '../../datasets/areas/gates.ts';
import { PRIVATE, rolesOf } from '../../datasets/areas/people.ts';
import { queueOf, waitedOnOf } from '../../datasets/areas/waiting.ts';
import { GUARDRAIL } from '../../../../../shared/questionqueue.ts';
import { rowsIn, said } from '../../datasets/areas/common.ts';
import { plural } from '../../lib.ts';
import { callout, pic, text, type AreaRecipe } from './common.ts';

export const PEOPLE_RECIPES: AreaRecipe[] = [
  {
    id: 'people.waitingOn', category: 'people', label: 'Who are we waiting on?', question: 'Who are we waiting on?', starter: 22,
    reads: ['waiting.overview', 'waiting.questionQueue'], next: ['people.questionAge', 'plan.onHold', 'plan.dueOrLate'],
    answer(env, got) {
      const w = waitedOnOf(env).filter((x) => x.waiting.length); const n = (k: string) => w.filter((x) => x.item.kind === k).length; const top = w[0]; const r = got['waiting.overview'];
      return [
        text(`Work waits on **${plural(n('party'), 'party', 'parties')}, ${plural(n('delivery'), 'dated delivery', 'dated deliveries')} and ${plural(n('question'), 'unanswered question')}**. The most waited on, with ${plural(top.waiting.length, 'item')}, is ${top.item.kind === 'question' ? `${top.item.id}: ` : ''}${said(top.item.title, 130)}`),
        pic(r, 'summary'), pic(r, 'most'), pic(got['waiting.questionQueue'], 'byRole'), pic(r, 'table'),
      ];
    },
  },
  {
    id: 'people.roles', category: 'people', label: 'Who is involved?', question: 'Who is involved in this project, by role?',
    reads: ['people.roles', 'people.stakeholders'], next: ['people.waitingOn', 'people.questionAge', 'people.packs'],
    answer(env, got) {
      const r = rolesOf(env); const top = r[0]; const busy = r.filter((x) => x.waiting).length;
      return [text(`**${plural(r.length, 'role is', 'roles are')} involved**, and something waits on ${busy} of them. ${top.waiting ? `${top.role} has the most waiting, with ${plural(top.waiting, 'item')}.` : ''}`.trim()), pic(got['people.roles'], 'waiting'), pic(got['people.roles'], 'table'), pic(got['people.stakeholders'], 'summary'), callout('neutral', PRIVATE)];
    },
  },
  {
    id: 'people.questionAge', category: 'people', label: 'Questions by role and age', question: 'Which roles have questions waiting, and how long have they been open?',
    reads: ['waiting.questionQueue'], next: ['people.nextPacks', 'plan.onHold', 'people.waitingOn'],
    answer(env, got) {
      const q = queueOf(env); const t = q.totals; const r = got['waiting.questionQueue']; const oldest = Math.max(-1, ...q.roles.map((x) => x.oldestWorkingDays ?? -1));
      return [
        text(`**${plural(t.open, 'question is', 'questions are')} open** and ${t.assumed} more ${t.assumed === 1 ? 'rests' : 'rest'} on an assumption still to be confirmed.${oldest > 0 ? ` The oldest has been open ${plural(oldest, 'working day')}.` : ''} ${t.notInAPack} ${t.notInAPack === 1 ? 'is' : 'are'} not in a pack yet, so the owner may not have seen ${t.notInAPack === 1 ? 'it' : 'them'}.`),
        pic(r, 'summary'), pic(r, 'byRole'), pic(r, 'list'), callout('neutral', GUARDRAIL),
      ];
    },
  },
  {
    id: 'people.objectives', category: 'people', label: 'Objectives and progress', question: 'What are the objectives, and how are they tracking?',
    reads: ['objectives.tracking'], next: ['people.roles', 'plan.finish', 'activity.jiraNotPushed'],
    answer(env, got) {
      const t = objectivesOf(env).totals; const r = got['objectives.tracking'];
      return [
        text(t.confirmed ? `**${plural(t.confirmed, 'objective is', 'objectives are')} confirmed**, and ${t.tied} of ${t.requirements} requirements in scope serve one. ${t.waiting} more ${t.waiting === 1 ? 'was' : 'were'} found and ${t.waiting === 1 ? 'waits' : 'wait'} for a person to confirm.` : `**${plural(t.waiting, 'objective was', 'objectives were')} found in the source documents, and none is confirmed yet.** Progress is worked out only for confirmed objectives, so there are no figures to show.`),
        pic(r, 'summary'), pic(r, 'tested') ?? pic(r, 'backlog'), pic(r, 'table'),
      ];
    },
  },
  {
    id: 'people.packs', category: 'people', label: 'What was shared, who replied', question: 'What was shared, and who replied?',
    reads: ['share.packs'], next: ['people.nextPacks', 'people.questionAge', 'people.waitingOn'],
    answer(env, got) {
      const p = packsOf(env); const back = p.filter((x) => x.status === 'reply-imported').length; const none = p.filter((x) => x.status === 'prepared').length;
      return [text(`**${plural(p.length, 'pack')} ${p.length === 1 ? 'has' : 'have'} been prepared.** ${back} ${back === 1 ? 'has' : 'have'} a reply imported and ${none} ${none === 1 ? 'has' : 'have'} none yet. The app prepares and exports packs; a person sends them.`), pic(got['share.packs'], 'summary'), pic(got['share.packs'], 'table')];
    },
  },
  {
    id: 'people.nextPacks', category: 'people', label: 'Who to ask next', question: 'Who should we ask next, and about what?',
    reads: ['share.offers'], next: ['people.packs', 'people.questionAge', 'plan.longPoles'],
    answer: (_env, got) => [text('These roles and parties have something to answer now, those with the most blocking items first. One question can appear in more than one kind of pack.'), pic(got['share.offers'], 'table')],
  },
  {
    id: 'activity.jiraPushed', category: 'activity', label: 'What has gone to Jira?', question: 'What has been pushed to Jira?',
    available: (env) => rowsIn(env, 'jira_pushes') + rowsIn(env, 'jira_links') > 0,
    reads: ['jira.status', 'jira.pushes'], next: ['activity.jiraNotPushed', 'plan.sprintPlan', 'people.objectives'],
    answer(env, got) {
      const p = pushesOf(env); const j = jiraOf(env); const total = j.rows?.meta.length ?? 0; const inJira = total - j.notYet.length;
      return [
        text(p.length || inJira ? `**${inJira} of ${plural(total, 'work item')} ${inJira === 1 ? 'is' : 'are'} in Jira**, after ${plural(p.length, 'push', 'pushes')}. ${j.changed.length} changed since ${j.changed.length === 1 ? 'it was' : 'they were'} pushed.` : `**Nothing has been pushed to Jira yet.** ${plural(total, 'work item is', 'work items are')} ready to look at on the Jira screen.`),
        pic(got['jira.status'], 'summary'), pic(got['jira.pushes'], 'table') ?? pic(got['jira.status'], 'byType'),
      ];
    },
  },
  {
    id: 'activity.jiraNotPushed', category: 'activity', label: 'Not in Jira yet', question: 'What is not in Jira yet?',
    reads: ['jira.status'], next: ['activity.jiraPushed', 'plan.sprintPlan', 'plan.notPlaced'],
    answer(env, got) {
      const j = jiraOf(env); const r = got['jira.status'];
      return [text(j.notYet.length ? `**${plural(j.notYet.length, 'work item is', 'work items are')} not in Jira yet**, out of ${j.rows!.meta.length}.` : 'Every work item is in Jira.'), pic(r, 'ring') ?? pic(r, 'byType'), !!j.notYet.length && pic(r, 'list')];
    },
  },
  {
    id: 'activity.stageOutputs', category: 'activity', label: 'What each stage produced', question: 'What has each stage produced so far?',
    reads: ['project.storyboard'], next: ['activity.documents', 'changes.recent', 'plan.sprintPlan'],
    answer: (env, got) => [text(boardOf(env).summary), pic(got['project.storyboard'], 'table')],
  },
  {
    id: 'activity.documents', category: 'activity', label: 'Documents we can export', question: 'Which documents can we export, and are they up to date?',
    reads: ['documents.list'], next: ['changes.documentsToRefresh', 'changes.stale', 'activity.stageOutputs'],
    answer(env, got) {
      const d = documentsOf(env); const old = d.filter((x) => x.doc.stale).length; const saved = d.filter((x) => x.saved.length).length;
      return [text(`**${plural(d.length, 'document')} can be exported.** ${old ? `${old} ${old === 1 ? 'draws' : 'draw'} on items that are out of date.` : 'None draws on anything out of date.'} ${saved} ${saved === 1 ? 'has' : 'have'} a saved version.`), pic(got['documents.list'], 'summary'), pic(got['documents.list'], 'table')];
    },
  },
  {
    id: 'tests.automation', category: 'tests', label: 'Tests that can run by themselves', question: 'How many tests can run automatically, and what is missing for the rest?',
    reads: ['automation.plan'], next: ['plan.sprintPlan', 'activity.documents', 'people.objectives'],
    answer(env, got) {
      const t = [...automationOf(env).plans.values()]; const n = t.filter((x) => x.completeness === 'complete').length; const r = got['automation.plan'];
      return [text(`**${n} of ${plural(t.length, 'test')} ${n === 1 ? 'is' : 'are'} ready to run automatically.** ${t.filter((x) => x.completeness === 'manual').length} ${t.filter((x) => x.completeness === 'manual').length === 1 ? 'is' : 'are'} done by hand, and the rest need something from a person first.`), pic(r, 'ring'), pic(r, 'byLayer'), pic(r, 'list')];
    },
  },
  {
    id: 'requirements.quality', category: 'requirements', label: 'Weakest requirements', question: 'Which requirements score lowest for quality, and why?',
    reads: ['quality.scores'], next: ['plan.onHold', 'people.questionAge', 'people.objectives'],
    answer(env, got) {
      const s = scoresOf(env); const avg = Math.round(s.reduce((a, x) => a + x.score, 0) / s.length); const r = got['quality.scores'];
      return [text(`The ${plural(s.length, 'scored requirement')} average **${avg} out of 100**. The lowest is ${s[0].n.id} at ${s[0].score}.`), pic(r, 'summary'), pic(r, 'spread'), pic(r, 'issues'), pic(r, 'list')];
    },
  },
  {
    id: 'requirements.register', category: 'requirements', label: 'The requirements register', question: 'What is in the requirements register?',
    reads: ['register.rows', 'register.features'], next: ['requirements.registerCheck', 'people.waitingOn', 'changes.recent'],
    answer: (_env, got) => [text(got['register.rows'].text.split('\n')[0]), pic(got['register.rows'], 'summary'), pic(got['register.rows'], 'bySolution'), pic(got['register.rows'], 'byCapability'), pic(got['register.features'], 'ring')],
  },
  {
    id: 'requirements.registerCheck', category: 'requirements', label: 'Register problems', question: 'What needs fixing in the requirements register?',
    reads: ['register.check'], next: ['requirements.register', 'people.waitingOn', 'changes.recent'],
    answer: (_env, got) => [text(got['register.check'].text.split('\n')[0]), pic(got['register.check'], 'summary'), pic(got['register.check'], 'byRule')],
  },
];
