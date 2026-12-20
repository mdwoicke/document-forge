import type { Graph } from '../graph.ts';
import type { DocBuilder } from '../builder.ts';
import type { GraphNode, ComponentData, BacklogData, CapabilityData, FlowData, RequirementData } from '../../../../shared/types.ts';
import { stories, byNodeId } from '../graph.ts';
import { computePlan } from '../../plan/planner.ts';
import { purpose, PRODUCED_BY } from './common.ts';
import { cap, plural } from '../builder.ts';
import { duplicatesByStory } from '../signals.ts';
import { storyCapability, requirementCapabilities } from './plan-facts.ts';

const NON_CODE = new Set(['configuration', 'business-process', 'training', 'access']);

/** Column headers whose cells are plain numbers (the spreadsheet export writes them as numbers). */
export const WBS_POINTS = 'Story points';
export const WBS_DAYS = 'Effort (days)';

interface WbsRow {
  num: string; title: string; level: string; type: string;
  points?: number; days?: number; pointsText?: string; daysText?: string;
  sequence: string; deps: string; nodes: GraphNode[]; refs?: string[]; assumption?: boolean; tag?: string;
  storyId?: string; children: WbsRow[];
}

const depthOf = (num: string) => (num ?? '').split('.').length;

export function render(b: DocBuilder, g: Graph): void {
  const caps = g.kind<CapabilityData>('capability').slice().sort((a, b2) => a.data.number.localeCompare(b2.data.number, 'en', { numeric: true }));
  const comps = g.kind<ComponentData>('component');
  const sts = stories(g);
  const storyWord = (g.settings.levelNames.l3 || 'Story');
  const sw = storyWord.toLowerCase();
  const swMany = /[^aeiou]y$/.test(sw) ? `${sw.slice(0, -1)}ies` : `${sw}s`;
  purpose(b, `This work breakdown structure divides ${g.project.name} into the work needed to deliver it: each capability is broken into its sub-capabilities, the components to build or change and the ${swMany} that implement them, including configuration, business process, training and access work. Story points and effort days roll up to every level, and the sequence follows the sprint each piece of work lands in.`);
  if (!caps.length && !comps.length && !sts.length) {
    b.missing('wbs', 'No capabilities, components or stories exist yet, so there is no work to break down.', `${PRODUCED_BY.capability.replace('They are', 'Capabilities and components are')} Stories are produced by the Backlog stage.`);
    return;
  }

  const plan = computePlan(g);
  const planned = new Map<string, { rank: number; sprint: number }>();
  for (const sp of plan.sprints) for (const st of sp.stories) planned.set(st.id, { rank: st.rank, sprint: st.sprint });
  const lane = new Set(plan.afterGoLive.map((x) => x.id));
  const unplaced = new Map(plan.unplaceable.map((u) => [u.id, u.reason] as const));
  const lastSprint = plan.sprints.length;

  // the most specific capability behind a component (its own requirements first, then its stories')
  const deepestCap = (reqs: GraphNode<RequirementData>[]) => reqs.flatMap((r) => requirementCapabilities(g, r) as GraphNode[])
    .sort((a, c) => (depthOf((c.data as CapabilityData).number) - depthOf((a.data as CapabilityData).number)) || byNodeId(a, c))[0];
  const compCap = new Map<string, string | undefined>();
  const storyComp = new Map<string, string | undefined>();
  const storyCap = new Map<string, string | undefined>();
  for (const s of sts) {
    storyComp.set(s.id, g.out(s.id, 'implements').filter((c) => c.kind === 'component')[0]?.id);
    storyCap.set(s.id, storyCapability(g, s.id)?.id);
  }
  for (const c of comps) {
    let cp = deepestCap(g.in<RequirementData>(c.id, 'derives').filter((r) => r.kind === 'requirement'));
    if (!cp) {
      const viaStories = sts.filter((s) => storyComp.get(s.id) === c.id).map((s) => storyCap.get(s.id)).filter((x): x is string => !!x).map((id) => g.get(id)!);
      cp = viaStories.sort((a, x) => (depthOf((x.data as CapabilityData).number) - depthOf((a.data as CapabilityData).number)) || byNodeId(a, x))[0];
    }
    compCap.set(c.id, cp?.id);
  }

  const depsOf = (id: string) => g.out(id, 'depends-on').map((n) => n.id);
  const sprintRange = (ids: string[]): string | undefined => {
    const ss = ids.map((id) => planned.get(id)?.sprint).filter((x): x is number => x !== undefined);
    if (!ss.length) return undefined;
    const lo = Math.min(...ss); const hi = Math.max(...ss);
    return lo === hi ? `Sprint ${lo}` : `Sprints ${lo} to ${hi}`;
  };

  const storyRow = (s: GraphNode<BacklogData>): WbsRow => {
    const p = planned.get(s.id);
    const pts = s.data?.estimate?.points;
    const seq = p ? `Sprint ${p.sprint}, rank ${p.rank}` : lane.has(s.id) ? 'After go-live' : unplaced.has(s.id) ? 'Not placed in a sprint yet' : 'Not planned';
    return {
      num: '', title: s.title, level: storyWord, type: cap((s.data?.workType ?? 'other').replace('-', ' ')),
      points: pts && pts > 0 ? pts : undefined, pointsText: '',
      sequence: seq, deps: depsOf(s.id).join(', ') || 'None', nodes: [s as GraphNode], storyId: s.id, children: [],
    };
  };
  const used = new Set<string>();
  const compRow = (c: GraphNode<ComponentData>): WbsRow => {
    const kids = sts.filter((x) => storyComp.get(x.id) === c.id && !used.has(x.id)).map((s) => { used.add(s.id); return storyRow(s); });
    const range = sprintRange(kids.map((k) => k.storyId!));
    const deps = depsOf(c.id);
    const seq = c.data?.sequence !== undefined ? `Step ${c.data.sequence}${range ? `; ${range.toLowerCase()}` : ''}` : range ?? (deps.length ? `After ${deps.join(', ')}` : 'Start of build: depends on nothing');
    return {
      num: '', title: c.title, level: 'Component', type: cap((c.data?.type ?? '').replace('-', ' ')),
      days: c.data?.effortDays && c.data.effortDays > 0 ? c.data.effortDays : undefined, daysText: '',
      sequence: kids.length ? seq : `No story covers this component, so it is in no sprint: add a story${NON_CODE.has(c.data?.type) ? ' or plan it as a task' : ''}, or confirm it is not needed.`,
      deps: deps.join(', ') || 'None', nodes: [c as GraphNode], children: kids,
      ...(kids.length ? {} : { assumption: true, tag: 'NO STORY' }),
    };
  };
  const childCaps = (id: string | undefined) => caps.filter((c) => (id ? g.in(c.id, 'parent').some((p) => p.id === id) : !g.in(c.id, 'parent').some((p) => p.kind === 'capability')));
  const capRow = (c: GraphNode<CapabilityData>): WbsRow => {
    const children: WbsRow[] = childCaps(c.id).map(capRow);
    for (const x of comps.filter((x) => compCap.get(x.id) === c.id)) children.push(compRow(x));
    for (const s of sts.filter((x) => !used.has(x.id) && !storyComp.get(x.id) && storyCap.get(x.id) === c.id)) { used.add(s.id); children.push(storyRow(s)); }
    return { num: '', title: c.title, level: g.in(c.id, 'parent').some((p) => p.kind === 'capability') ? 'Sub-capability' : 'Capability', type: `Capability ${c.data.number}`, sequence: '', deps: '', nodes: [c as GraphNode], children };
  };

  const top: WbsRow[] = childCaps(undefined).map(capRow);
  // stories whose component sits under no capability, components with no capability, and stories with neither
  const orphanComps = comps.filter((c) => !compCap.get(c.id));
  const loose: WbsRow[] = orphanComps.map(compRow);
  for (const s of sts.filter((x) => !used.has(x.id))) { used.add(s.id); loose.push(storyRow(s)); }
  if (loose.length) top.push({ num: '', title: 'Cross-cutting work', level: 'Group', type: 'Not tied to one capability', sequence: '', deps: '', nodes: [], children: loose });

  // non-code work the design implies but does not hold as components: stated as assumptions
  const flows = g.kind<FlowData>('flow');
  const peopleLanes = new Map<string, GraphNode[]>();
  for (const f of flows) for (const s of f.data?.steps ?? []) {
    if (s.laneType === 'people' && s.change !== 'unchanged') {
      const arr = peopleLanes.get(s.lane) ?? peopleLanes.set(s.lane, []).get(s.lane)!;
      if (!arr.includes(f)) arr.push(f);
    }
  }
  const hasType = (t: string) => comps.some((c) => c.data?.type === t);
  const uatStart = plan.release.milestones.find((m) => m.key === 'uat')?.start;
  const goLive = plan.release.goLive;
  const extra: WbsRow[] = [];
  const work = (title: string, type: string, seq: string, nodes: GraphNode[], refs?: string[]): WbsRow => ({ num: '', title, level: 'Work item', type, daysText: '', sequence: seq, deps: 'None', nodes, refs, assumption: true, children: [] });
  if (!hasType('training')) for (const [ln, fs] of peopleLanes) extra.push(work(`Train ${ln} on the new and changed steps`, 'Training', uatStart ? `Before UAT starts on ${uatStart}` : 'Before UAT', fs));
  if (!hasType('business-process')) for (const [ln, fs] of peopleLanes) extra.push(work(`Update the ${ln} procedures for the future-state flow`, 'Business process', uatStart ? `Before UAT starts on ${uatStart}` : 'Before UAT', fs));
  if (!hasType('access') && comps.length) {
    const systems = [...new Set(comps.map((c) => c.data?.system).filter(Boolean))];
    extra.push(work(`Grant production access to ${systems.join(', ')}`, 'Access', goLive ? `Before go-live on ${goLive}` : 'Before cutover', [], comps.map((c) => c.id)));
  }
  if (extra.length) top.push({ num: '', title: 'Non-code delivery work', level: 'Group', type: 'Implied by the design', sequence: '', deps: '', nodes: [], children: extra });

  // number from the real parent chain and roll up points and days
  const flat: WbsRow[] = [];
  const wbsOf = new Map<string, string>();
  const walk = (rows: WbsRow[], prefix: string) => rows.forEach((r, i) => {
    r.num = `${prefix}${i + 1}`;
    flat.push(r);
    if (r.storyId) wbsOf.set(r.storyId, r.num);
    walk(r.children, `${r.num}.`);
  });
  walk(top, '');
  const roll = (r: WbsRow): { points: number; days: number; stories: string[] } => {
    let points = r.points ?? 0; let days = r.days ?? 0; const ids = r.storyId ? [r.storyId] : [];
    for (const c of r.children) { const x = roll(c); points += x.points; days += x.days; ids.push(...x.stories); }
    if (r.children.length || r.level === 'Component') {
      r.points = points;
      // an unestimated component stays blank in the days column rather than showing 0
      if (!(r.level === 'Component' && r.days === undefined && !days)) r.days = days;
      if (!r.sequence) r.sequence = sprintRange(ids) ?? (ids.some((id) => lane.has(id)) ? 'After go-live' : 'Not placed in a sprint yet');
    }
    return { points, days, stories: ids };
  };
  let totalPoints = 0; let totalDays = 0;
  for (const r of top) { const x = roll(r); totalPoints += x.points; totalDays += x.days; }

  // possible duplicates are flagged, not silently listed twice
  const dups = duplicatesByStory(g);
  let dupPoints = 0;
  for (const r of flat.filter((x) => x.storyId && dups.has(x.storyId))) {
    const others = dups.get(r.storyId!)!.filter((d) => wbsOf.has(d));
    if (!others.length) continue;
    const earlier = others.filter((d) => wbsOf.get(d)!.localeCompare(r.num, 'en', { numeric: true }) < 0);
    r.title = `${r.title} (possible duplicate of ${others.map((d) => `${wbsOf.get(d)} ${d}`).join(', ')})`;
    r.tag = 'POSSIBLE DUPLICATE'; r.assumption = true;
    r.refs = [...(r.refs ?? []), ...others];
    if (earlier.length) dupPoints += r.points ?? 0;
  }

  const num = (n: number | undefined, text?: string) => (n !== undefined ? String(n) : text ?? '');
  // the item's own id is a column, so Sources only cites other items (a duplicate's twin, the components an access item covers)
  const ownId = (r: WbsRow) => (r.nodes.length === 1 && (r.storyId || ['Capability', 'Sub-capability', 'Component'].includes(r.level)) ? r.nodes[0].id : '');
  const rows = flat.map((r) => {
    const id = ownId(r);
    const refs = [...(r.refs ?? []), ...(id ? [] : r.nodes.map((n) => n.id))];
    return {
      cells: [r.num, id, r.title, r.level, r.type, num(r.points, r.pointsText), num(r.days, r.daysText), r.sequence, r.deps],
      refs: refs.length ? refs : undefined, assumption: r.assumption || r.nodes.some((n) => n.assumption) || undefined, tag: r.tag,
    };
  });
  rows.push({ cells: ['', '', 'Total', 'All work', '', String(totalPoints), String(totalDays), lastSprint ? (lastSprint === 1 ? 'Sprint 1' : `Sprints 1 to ${lastSprint}`) : '', ''], refs: undefined, assumption: undefined, tag: 'TOTAL' });

  b.h('breakdown', 1, 'Work breakdown');
  const unestStories = sts.filter((s) => !(s.data?.estimate?.points && s.data.estimate.points > 0)).length;
  const unestCompIds = comps.filter((c) => !c.data?.effortDays).map((c) => c.id);
  const unestComps = unestCompIds.length;
  b.p('breakdown-intro', `The breakdown holds ${plural(caps.length, 'capability', 'capabilities')}, ${plural(comps.length, 'component')} and ${plural(sts.length, sw, swMany)}, numbered from the capability hierarchy (1, 1.1, 1.1.1). Each ${storyWord.toLowerCase()} sits under the component it implements, or directly under its capability when it implements no component. ${WBS_POINTS} are counted on ${storyWord.toLowerCase()} rows and ${WBS_DAYS.toLowerCase().replace(/[()]/g, '')} on component rows; every higher row shows the sum of the rows beneath it. The total is ${plural(totalPoints, 'story point')} and ${plural(totalDays, 'day')} of component effort.${unestStories ? ` ${plural(unestStories, `${sw} is`, `${swMany} are`)} not estimated (blank) and add nothing to the totals.` : ''}${unestComps ? ` ${plural(unestComps, 'component has', 'components have')} no effort estimate (blank), so the days total is low: ${unestCompIds.join(', ')}, to be estimated by the solution architect.` : ''}${dupPoints ? ` ${plural(dupPoints, 'point')} of the total ${dupPoints === 1 ? 'is' : 'are'} in possible duplicates, marked in amber: confirm at refinement whether both are needed.` : ''}`);
  b.table('wbs', ['WBS', 'ID', 'Work item', 'Level', 'Type', WBS_POINTS, WBS_DAYS, 'Sequence', 'Depends on'], rows);
  const wt = b.blocks[b.blocks.length - 1];
  if (wt.t === 'table') wt.wide = true;

  b.h('non-code', 1, 'Non-code work');
  const nonCode = comps.filter((c) => NON_CODE.has(c.data?.type));
  if (nonCode.length) {
    b.list('non-code', nonCode.map((c) => ({ text: `${c.id} ${c.title}: ${cap(c.data.type.replace('-', ' '))} in ${c.data.system}. ${c.data.description}`, nodes: [c as GraphNode] })));
  } else {
    b.p('non-code-none', 'The design holds no configuration, business process, training or access components.');
  }
  if (extra.length) b.callout('non-code-assumed', 'assumption', `Items ${extra[0].num} to ${extra[extra.length - 1].num} are not in the design. They are implied by people lanes with new or changed steps and by the systems being changed, and should be confirmed with the delivery lead.`, extra.flatMap((r) => r.refs ?? r.nodes.map((x) => x.id)));

  b.h('sequence', 1, 'Sequence and dependencies');
  b.p('sequence-intro', `The order of the work comes from the sprint plan: each ${storyWord.toLowerCase()} is placed in the earliest sprint its dependencies and any dated delivery from another party allow, ready work before work still waiting on an answer, then must-have work first. The rank is the order the work is taken in. A component's sequence is the span of sprints its ${swMany} land in.`);
  const seqComps = comps.filter((c) => c.data?.sequence !== undefined).sort((a, c) => (a.data.sequence ?? 0) - (c.data.sequence ?? 0));
  if (seqComps.length) b.list('component-sequence', seqComps.map((c) => ({ text: `Step ${c.data.sequence}: ${c.id} ${c.title}${depsOf(c.id).length ? `, after ${depsOf(c.id).join(', ')}` : ''}.`, nodes: [] })));
  const placed = plan.sprints.flatMap((s) => s.stories);
  if (placed.length) b.list('story-sequence', placed.map((s) => ({ text: `Rank ${s.rank}: ${s.id} ${s.title} in sprint ${s.sprint}${s.dependsOn.length ? `, after ${s.dependsOn.join(', ')}` : ''}.`, assumption: s.assumption })));
  if (!seqComps.length && !placed.length) b.missing('sequence', 'No components are sequenced and no stories are planned yet.', PRODUCED_BY.plan);
  if (plan.afterGoLive.length) b.p('after-go-live', `${plural(plan.afterGoLive.length, `${sw} runs`, `${swMany} run`)} after go-live rather than in a sprint: ${plan.afterGoLive.map((x) => x.id).join(', ')}.`, { refs: plan.afterGoLive.map((x) => x.id) });
  for (const u of plan.unplaceable) b.callout(`unplaced:${u.id}`, 'risk', `${u.id} ${u.title} is not placed in a sprint. ${u.reason}`, [u.id]);
}
