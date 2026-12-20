// Source-to-target mapping, grouped by target layout: the data path (every hop and whether it is specified), then each
// target field with its format, the legacy field it replaces, where its value comes from and how it is transformed.
import type { GraphNode, MappingData, InterfaceData, DataElementData, RequirementData, SectionData, DocBlock } from '../../../../shared/types.ts';
import type { Graph } from '../graph.ts';
import type { DocBuilder } from '../builder.ts';
import { plural, cap, listText, sentence } from '../builder.ts';
import { PRODUCED_BY, purpose, nameLastTable } from './common.ts';
import {
  mappingsByElement, elementOfMapping, layoutRowOf, legacyRowOf, rowCells, rowFormat, typeText, noField,
  interfaceFields, systemNames, systemsIn, coverage, plainOpen, layoutPhrase, recordOf, recordShort,
} from '../uploads.ts';

const DERIVE = /^(generate|assign|calculate|derive|count|group|set|sum|build|compute|default|geocode)\b/i;
const ROLE_IA = 'the Integration Architect';
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Where a mapped value comes from, read from its transformation: "takes the street line from ProvMaster, standardised by X". */
function systemOfRecord(text: string, systems: string[]): { system: string; via?: string } | undefined {
  for (const sys of systems) {
    if (!new RegExp(`\\b(?:from|in|held in|kept in|read from|taken from|out of)\\s+(?:the\\s+)?${esc(sys)}\\b`, 'i').test(text)) continue;
    const via = systems.find((o) => o !== sys && new RegExp(`\\b(?:by|through|via|using)\\s+(?:the\\s+)?${esc(o)}\\b`, 'i').test(text));
    return { system: sys, via };
  }
  return undefined;
}

export interface OnwardTarget { target: string; rule: string; where: string; open: boolean; sentenceId?: string }

const CARRIED = /\s*\(?carried from the prior[- ]generation specification;?\s*(?:to be )?confirm(?:ed)?\)?\.?/gi;
const NOT_DEFINED = /^(not defined|not named\b.*|not mapped\b.*|none|n\/a|-|—)$/i;

/** Reader wording for a stored load rule: no notes about the design data itself. */
function loadRule(t: string): string {
  return plainOpen(t).replace(CARRIED, '').replace(/\b(t)he graph does not\b/gi, (_m, t: string) => `${t}he design does not`).replace(/\bin the graph\b/gi, 'in the design').replace(/\s+/g, ' ').trim();
}

/**
 * Where each mapped field lands in a downstream system, when a document already says so: first the project's own
 * technical specification sections (a table with a "<system> column" or target column whose rows cite mappings), then
 * the parsed prior-generation specification (a table of legacy source fields and <system> columns). Every target read
 * this way is carried, not designed, so it stays open for the Integration Architect.
 */
export function onwardTargets(g: Graph, sys: string, maps: GraphNode<MappingData>[]): Map<string, OnwardTarget> {
  const out = new Map<string, OnwardTarget>();
  const isTarget = (h: string) => new RegExp(`\\b${esc(sys)}\\b`, 'i').test(h) || /\btarget\b/i.test(h);
  for (const sec of g.kind<SectionData>('section')) {
    const heading = sec.data?.heading ?? sec.title;
    let sub = heading;
    for (const b of sec.data?.body ?? []) {
      if (b.t === 'h') { sub = (b as Extract<DocBlock, { t: 'h' }>).text; continue; }
      if (b.t !== 'table') continue;
      const ti = b.columns.findIndex((c, i) => i > 0 && isTarget(c));
      if (ti < 0) continue;
      const ri = b.columns.findIndex((c, i) => i !== ti && i > 0 && /transform|rule|load|note/i.test(c));
      const num = /^(\d+(?:\.\d+)*)/.exec(sub)?.[1];
      for (const r of b.rows) {
        const rule = ri >= 0 ? r.cells[ri] ?? '' : '';
        const carried = CARRIED.test(rule); CARRIED.lastIndex = 0;
        const target = (r.cells[ti] ?? '').trim();
        for (const id of r.refs ?? []) {
          if (out.has(id) || !maps.some((m) => m.id === id)) continue;
          out.set(id, {
            target: NOT_DEFINED.test(target) || !target ? '' : target, rule: loadRule(rule),
            where: `Technical specification${num ? ` section ${num}` : `, ${sub}`}${carried ? ', carried from the prior-generation specification' : ''}`,
            open: true,
          });
        }
      }
    }
  }
  // the parsed prior-generation specification: "Source field: SUB_ID, DEP_SEQ; PlanCore 6 column: MBR_MASTER.MBR_ID"
  for (const f of g.sources.files ?? []) {
    for (const sen of f.sentences()) {
      if (sen.kind !== 'table-row') continue;
      const cells = rowCells(sen);
      const th = [...cells.keys()].find((h) => isTarget(h) || (/column/i.test(h) && /^[A-Z0-9_]+\.[A-Z0-9_]+/.test(cells.get(h) ?? '')));
      const sh = [...cells.keys()].find((h) => h !== th && /source|legacy|field/i.test(h));
      if (!th || !sh) continue;
      const names = (cells.get(sh) ?? '').split(/\s*[,;+]\s*|\s+and\s+/).map((x) => x.trim().toLowerCase()).filter(Boolean);
      const rh = [...cells.keys()].find((h) => h !== th && h !== sh && /transform|rule|note/i.test(h));
      for (const m of maps) {
        const src = (m.data?.sourceField ?? '').replace(/\s*\(.*\)$/, '').trim().toLowerCase();
        if (!src || out.has(m.id) || !names.includes(src)) continue;
        out.set(m.id, {
          target: cells.get(th) ?? '', rule: loadRule(rh ? cells.get(rh) ?? '' : ''),
          where: `Prior-generation specification ${f.name}${sen.sectionPath.length ? `, ${sen.sectionPath[sen.sectionPath.length - 1]}` : ''}`,
          open: true, sentenceId: sen.id,
        });
      }
    }
  }
  return out;
}

export interface DerivedTarget { req: GraphNode<RequirementData>; system?: string; field: string; from: string[] }

/** Target fields a requirement says are derived: "derive the PlanCore 6 benefit package from the plan code and employer group number". */
export function derivedTargets(g: Graph, systems: string[]): DerivedTarget[] {
  const out: DerivedTarget[] = [];
  for (const r of g.kind<RequirementData>('requirement')) {
    const text = (r.data?.statement ?? r.title).replace(/\s+/g, ' ');
    const m = /\b(?:derive|calculate|compute|determine)s?\s+(?:the\s+|a\s+|an\s+)?(.+?)\s+from\s+(?:the\s+)?(.+?)(?:\s+(?:on|in|for) (?:each|every|the) [a-z ]+?)?(?:\s+using\b.*)?[.;]?$/i.exec(text);
    if (!m) continue;
    let field = m[1].trim();
    const system = systems.find((sys) => new RegExp(`^${esc(sys)}\\s+`, 'i').test(field));
    if (system) field = field.slice(system.length).trim();
    if (!field || field.split(' ').length > 5) continue;
    const from = m[2].split(/,\s*(?:and\s+)?|\s+and\s+/).map((x) => x.replace(/^the\s+/i, '').trim()).filter(Boolean);
    out.push({ req: r, system, field, from });
  }
  return out;
}

/** "plan code" as the layout field that holds it ("DTL Plan Code"), when a field of that name exists. */
function fieldNamed(g: Graph, des: GraphNode<DataElementData>[], words: string): string {
  const key = words.toLowerCase().replace(/[^a-z0-9]/g, '');
  const hits = des.filter((d) => (d.data?.name ?? d.title).toLowerCase().replace(/[^a-z0-9]/g, '') === key);
  if (!hits.length) return words.charAt(0).toUpperCase() + words.slice(1);
  const size = (d: GraphNode<DataElementData>) => des.filter((o) => recordOf(g, o) === recordOf(g, d)).length;
  const best = hits.slice().sort((a, b) => size(b) - size(a))[0];
  return `${recordShort(recordOf(g, best))} ${best.data?.name ?? best.title}`.trim();
}

function targetFormat(d: GraphNode<DataElementData> | undefined): string {
  const x = d?.data;
  if (!x) return 'Not specified';
  return [typeText(x.dataType), x.length ? `length ${x.length}` : '', x.position ? `positions ${x.position.start}-${x.position.end}` : ''].filter(Boolean).join(', ') || 'Not specified';
}

function lowerFirst(s: string): string {
  return /^[A-Z][a-z]/.test(s) ? s[0].toLowerCase() + s.slice(1) : s;
}

export function render(b: DocBuilder, g: Graph): void {
  const maps = g.kind<MappingData>('mapping');
  purpose(b, `This document maps each field of ${g.project.name} from where its value comes from to the target layout: the target field and its format, the legacy field it replaces with that field's format, the system of record, the transformation and how the mapping differs from the current solution. Each layout starts with its data path, showing which hops are mapped field by field and which are not yet specified.`);

  b.h('summary', 1, 'Summary');
  if (!maps.length) {
    b.missing('mappings', 'No source-to-target mappings have been identified yet.', PRODUCED_BY.mapping);
    return;
  }
  const count = (c: string) => maps.filter((m) => m.data?.changeFromCurrent === c).length;
  b.p('summary', `There are ${plural(maps.length, 'mapping')}: ${count('new')} new, ${count('changed')} changed, ${count('unchanged')} unchanged and ${count('dropped')} dropped. New and changed mappings are tagged.`, { nodes: maps });

  const byEl = mappingsByElement(g);
  const fields = interfaceFields(g);
  const ifs = g.kind<InterfaceData>('interface');
  const systems = systemNames(g);

  const groups = new Map<string, GraphNode<MappingData>[]>();
  for (const m of maps) {
    const k = (m.data?.targetSystem || 'Target').trim();
    (groups.get(k) ?? groups.set(k, []).get(k)!).push(m);
  }
  let gi = 0;
  for (const [target, list] of groups) {
    gi++;
    const legacySystems = [...new Set(list.map((m) => m.data?.sourceSystem).filter(Boolean))] as string[];
    // interfaces that carry this target layout, and the systems upstream and downstream of them
    const carriers = ifs.filter((i) => fields.get(i.id)?.layouts.some((l) => l.name === target))
      .concat(ifs.filter((i) => !fields.get(i.id)?.layouts.length && coverage(target, `${i.title} ${i.data?.target ?? ''}`) >= 0.75));
    const carrier = [...new Map(carriers.map((i) => [i.id, i])).values()];
    const upstream = carrier.filter((c) => c.data?.direction === 'outbound')
      .flatMap((c) => ifs.filter((u) => u.data?.direction === 'inbound' && u.data?.target === c.data?.source))
      .filter((u, k, a) => a.indexOf(u) === k);
    const texts = list.map((m) => `${m.data?.transformation ?? ''} ${m.data?.rule ?? ''}`).join(' ');
    const downstream = carrier.filter((c) => c.data?.direction === 'inbound')
      .flatMap((c) => ifs.filter((d) => d.data?.direction === 'outbound' && d.data?.source === c.data?.target && systemsIn(texts, [d.data.target]).length))
      .filter((u, k, a) => a.indexOf(u) === k);
    const recordSystems = [...new Set([
      ...carrier.filter((c) => c.data?.direction === 'inbound').map((c) => c.data.source),
      ...upstream.map((u) => u.data.source),
    ])].filter(Boolean);
    const isLegacy = (s: string) => !systems.some((x) => x.toLowerCase() === s.toLowerCase());

    b.h(`group:${target}`, 1, `To ${target}`);
    const withLegacy = list.filter((m) => !noField(m.data?.sourceField)).length;
    b.p(`group:${target}:about`, `${plural(list.length, 'mapping')} fill the ${layoutPhrase(target)}${carrier.length ? `, which ${carrier.length === 1 ? 'is' : 'are'} carried by ${listText(carrier.map((c) => `${c.id} ${c.title}`))}` : ''}. ${recordSystems.length ? `The system of record for its values is ${listText(recordSystems)}.` : 'The system of record is not stated.'} ${legacySystems.filter(isLegacy).length ? `${withLegacy} of the ${plural(list.length, 'field')} replace a field of the ${listText(legacySystems.filter(isLegacy))}; the others are new.` : ''}`.trim(), { nodes: [...carrier, ...list] });

    b.h(`group:${target}:path`, 2, 'Data Path');
    const hops: { cells: string[]; tag?: string; nodes: GraphNode[] }[] = [];
    for (const u of upstream) {
      const mapped = list.some((m) => m.data?.sourceSystem === u.data.source && !noField(m.data?.sourceField));
      hops.push({ cells: [`${u.data.source} to ${u.data.target}`, `${u.id} ${u.title}`, mapped ? 'Mapped below.' : `Not specified field by field: source fields in ${u.data.source} are named only in the transformation text. To be confirmed by the Data Analyst.`], tag: mapped ? undefined : 'TO CONFIRM', nodes: [u] });
    }
    for (const c of carrier) hops.push({ cells: [`${c.data?.source} to ${c.data?.target}`, `${c.id} ${c.title}`, `Mapped below: ${plural(list.length, 'field')} of the ${layoutPhrase(target)}.`], nodes: [c] });
    if (!carrier.length) hops.push({ cells: [`To ${target}`, 'No interface linked', 'Mapped below. To be confirmed by the Integration Architect: which interface carries this layout.'], tag: 'TO CONFIRM', nodes: [] });
    const onward = new Map<string, GraphNode<InterfaceData>>();
    for (const d of downstream) {
      const mapped = groups.has(d.data.target) || [...groups.keys()].some((k) => coverage(d.data.target, k) >= 0.75);
      if (!mapped) onward.set(d.data.target, d);
      hops.push({ cells: [`${target} to ${d.data.target}`, `${d.id} ${d.title}`, mapped ? 'Mapped in its own section.' : `Listed below under "On to ${d.data.target}": the fields passed on and any value ${d.data.target} derives; each ${d.data.target} target field is to be confirmed by ${ROLE_IA}.`], tag: mapped ? undefined : 'TO CONFIRM', nodes: [d] });
    }
    for (const s of legacySystems.filter(isLegacy)) {
      hops.push({ cells: [`${s} (current solution)`, 'Replaced', `Compared field by field in the Legacy field column: ${withLegacy} of ${list.length} have a legacy equivalent.`], nodes: [] });
    }
    b.table(`group:${target}:path`, ['Hop', 'Interface', 'Field mapping'], hops);
    nameLastTable(b, `Path ${gi} ${target}`);
    const gaps = hops.filter((h) => h.tag);
    if (gaps.length) b.callout(`group:${target}:gaps`, 'question', `Not yet specified field by field for ${target}: ${listText(gaps.map((h) => h.cells[0]))}. ${gaps.map((h) => (/To be confirmed by [^.]+\./.exec(h.cells[2]) ?? /to be confirmed by [^.]+\./.exec(h.cells[2]))?.[0] ?? '').filter(Boolean).map((t) => t.charAt(0).toUpperCase() + t.slice(1)).filter((t, k, a) => a.indexOf(t) === k).join(' ')}`.trim(), gaps.flatMap((h) => h.nodes.map((n) => n.id)));

    b.h(`group:${target}:fields`, 2, 'Field Mappings');
    const hasDefault = list.some((m) => m.data?.defaultValue);
    const cols = ['ID', 'Target field', 'Target format', 'Legacy field', 'Legacy format', 'Value comes from', 'Transformation', ...(hasDefault ? ['Default'] : []), 'Change'];
    b.table(`group:${target}`, cols, list.map((m) => {
      const x = m.data ?? ({} as MappingData);
      const de = elementOfMapping(g, byEl, m);
      const trow = de ? layoutRowOf(g, de) : undefined;
      const lrow = legacyRowOf(g, m, trow);
      const legacy = noField(x.sourceField) ? 'New field, no legacy source' : `${x.sourceField}${isLegacy(x.sourceSystem) ? '' : ` (${x.sourceSystem})`}`;
      const legacyFmt = noField(x.sourceField) ? 'n/a' : lrow ? rowFormat(rowCells(lrow)) || 'Not specified' : 'Not specified';
      const tx = x.transformation ?? '';
      // a system the layout is passed on to is not where its values come from ("Legacy holds PlanCore 6 plan identifiers")
      const named = systemsIn(tx, systems).filter((s) => s.toLowerCase() !== target.toLowerCase() && !downstream.some((d) => d.data.target.toLowerCase() === s.toLowerCase()));
      const sor = systemOfRecord(tx, systems);
      const openSource = /\bsource\b[^.]*\[(to be confirmed|tbc|tbd)\]/i.test(tx);
      const from = !noField(x.sourceField) && !isLegacy(x.sourceSystem) ? x.sourceSystem
        : openSource ? `Derived; source to be confirmed by the Data Analyst`
          : DERIVE.test(tx.trim()) ? `Derived${sor ? ` (${sor.system})` : named.length ? ` (${named.join(', ')})` : ''}`
            : sor ? `${sor.system}${sor.via ? `, through ${sor.via}` : ''}`
              : named.length ? named[0] : recordSystems.length ? listText(recordSystems) : 'To be confirmed by the Data Analyst';
      const targetField = noField(x.targetField) ? 'None (dropped)' : x.targetField;
      return {
        cells: [m.id, targetField, noField(x.targetField) ? 'n/a' : targetFormat(de), legacy, legacyFmt, from, x.transformation ? sentence(plainOpen(x.transformation)) : '', ...(hasDefault ? [x.defaultValue?.trim() || 'None stated'] : []), cap(x.changeFromCurrent ?? '')],
        nodes: [m], tag: x.changeFromCurrent === 'new' || x.changeFromCurrent === 'changed' ? x.changeFromCurrent.toUpperCase() : undefined,
      };
    }));
    nameLastTable(b, `Map ${gi} ${target}`);

    // fields passed on to a system with no field mapping held: known source fields, derived values, targets open
    for (const [sys, d] of onward) {
      const derived = derivedTargets(g, systems).filter((t) => t.system?.toLowerCase() === sys.toLowerCase());
      const des = g.kind<DataElementData>('data-element');
      const known = onwardTargets(g, sys, list);
      // detail fields only: the records that hold fields with a known target, else every record but header and trailer
      const recOf = (m: GraphNode<MappingData>) => { const de = elementOfMapping(g, byEl, m); return de ? recordOf(g, de) : (m.data?.targetField ?? '').split(/[ .]/)[0]; };
      const knownRecs = new Set(list.filter((m) => known.get(m.id)?.target).map(recOf));
      const detail = (m: GraphNode<MappingData>) => (knownRecs.size ? knownRecs.has(recOf(m)) : !/\b(header|trailer|hdr|trl|control)\b/i.test(recOf(m)));
      const passed = list.map((m) => ({ m, de: elementOfMapping(g, byEl, m) }))
        .filter(({ m }) => !noField(m.data?.targetField) && !/\b(filler|record type)\b/i.test(m.data?.targetField ?? '') && detail(m));
      const withTarget = passed.filter(({ m }) => known.get(m.id)?.target).length;
      const recs = [...new Set(passed.map(({ m }) => recOf(m)))];
      b.h(`group:${target}:on:${sys}`, 2, `On to ${sys}`);
      b.p(`group:${target}:on:${sys}:about`, `${d.id} ${d.title} loads the ${listText(recs.map((r) => `${r} record`))} fields on to ${sys}; header and trailer fields control the file and are not loaded. No ${sys} mapping is held in the design. ${withTarget ? `For ${withTarget} of the ${plural(passed.length, 'field')}, the ${sys} column is taken from an existing specification, as the last column says; each such target is carried, not designed, and is to be confirmed by ${ROLE_IA}.` : `Each ${sys} target field is to be confirmed by ${ROLE_IA}.`}${derived.length ? ` ${plural(derived.length, 'value')} ${derived.length === 1 ? 'is' : 'are'} derived for ${sys} by requirement and listed first.` : ''}`, { nodes: [d] });
      b.table(`group:${target}:on:${sys}`, ['Source field', 'Source format', `${sys} field`, 'Load rule', 'Where the target comes from'], [
        ...derived.map((t) => ({
          cells: [t.from.map((f) => fieldNamed(g, des, f)).join('; '), 'n/a', `${t.field.charAt(0).toUpperCase()}${t.field.slice(1)} (field name to be confirmed by ${ROLE_IA})`, sentence(t.req.data?.statement ?? t.req.title), `Derived: see ${t.req.id}`],
          refs: [t.req.id], tag: 'TO CONFIRM',
        })),
        ...passed.map(({ m, de }) => {
          const k = known.get(m.id);
          return {
            cells: [m.data.targetField, targetFormat(de), k?.target ? `${k.target} (to be confirmed by ${ROLE_IA})` : `Not defined; to be confirmed by ${ROLE_IA}`,
              k?.rule ? sentence(k.rule) : 'None stated', k ? k.where : 'Not stated in any specification'],
            refs: [m.id, ...(k?.sentenceId ? [k.sentenceId] : [])].filter((r) => !r.includes(':')), tag: 'TO CONFIRM', assumption: true,
          };
        }),
      ]);
      nameLastTable(b, `On ${gi} ${sys}`);
    }
  }

  const rules = maps.filter((m) => m.data?.rule);
  if (rules.length) {
    b.h('rules', 1, 'Mapping Rules');
    b.list('rules', rules.map((m) => {
      const req = g.get(m.data.rule!);
      const field = noField(m.data.targetField) ? m.data.sourceField : m.data.targetField;
      const text = req ? `${field} (${m.id}) follows ${req.id}: ${sentence(req.title)}` : `${field} (${m.id}): ${sentence(plainOpen(lowerFirst(m.data.rule!.trim())).replace(/\.+$/, ''))}`;
      return { text, nodes: req ? [m, req] : [m] };
    }));
  }
}
