// Design and data: components, interfaces, flows, data elements, field mappings.
import type { ComponentData, DataElementData, FlowData, GraphNode, InterfaceData, MappingData } from '../../../../../shared/types.ts';
import { flowMermaid } from '../../../../../shared/flowmermaid.ts';
import { asItem, bars, clip, items, plural, screenRef, table, tally, words } from '../../lib.ts';
import type { AskParams, Dataset } from '../../types.ts';
import { LOOSE, bestHits, byId, countOf, dataset, findIds, limitOf, missingText, none, norm, pick, refsOf, rowsText, search, tallyText, type Snap } from './snap.ts';

/** ids, then q, over one kind of item. */
export function choose<T>(s: Snap, all: GraphNode<T>[], p: AskParams): { list: GraphNode<T>[]; note: string } {
  if (p.ids?.length) {
    const { found, missing } = findIds(s, p.ids); const want = new Set(found.map((n) => n.id));
    return { list: all.filter((n) => want.has(n.id) || s.g.edges.some((e) => (e.from === n.id && want.has(e.to)) || (e.to === n.id && want.has(e.from)))), note: missingText(missing) };
  }
  if (p.q) { const b = bestHits(search(all, p.q, (n) => s.hay(n)), p.q); return { list: b.hits.map((h) => h.item), note: b.loose ? LOOSE : '' }; }
  return { list: [...all].sort(byId), note: '' };
}
export const flowsOf = (s: Snap) => [...s.g.kind<FlowData>('flow')].sort((a, b) => Number(b.data.state === 'future') - Number(a.data.state === 'future') || b.data.steps.length - a.data.steps.length || byId(a, b));
/** The main flow: the future flow most requirements stand behind, then the longest. */
export const mainFlow = (s: Snap): GraphNode<FlowData> | undefined => {
  const f = flowsOf(s).filter((n) => n.data.steps.length); const future = f.filter((n) => n.data.state === 'future'); const weight = (n: GraphNode) => s.g.in(n.id, 'derives').length;
  return [...(future.length ? future : f)].sort((a, b) => weight(b) - weight(a) || b.data.steps.length - a.data.steps.length)[0];
};
export const flowBlock = (n: GraphNode<FlowData>) => ({ type: 'mermaid' as const, title: clip(`${n.id}: ${n.title}`, 120), code: flowMermaid(n.data) });
export const componentTable = (list: GraphNode<ComponentData>[], max: number, title?: string) => table([{ key: 'id', label: 'Id', ids: true }, { key: 'title', label: 'Component' }, { key: 'type', label: 'Type' }, { key: 'system', label: 'System' }, { key: 'change', label: 'New or changed' }],
  list.map((n) => ({ id: n.id, title: clip(n.title, 120), type: words(n.data.type), system: clip(n.data.system, 60), change: words(n.data.changeType) })), { max, ...(title ? { title } : {}) });
export const interfaceTable = (list: GraphNode<InterfaceData>[], max: number, title?: string) => table([{ key: 'id', label: 'Id', ids: true }, { key: 'title', label: 'Interface' }, { key: 'from', label: 'From' }, { key: 'to', label: 'To' }, { key: 'format', label: 'Format' }, { key: 'freq', label: 'How often' }],
  list.map((n) => ({ id: n.id, title: clip(n.title, 110), from: clip(n.data.source, 60), to: clip(n.data.target, 60), format: clip(n.data.format, 60) || null, freq: clip(n.data.frequency, 70) || null })), { max, ...(title ? { title } : {}) });
export const mappingTable = (list: GraphNode<MappingData>[], max: number, title?: string) => table([{ key: 'id', label: 'Id', ids: true }, { key: 'from', label: 'Source field' }, { key: 'to', label: 'Target field' }, { key: 'rule', label: 'How it is changed' }],
  list.map((n) => ({ id: n.id, from: clip(`${n.data.sourceSystem}: ${n.data.sourceField}`, 100), to: clip(`${n.data.targetSystem}: ${n.data.targetField}`, 100), rule: clip(n.data.transformation, 180) || 'Copied as it is' })), { max, ...(title ? { title } : {}) });

export const DESIGN: Dataset[] = [
  dataset({
    id: 'design.components', title: 'Components',
    describe: 'The components to build or change: type, system, new or changed, effort in days, and the interfaces, components and requirements each is linked to. Pick it for "what components are there", "which interfaces does component X use". Params: q = name or topic; ids = component ids, or other ids to get the components linked to them; kind = component type (code, configuration, business-process ...); limit (default 40, max 60).',
    available: (s) => s.g.kind('component').length > 0,
    run(s, p) {
      const all = s.g.kind<ComponentData>('component'); const c = choose(s, all, p); const k = norm(p.kind).replace(/s$/, ''); const list = k && k !== 'component' ? c.list.filter((n) => n.data.type === k || n.data.changeType === k) : c.list; const max = limitOf(p, 40, 60);
      const near = (n: GraphNode, kind: string) => [...new Set(s.g.edges.filter((e) => e.from === n.id || e.to === n.id).map((e) => s.g.get(e.from === n.id ? e.to : e.from)!).filter((x) => x.kind === kind).map((x) => x.id))];
      const types = tally(all, (n) => words(n.data.type)); const change = tally(all, (n) => words(n.data.changeType)); const systems = tally(all, (n) => n.data.system);
      return {
        label: `Components (${list.length} of ${all.length})`,
        text: [`${countOf(all.length, 'component')}. By type: ${tallyText(types)}. By change: ${tallyText(change)}. By system: ${tallyText(systems.slice(0, 12))}.`, c.note, list.length ? '' : 'No component matches that.',
          rowsText(list.map((n) => { const i = near(n, 'interface'); const r = near(n, 'requirement'); const o = near(n, 'component'); return `${n.id} ${clip(n.title, 110)} [${words(n.data.type).toLowerCase()}, ${n.data.changeType}, ${n.data.system}${n.data.effortDays ? `, ${plural(n.data.effortDays, 'day')}` : ''}]${i.length ? ` | Interfaces: ${i.join(', ')}` : ''}${o.length ? ` | Linked components: ${o.slice(0, 8).join(', ')}` : ''}${r.length ? ` | Requirements: ${r.slice(0, 8).join(', ')}${r.length > 8 ? ` and ${r.length - 8} more` : ''}` : ''}${list.length <= 8 ? ` | ${clip(n.data.description, 400)}` : ''}`; }), max, 'components')].filter(Boolean).join('\n'),
        visuals: pick({ byType: bars('Components by type', types), bySystem: systems.length > 1 && bars('Components by system', systems.slice(0, 12)), byChange: change.length > 1 && bars('Components by change', change), list: list.length > 0 && componentTable(list, Math.min(max, 40)) }),
        refs: [...refsOf(list), screenRef(s.key, 'design', 'Design')],
      };
    },
  }),
  dataset({
    id: 'design.interfaces', title: 'Interfaces',
    describe: 'The interfaces: direction, source and target system, protocol, format, how often, volume, error handling, security and the components tied to each. Params: q = name, system or topic; ids = interface ids, or component ids to get the interfaces linked to them; limit (default 25, max 40).',
    available: (s) => s.g.kind('interface').length > 0,
    run(s, p) {
      const all = s.g.kind<InterfaceData>('interface'); let { list, note } = choose(s, all, p); const max = limitOf(p, 25, 40);
      if (!list.length && p.ids?.length) {
        // a component is rarely tied to an interface directly: both come from the same requirement
        const behind = new Set(findIds(s, p.ids).found.flatMap((n) => s.g.in(n.id).filter((r) => r.kind === 'requirement').map((r) => r.id)));
        list = all.filter((n) => s.g.in(n.id).some((r) => behind.has(r.id))).sort(byId);
        if (list.length) note = 'None is linked to it directly. These come from the same requirements.';
      }
      const parts = (n: GraphNode) => [...new Set(s.g.edges.filter((e) => e.from === n.id || e.to === n.id).map((e) => s.g.get(e.from === n.id ? e.to : e.from)!).filter((x) => x.kind === 'component').map((x) => x.id))];
      return {
        label: `Interfaces (${list.length} of ${all.length})`,
        text: [`${countOf(all.length, 'interface')}: ${tallyText(tally(all, (n) => words(n.data.direction)))}.`, note, list.length ? '' : 'No interface matches that.', rowsText(list.map((n) => { const d = n.data; return `${n.id} ${clip(n.title, 110)}: ${d.direction}, from ${d.source} to ${d.target} | Protocol ${clip(d.protocol, 80)} | Format ${clip(d.format, 80)} | Runs ${clip(d.frequency, 90)}${d.volume ? ` | Volume ${clip(d.volume, 90)}` : ''} | Errors: ${clip(d.errorHandling, 180)} | Security: ${clip(d.security, 140)}${parts(n).length ? ` | Components: ${parts(n).slice(0, 10).join(', ')}` : ''}`; }), max, 'interfaces')].filter(Boolean).join('\n'),
        visuals: pick({ byDirection: bars('Interfaces by direction', tally(all, (n) => words(n.data.direction))), list: list.length > 0 && interfaceTable(list, Math.min(max, 25)) }),
        refs: [...refsOf(list), screenRef(s.key, 'design', 'Design')],
      };
    },
  }),
  dataset({
    id: 'design.flows', title: 'Process flows',
    describe: 'The process flows, each drawn as a flowchart in the visuals ("main" is the first match), with the steps in words. Pick it for "draw the flow", "show the process", "what happens when X fails". Params: q = flow name or topic; ids = flow ids; kind = future | current; limit (flows drawn, default 3, max 4).',
    available: (s) => s.g.kind('flow').length > 0,
    run(s, p) {
      const all = flowsOf(s); const main = mainFlow(s); let { list, note } = choose(s, all, p); const k = norm(p.kind);
      if (k === 'future' || k === 'current') list = list.filter((n) => n.data.state === k);
      if (!p.q && !p.ids?.length && main && list.includes(main)) list = [main, ...list.filter((n) => n !== main)];
      const max = limitOf(p, 3, 4); const shown = list.slice(0, max); const drawn = shown.filter((n) => n.data.steps.length);
      return {
        label: `Process flows (${list.length} of ${all.length})`,
        text: [`${countOf(all.length, 'flow')}: ${all.map((n) => `${n.id} ${n.title} (${n.data.state === 'future' ? 'how it will work' : 'how it works today'}, ${plural(n.data.steps.length, 'step')})`).join('; ')}.`, note, list.length ? '' : 'No flow matches that.',
          ...shown.map((n) => { const at = new Map(n.data.steps.map((x) => [x.id, x.label])); return `${n.id} ${n.title}: ${clip(n.data.description, 300)}\n${rowsText(n.data.steps.map((x) => `  ${x.label} [${x.lane}, ${x.kind}]${x.next?.length ? `, then ${x.next.map((t) => `${at.get(t.to) ?? t.to}${t.label ? ` (when: ${t.label})` : ''}`).join(' or ')}` : ''}`), 45, 'steps')}`; })].filter(Boolean).join('\n'),
        visuals: Object.fromEntries([...drawn.map((n, i) => [i ? `flow${i + 1}` : 'main', flowBlock(n)] as const), ...(list.length ? [['list', items(list.map((n) => asItem(n, plural(n.data.steps.length, 'step'))))] as const] : [])]),
        refs: [...refsOf(list), screenRef(s.key, 'design', 'Design')],
      };
    },
  }),
  dataset({
    id: 'design.dataElements', title: 'Data elements',
    describe: 'The data fields: name, type, length, required, allowed values, record, whether they hold personal data, and rules. Params: q = field name or topic; ids; status = required | personal-data; limit (default 28, max 80).',
    available: (s) => s.g.kind('data-element').length > 0,
    run(s, p) {
      const all = s.g.kind<DataElementData>('data-element'); const c = choose(s, all, p); const st = norm(p.status); const list = st === 'required' ? c.list.filter((n) => n.data.required) : /personal|pii/.test(st) ? c.list.filter((n) => n.data.pii) : c.list; const max = limitOf(p, 28, 80);
      const kind = (n: GraphNode<DataElementData>) => `${n.data.dataType}${n.data.length ? `, length ${n.data.length}` : ''}`; const records = tally(all, (n) => n.data.record || 'No record named');
      return {
        label: `Data elements (${list.length} of ${all.length})`,
        text: [`${countOf(all.length, 'data-element')}. ${all.filter((n) => n.data.required).length} are required and ${all.filter((n) => n.data.pii).length} hold personal data. By record: ${tallyText(records.slice(0, 15))}.`, c.note, list.length ? '' : 'No data element matches that.',
          rowsText(list.map((n) => `${n.id} ${n.data.name || n.title} [${kind(n)}${n.data.required ? ', required' : ''}${n.data.pii ? ', personal data' : ''}${n.data.record ? `, record ${n.data.record}` : ''}] ${clip(n.data.description, 140)}${n.data.allowedValues?.length ? ` | Allowed: ${clip(n.data.allowedValues.join(', '), 140)}` : ''}${n.data.rule ? ` | Rule: ${clip(n.data.rule, 140)}` : ''}`), max, 'data elements')].filter(Boolean).join('\n'),
        visuals: pick({
          byRecord: records.length > 1 && bars('Data elements by record', records.slice(0, 12)), list: list.length > 0 && table([{ key: 'id', label: 'Id', ids: true }, { key: 'name', label: 'Field' }, { key: 'type', label: 'Type' }, { key: 'req', label: 'Required' }, { key: 'pii', label: 'Personal data' }, { key: 'about', label: 'What it holds' }],
            list.map((n) => ({ id: n.id, name: n.data.name || n.title, type: kind(n), req: n.data.required ? 'Yes' : 'No', pii: n.data.pii ? 'Yes' : 'No', about: clip(n.data.description, 140) || null })), { max: Math.min(max, 40) }),
        }),
        refs: [...refsOf(list), screenRef(s.key, 'design', 'Design')],
      };
    },
  }),
  dataset({
    id: 'design.mappings', title: 'Field mappings',
    describe: 'Which source field goes to which target field, with the transformation, default and rule. Pick it for "which fields map to X". Params: q = field, system or topic; ids; limit (default 28, max 80).',
    available: (s) => s.g.kind('mapping').length > 0,
    run(s, p) {
      const all = s.g.kind<MappingData>('mapping'); const { list, note } = choose(s, all, p); const max = limitOf(p, 28, 80); const pairs = tally(all, (n) => `${n.data.sourceSystem} to ${n.data.targetSystem}`);
      return {
        label: `Field mappings (${list.length} of ${all.length})`,
        text: [`${countOf(all.length, 'mapping')}. By systems: ${tallyText(pairs.slice(0, 10))}.`, note, list.length ? '' : 'No field mapping matches that.', rowsText(list.map((n) => `${n.id} ${n.data.sourceSystem}: ${n.data.sourceField} goes to ${n.data.targetSystem}: ${n.data.targetField} | ${clip(n.data.transformation, 180) || 'copied as it is'}${n.data.defaultValue ? ` | Default ${n.data.defaultValue}` : ''}${n.data.rule ? ` | ${clip(n.data.rule, 120)}` : ''}`), max, 'mappings')].filter(Boolean).join('\n'),
        visuals: pick({ bySystems: pairs.length > 1 && bars('Field mappings by system', pairs.slice(0, 12)), list: list.length > 0 && mappingTable(list, Math.min(max, 40)) }),
        refs: [...refsOf(list), screenRef(s.key, 'design', 'Design')],
      };
    },
  }),
];
