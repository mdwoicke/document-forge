// Low-level design: per component, a design table built from the project data: purpose, change, inputs and outputs
// (interfaces and data elements), processing rules from the requirements it realises, data, error handling,
// configuration and schedules, dependencies (or, for a retired component, what replaces it), tests and owner.
import type { GraphNode, ComponentData, InterfaceData, RequirementData } from '../../../../shared/types.ts';
import type { Graph } from '../graph.ts';
import type { DocBuilder } from '../builder.ts';
import { cap, listText, plural, sentence } from '../builder.ts';
import { PRODUCED_BY, purpose, label } from './common.ts';
import { componentModel, componentsBySystemOrdered, roleFor, someIds, sprintText, systemOf, UNASSIGNED_SYSTEM, type ComponentInfo } from './component-inventory.ts';
import { partyIndex, isPlaceholder } from './parties.ts';
import { componentDiagrams, componentSection } from './dependency-map.ts';

const RULE_TYPES = new Set(['functional', 'business-rule', 'data-element', 'interface', 'non-functional', 'constraint']);
const CONFIG = /\b(?:configur\w*|parameter|threshold|table|maintain\w*|setting|limit)\b/i;
const SCHEDULE = /\b(?:every \d+\s*(?:seconds?|minutes?|hours?)|every (?:night|day|hour)|nightly|each night|daily|weekly|monthly|quarterly|hourly|real[- ]time|on demand|business days?|\d{1,2}:\d{2}|quarter end|end-of-day|poll(?:s|ed|ing)?)\b/i;
const TBC = /\[?to be confirmed\]?/i;

/** One line of text: whitespace folded, never shortened. */
function flat(s: string): string {
  return (s ?? '').replace(/\s+/g, ' ').trim();
}

/** Error handling stated in a requirement: a failure, rejection, retry, quarantine, suspense, alert or error. */
const ERROR_TEXT = /\b(?:(?:shall|should|must|will)\s+(?:not\s+)?(?:reject|retry|quarantine|alert|notify|stop|hold|halt|discard)|fail(?:s|ed|ing|ure|ures)?\b|errors?\b|suspense|quarantin\w*|(?:is|are|was|were) rejected\b|retr(?:y|ies|ied)\b|exception)/i;
/** A component whose job is to take failures from others. */
const HANDLER = /\b(?:error|suspense|exception|reject\w*|quarantine|failed|override|dead letter)\b/i;

function sentencesOf(s: string): string[] {
  return (s ?? '').replace(/\s+/g, ' ').trim().split(/(?<=[.!?])\s+(?=[A-Z(])/).filter(Boolean);
}

/** Every line, or `none` when there are none. Nothing is dropped. */
function lines(items: string[], none: string): string {
  return items.length ? items.join('\n') : none;
}

function reqLine(r: GraphNode<RequirementData>): string {
  return `${r.id}: ${flat(r.data?.statement ?? r.title)}`;
}

/** Suggested owner: the role most of its open questions are addressed to, or that owns most of its risks. */
function suggestedOwner(info: ComponentInfo, pm: string): string | undefined {
  const count = new Map<string, { n: number; shown: string }>();
  const caps = (x: string) => (x.match(/\b[A-Z]/g) ?? []).length;
  const add = (role?: string) => {
    const t = role?.trim();
    if (!t) return;
    const cur = count.get(t.toLowerCase()) ?? { n: 0, shown: t };
    cur.n++;
    if (caps(t) > caps(cur.shown)) cur.shown = t;
    count.set(t.toLowerCase(), cur);
  };
  for (const q of info.questions) add(q.data?.addressedTo);
  for (const r of info.risks) add(r.data?.owner);
  const best = [...count.values()].sort((a, b) => b.n - a.n || a.shown.localeCompare(b.shown))[0]?.shown;
  return best && best.toLowerCase() !== pm.toLowerCase() ? best : undefined;
}

export function render(b: DocBuilder, g: Graph): void {
  const comps = g.kind<ComponentData>('component');
  purpose(b, `This low-level design describes every component of ${g.project.name}, grouped by the system it runs in and listed in build order: what it does, what goes in and out, the rules it applies, the data it keeps, how it handles errors, its configuration and schedule, what it depends on, the requirements it realises, the tests that cover it and who owns it.`);

  if (!comps.length) {
    b.h('components', 1, 'Components');
    b.missing('components', 'No components have been identified yet.', PRODUCED_BY.component);
    return;
  }
  const m = componentModel(g);
  const pm = roleFor(g, [/project manager|delivery manager/i], 'Project Manager');
  const architect = roleFor(g, [/architect/i, /technical lead|tech lead|integration lead/i], 'Solution Architect');

  b.h('diagram', 1, 'Component Diagram');
  const set = componentDiagrams(g, m, false);
  const { isolated } = set;
  componentSection(b, g, set, { prefix: 'diagram', interfaces: false, buildOnly: true });
  if (isolated.length) b.p('diagram-isolated', `Not drawn because nothing depends on ${isolated.length === 1 ? 'it' : 'them'} and ${isolated.length === 1 ? 'it depends' : 'they depend'} on nothing: ${isolated.map((c) => c.id).join(', ')}.`, { nodes: isolated });

  // an interface end as the context diagram names it, with what its dropped qualifier or queue said:
  // "Enrollment Operations work queue ([to be confirmed])" is "Enrollment Operations (work queue)"
  const ix = partyIndex(g);
  const endName = (raw?: string) => {
    const c = ix.canonical(raw);
    const q = (c.qualifier ?? '').split(/,\s*/).filter((x) => x && !isPlaceholder(x)).join(', ');
    return q ? `${c.name} (${q})` : c.name || (raw ?? '');
  };
  const noErrors: string[] = [];
  for (const [sys, cs] of componentsBySystemOrdered(g, m)) {
    // the same solution as the context diagram: each of its own systems is marked, as in the HLD
    b.h(`system:${sys}`, 1, m.own.includes(sys) ? `${sys} (this solution)` : sys);
    for (const c of cs) {
      const info = m.infos.get(c.id)!;
      const x = c.data ?? ({} as ComponentData);
      const retired = x.changeType === 'retired';
      // matched on party names, so an interface to "ENB balancing control" is an input of an ENB component
      const sysName = sys === UNASSIGNED_SYSTEM ? '' : sys;
      const inputs = sysName ? info.interfaces.filter((i) => systemOf(g, i.data?.target) === sysName) : [];
      const outputs = sysName ? info.interfaces.filter((i) => systemOf(g, i.data?.source) === sysName && !inputs.includes(i)) : [];
      const other = info.interfaces.filter((i) => !inputs.includes(i) && !outputs.includes(i));
      // the other end, seen from this system: an input comes from its source, an output goes to its target
      const ifLine = (i: GraphNode<InterfaceData>) => {
        const from = inputs.includes(i) || (!outputs.includes(i) && i.data?.direction === 'inbound');
        return `${i.id} ${i.title} (${from ? 'from' : 'to'} ${endName(from ? i.data?.source : i.data?.target)})`;
      };
      const errReqs = info.reqs.filter((r) => r.data?.type === 'error-handling' || (r.data?.type !== 'data-element' && ERROR_TEXT.test(r.data?.statement ?? '')));
      const rules = info.reqs.filter((r) => RULE_TYPES.has(r.data?.type ?? '') && !CONFIG.test(r.data?.statement ?? '') && !errReqs.includes(r));
      const ifErr = info.interfaces.filter((i) => i.data?.errorHandling && !TBC.test(i.data.errorHandling) && !/^not applicable/i.test(i.data.errorHandling));
      // failures handed on: a component that needs this one and realises error-handling requirements takes its failures
      const handlers = info.usedBy.filter((u) => HANDLER.test(u.title) && ['code', 'interface', 'stored-procedure', 'data'].includes(x.type ?? '')).map((u) => ({ u, reqs: (m.infos.get(u.id)?.reqs ?? []).filter((r) => r.data?.type === 'error-handling') })).filter((h) => h.reqs.length);
      const openIfErr = info.interfaces.filter((i) => !i.data?.errorHandling || TBC.test(i.data.errorHandling));
      const errors = [
        ...errReqs.map((r) => reqLine(r)),
        ...handlers.flatMap((h) => h.reqs.map((r) => `Failures pass to ${h.u.id} ${h.u.title}: ${reqLine(r)}`)),
        ...ifErr.map((i) => `${i.id}: ${flat(i.data.errorHandling)}`),
      ];
      if (!errors.length && !retired && (x.type === 'code' || x.type === 'interface' || x.type === 'stored-procedure')) noErrors.push(c.id);
      const config = [
        ...sentencesOf(x.description ?? '').filter((s) => SCHEDULE.test(s)),
        ...info.reqs.filter((r) => CONFIG.test(r.data?.statement ?? '') || (x.type === 'configuration' && r.data?.type !== 'error-handling')).map((r) => reqLine(r)),
        ...info.interfaces.filter((i) => sysName && systemOf(g, i.data?.source) === sysName && i.data?.frequency).map((i) => `${i.id} runs: ${flat(i.data.frequency)}`),
      ];
      const des = info.dataElements;
      const deNames = [...new Set(des.map((d) => d.title))];
      const deText = deNames.length ? `${plural(deNames.length, 'data element')}: ${deNames.join(', ')}` : '';
      const mapText = info.mappings.length ? `${plural(info.mappings.length, 'source-to-target mapping')}: ${someIds(info.mappings)}` : '';
      const dataLine = [x.type === 'data' ? `Stores: ${flat(sentencesOf(x.description ?? '')[0] ?? c.title)}` : '', deText, mapText].filter(Boolean).join('\n');
      const owner = x.owner
        ? x.owner
        : info.deliveredBy
          ? `Delivered by ${info.deliveredBy}; owner to be assigned by ${pm}`
          : `To be assigned by ${pm}${suggestedOwner(info, pm) ? ` (suggested: ${suggestedOwner(info, pm)}, who holds its open questions or risks)` : ''}`;
      const rows: { cells: string[]; refs?: string[] }[] = [
        { cells: ['Purpose', sentence(x.description ?? c.title)] },
        { cells: ['Change', `${cap(x.changeType ?? 'new')} ${(x.type ?? 'component').replace(/-/g, ' ')}${sysName ? ` in ${sysName}` : ''}${info.deliveredBy ? `, delivered by ${info.deliveredBy}` : ''}`] },
      ];
      if (retired) {
        rows.push({ cells: ['Replaced by', info.replacedBy.length ? `${info.replacedBy.map((d) => label(d)).join('; ')}. Retire only once ${info.replacedBy.length === 1 ? 'it is' : 'they are'} live.` : `To be confirmed by ${architect}: what replaces it`], refs: info.replacedBy.map((d) => d.id) });
      } else {
        rows.push(
          { cells: ['Inputs', lines([...inputs.map(ifLine), ...other.filter((i) => i.data?.direction === 'inbound').map(ifLine)], info.prerequisites.length ? `From ${info.prerequisites.map((d) => d.id).join(', ')} (no external interface)` : 'None')], refs: inputs.map((i) => i.id) },
          { cells: ['Outputs', lines([...outputs.map(ifLine), ...other.filter((i) => i.data?.direction !== 'inbound').map(ifLine)], info.usedBy.length ? `To ${info.usedBy.map((d) => d.id).join(', ')} (no external interface)` : 'None')], refs: outputs.map((i) => i.id) },
          { cells: ['Processing rules', lines(rules.map((r) => reqLine(r)), 'No rule stated beyond the purpose above')], refs: rules.map((r) => r.id) },
          { cells: ['Data stored or read', dataLine || 'None stated'], refs: des.map((d) => d.id) },
          { cells: ['Error handling', lines(errors, x.type === 'code' || x.type === 'interface' || x.type === 'stored-procedure' ? `To be confirmed by ${architect}: no requirement it realises says what happens when it fails${openIfErr.length ? `, and the error handling of ${openIfErr.map((i) => i.id).join(', ')} is still to be confirmed` : ''}` : 'Not applicable')], refs: [...errReqs, ...handlers.flatMap((h) => h.reqs), ...ifErr].map((n) => n.id) },
          { cells: ['Configuration and schedule', lines(config, 'None stated')] },
          { cells: ['Depends on', info.prerequisites.map((d) => label(d)).join('\n') || 'Nothing'], refs: info.prerequisites.map((d) => d.id) },
          { cells: ['Used by', info.usedBy.map((d) => label(d)).join('\n') || 'Nothing'], refs: info.usedBy.map((d) => d.id) },
        );
      }
      rows.push(
        { cells: ['Requirements realised', someIds(info.reqs)], refs: info.reqs.map((r) => r.id) },
        { cells: ['Built by stories', `${sprintText(info.sprints) ? `${sprintText(info.sprints)}: ` : ''}${someIds(info.stories, 0, 'No story yet')}`], refs: info.stories.map((s) => s.id) },
        { cells: ['Tests covering it', info.tests.length ? `${plural(info.tests.length, 'test')}: ${someIds(info.tests)}` : `None yet. To be confirmed by ${roleFor(g, [/test lead|test manager|qa/i], 'Test Lead')}`], refs: info.tests.map((t) => t.id) },
        { cells: ['Owner', owner] },
        { cells: ['Effort', x.effortDays !== undefined ? `${x.effortDays} days` : info.deliveredBy ? 'Not estimated: delivered by another party' : `Not estimated. To be confirmed by ${architect}`] },
      );
      if (info.questions.length) rows.push({ cells: ['Open questions', info.questions.map((q) => `${q.id}: ${flat(q.data?.question ?? q.title)} (to ${q.data?.addressedTo ?? 'an unnamed role'})`).join('\n')], refs: info.questions.map((q) => q.id) });
      // the heading is followed directly by its table, so the two stay together
      b.h(`cmp:${c.id}`, 2, label(c));
      // the cells name every item they rest on, so the rows carry no separate Sources column
      b.table(`cmp:${c.id}`, ['Aspect', 'Design'], rows.map((r) => ({ cells: r.cells, assumption: c.assumption || undefined })));
    }
  }

  const noOwner = comps.filter((c) => !c.data?.owner);
  const notes: { text: string; refs: string[] }[] = [];
  if (noOwner.length) notes.push({ text: `To be confirmed by ${pm}: an owner for ${noOwner.length === comps.length ? 'every component' : noOwner.map((c) => c.id).join(', ')}.`, refs: noOwner.map((c) => c.id) });
  if (noErrors.length) notes.push({ text: `To be confirmed by ${architect}: error and exception handling for ${noErrors.join(', ')}, for which no requirement or interface states it.`, refs: noErrors });
  const noTests = comps.filter((c) => c.data?.changeType !== 'retired' && !m.infos.get(c.id)!.tests.length);
  if (noTests.length) notes.push({ text: `To be confirmed by ${roleFor(g, [/test lead|test manager|qa/i], 'Test Lead')}: tests for ${noTests.map((c) => c.id).join(', ')}, which no test covers yet.`, refs: noTests.map((c) => c.id) });
  if (notes.length) {
    b.h('open', 1, 'Items to Confirm');
    notes.forEach((n, i) => b.callout(`open:${i + 1}`, 'question', n.text, n.refs));
  }
  void listText;
}
