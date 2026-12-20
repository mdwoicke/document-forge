import type { Graph } from '../graph.ts';
import type { DocBuilder } from '../builder.ts';
import type { GraphNode, CapabilityData, RiskData } from '../../../../shared/types.ts';
import { stories } from '../graph.ts';
import { purpose, PRODUCED_BY, riskTable } from './common.ts';
import { plural, cap } from '../builder.ts';
import { computePlan } from '../../plan/planner.ts';
import { externalMilestones, afterGoLiveWindows, dateCell, goNoGoCriteria, sprintGoal, readerText } from './plan-facts.ts';
import { goLiveSentence, atRiskStories, criticalPathText, chainSection } from './sprint-plan.ts';
import { projectRoles } from './raci.ts';
import { releaseTimelineDiagram, planChain } from './plan-diagrams.ts';
import { ownerText } from './delivery.ts';

export function render(b: DocBuilder, g: Graph): void {
  const plan = computePlan(g);
  purpose(b, `This release plan sets the milestones for ${g.project.name}, from build through system integration testing, user acceptance testing, cutover, hypercare and any longer monitoring or parallel running after go-live. It also lists the dated deliveries the release depends on and the criteria for the go/no-go decision. The dates follow from the sprint plan.`);

  b.h('milestones', 1, 'Milestones');
  if (!plan.release.milestones.length) {
    if (!stories(g).length) b.missing('milestones', 'No stories have been written yet, so no release dates can be derived.', PRODUCED_BY.backlog);
    else b.missing('milestones', 'No story could be placed in a sprint yet, so no release dates can be derived.', 'Estimate the stories and resolve the issues listed in the Sprint Plan.');
  } else {
    const windows = afterGoLiveWindows(g, plan);
    const longest = windows.filter((w) => w.end).sort((a, b) => (b.end! > a.end! ? 1 : -1))[0];
    const hyper = plan.release.milestones.find((m) => m.key === 'hypercare');
    b.p('milestones', `The release needs ${plural(plan.release.sprintCount, 'sprint')} of build. ${goLiveSentence(plan)}${hyper ? ` Hypercare, the period of close support, runs for 10 working days to ${hyper.end}.` : ''}${longest ? ` Work that needs a longer period after go-live runs beyond hypercare, the longest to ${longest.end} (${longest.id}, ${longest.period}).` : ''}`);
    const rows = plan.release.milestones.map((m) => ({ cells: [m.name, m.start, m.end, m.description] as string[], refs: [] as string[], tag: undefined as string | undefined, assumption: undefined as boolean | undefined }));
    for (const w of windows) {
      rows.push({
        cells: [w.kind === 'parallel run' ? `Parallel run: ${w.title}` : `Monitoring after go-live: ${w.title}`, w.start, w.end ?? 'To be confirmed',
          `${w.id} runs from go-live${w.period ? ` for ${w.period.replace(/^(?:for|within|over)\s+/i, '')}` : ''}${w.end ? '' : '; its acceptance criteria give no period, so the end date is to be confirmed by the product owner'}. ${w.kind === 'parallel run' ? 'The old route keeps running alongside the new one until this is accepted.' : 'It is reviewed and accepted at the end of the period, after hypercare has closed.'}`],
        refs: [], tag: w.end ? 'AFTER GO-LIVE' : 'TO BE CONFIRMED', assumption: w.end ? undefined : true,
      });
    }
    b.table('milestones', ['Milestone', 'Start', 'End', 'Description'], rows);
    const pic = releaseTimelineDiagram(g, plan);
    if (pic) {
      const chain = planChain(plan);
      b.p('timeline', [
        'The timeline shows the same milestones in three rows, each read left to right: the build, then testing and the go/no-go decision, then the time after go-live.',
        chain ? `The build row places the ${chain.slack <= 0 ? 'critical path' : 'longest dependency chain'} (${chain.ids.join(', ')}) on the same axis, one box per sprint with a thick red outline, holding the stories of the chain planned in it in chain order; the arrows follow the chain from sprint to sprint.` : '',
        /Committed /.test(pic.code) ? 'A white flag with a red outline is a date the sources commit to, placed in date order, with how the plan compares.' : '',
        'The diamond is the go/no-go decision at the end of user acceptance testing: yes leads to go-live, no to fixing and testing again.',
      ].filter(Boolean).join(' '), { refs: pic.refs });
      b.mermaid('timeline', pic.code, { refs: pic.refs });
    }

    if (plan.targets.length) {
      b.h('committed', 1, 'Dates the sources commit to');
      b.p('committed', 'These dates are written in the source documents, the open questions or the RAID log. The plan is not moved to fit them: where it is later, the gap and the options are stated so the sponsor can decide.');
      if (plan.gap) b.callout('committed-gap', 'risk', plan.gap, plan.targets.flatMap((t) => t.refs).filter((x) => !x.startsWith('RSK-')));
      b.table('committed', ['Committed date', 'What', 'Where it is written', 'Planned date', 'Gap'], plan.targets.map((t) => ({
        cells: [t.date, `${cap(t.kind)}: ${t.sentence}`, t.source, t.planDate ?? 'Not planned yet', t.met ? 'Met' : t.planDate ? `${t.weeksLate} ${t.weeksLate === 1 ? 'week' : 'weeks'} late` : 'To be confirmed'],
        refs: t.refs.filter((x) => !x.startsWith('RSK-')), assumption: t.met ? undefined : true, tag: t.met ? undefined : 'LATE',
      })));
    }

    b.h('sprints', 1, 'Build sprints');
    const atRisk = atRiskStories(g, plan);
    b.table('sprints', ['Sprint', 'Start', 'End', 'Goal', 'Stories', 'Points', 'At risk'], plan.sprints.map((s) => {
      const risky = s.stories.filter((x) => atRisk.has(x.id)).map((x) => x.id);
      return {
        cells: [s.name, s.start, s.end, cap(sprintGoal(g, s, atRisk)), s.stories.map((x) => x.id).join(', '), String(s.points), risky.length ? `${risky.length} of ${s.stories.length}` : 'None'],
      };
    }));
    if (atRisk.size) b.callout('at-risk', 'risk', `${plural(atRisk.size, 'story', 'stories')} are placed before a blocking question is answered, a conflict is resolved or a dated delivery arrives. The Sprint Plan gives the reason for each. If they cannot start on time, the dates above move.`, [...new Set([...atRisk.values()].flatMap((x) => x.refs))]);
  }

  b.h('external', 1, 'External milestones and dependencies');
  const { dated, undated } = externalMilestones(g, plan.sprints[0]?.start);
  if (!dated.length && !undated.length) b.p('external-none', 'The RAID log and the source documents name no dated delivery from another party and no external dependency.');
  else {
    const sitStart = plan.release.milestones.find((m) => m.key === 'sit')?.start;
    const goLive = plan.release.goLive;
    const sprintStart = new Map(plan.sprints.flatMap((s) => s.stories.map((x) => [x.id, s] as const)));
    const effect = (date: string, kind: 'available' | 'deadline', ids: string[]): string => {
      if (kind === 'deadline') {
        if (!goLive) return 'Compare with go-live once the plan has dates.';
        return goLive <= date ? `Go-live on ${goLive} is before this deadline.` : `Go-live on ${goLive} is after this deadline: the release is late for it unless the scope or the date changes.`;
      }
      const early = ids.filter((id) => (sprintStart.get(id)?.start ?? '9999') < date);
      const later = ids.filter((id) => sprintStart.has(id) && sprintStart.get(id)!.start >= date);
      const parts: string[] = [];
      if (!ids.length) parts.push('No story is linked to it yet: the product owner should confirm which work needs it.');
      if (later.length) parts.push(`${plural(later.length, 'story', 'stories')} that need it ${later.length === 1 ? 'is' : 'are'} placed from sprint ${Math.min(...later.map((id) => sprintStart.get(id)!.number))}, after it arrives (${later.slice(0, 6).join(', ')}${later.length > 6 ? ' and others' : ''}).`);
      if (early.length) parts.push(`${plural(early.length, 'story', 'stories')} that need it ${early.length === 1 ? 'is' : 'are'} planned to start earlier (${early.slice(0, 6).join(', ')}${early.length > 6 ? ' and others' : ''}): ${early.length === 1 ? 'it is' : 'they are'} at risk.`);
      if (sitStart) parts.push(sitStart >= date ? `It arrives before integration testing starts on ${sitStart}.` : `Integration testing starts on ${sitStart}, before it arrives.`);
      return parts.join(' ');
    };
    const rows = dated.map((m) => ({
      cells: [dateCell(m), m.what, m.kind === 'available' ? 'Arrives' : 'Deadline', m.owner || 'To be confirmed by the project manager', effect(m.date, m.kind, m.stories)],
      refs: m.refs.filter((x) => x.startsWith('REQ-')).slice(0, 6), assumption: !m.owner || !m.stories.length || undefined, tag: undefined as string | undefined,
    }));
    for (const u of undated) rows.push({
      cells: [`Date to be confirmed by ${u.owner}`, `${u.id} ${u.title}`, 'Dependency', u.owner, u.stories.length ? `${plural(u.stories.length, 'story', 'stories')} depend on it; agree a date before ${plan.sprints[0]?.start ? `sprint 1 starts on ${plan.sprints[0].start}` : 'planning'}.` : 'Agree a date and add it here.'],
      refs: u.reqs.slice(0, 6), assumption: true, tag: 'TO BE CONFIRMED',
    });
    b.table('external', ['Date', 'What', 'Kind', 'Owner', 'Effect on the plan'], rows);
  }

  b.h('go-no-go', 1, 'Go/no-go criteria');
  b.p('go-no-go', `The go/no-go decision is taken at the end of user acceptance testing${plan.release.milestones.find((m) => m.key === 'uat') ? `, on ${plan.release.milestones.find((m) => m.key === 'uat')!.end}` : ''}. Go-live goes ahead only when every criterion below is met. The criteria come from the test exit criteria, must-have test coverage, the blocking questions and the go-live conditions in the RAID log; the position is as of this document's date.`);
  const sponsor = projectRoles(g).find((r) => r.group === 'sponsor');
  b.table('go-no-go', ['Criterion', 'Measure', 'Position today', 'Met'], goNoGoCriteria(g, sponsor ? ownerText(g, sponsor.role) : undefined).map((c) => ({
    cells: [c.criterion, c.measure, c.position, c.met === undefined ? 'Not yet' : c.met ? 'Yes' : 'No'],
    refs: c.refs.length <= 12 ? c.refs : [], assumption: c.met === false || c.met === undefined ? true : undefined,
  })));

  const cs = chainSection(plan);
  if (cs) {
    b.h('critical', 1, cs.title);
    b.p('critical', criticalPathText(plan), { refs: cs.ids });
  }
  if (plan.unplaceable.length) b.callout('unplaceable', 'risk', `${plural(plan.unplaceable.length, 'story', 'stories')} are not in the plan: ${plan.unplaceable.map((u) => u.id).join(', ')}. The dates above exclude them.`, plan.unplaceable.map((u) => u.id));

  b.h('scope', 1, 'Release scope');
  const caps = g.kind<CapabilityData>('capability');
  if (caps.length) b.list('scope', caps.map((c) => ({ text: `${c.data.number} ${c.title}: ${c.data.description}`, nodes: [c as GraphNode] })));
  else b.missing('scope', 'No capabilities have been defined yet.', PRODUCED_BY.capability);

  const risks = g.kind<RiskData>('risk').filter((r) => r.data?.raidType === 'risk' || r.data?.raidType === 'dependency');
  if (risks.length) {
    b.h('risks', 1, 'Risks and dependencies');
    riskTable(b, 'risks', risks.map((r) => ({ ...r, data: { ...r.data, description: readerText(r.data.description), mitigation: readerText(r.data.mitigation) } })), g);
  }

  b.h('assumptions', 1, 'Planning assumptions');
  b.list('assumptions', plan.assumptions.map((a) => ({ text: a, assumption: true })));
}
