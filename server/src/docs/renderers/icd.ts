// Interface control document: one section per interface, with the fields it carries read from the layout it sends.
import type { GraphNode, InterfaceData, RequirementData } from '../../../../shared/types.ts';
import type { Graph } from '../graph.ts';
import type { DocBuilder } from '../builder.ts';
import { cap, plural, listText } from '../builder.ts';
import { PRODUCED_BY, purpose, requirementsTable, questionsFor, label, elementLayoutTable, nameLastTable } from './common.ts';
import {
  interfaceFields, layoutCovers, coverValue, similarity, isOpen, hasOpenPart, recordShort,
  type InterfaceFields, type LayoutCover, elementFills,
} from '../uploads.ts';
import { addContextDiagram } from './context-diagram.ts';

/** Who confirms each attribute when the project data does not hold it. */
const ROLE: Record<string, string> = {
  Direction: 'the Integration Architect', Source: 'the Integration Architect', Target: 'the Integration Architect',
  Protocol: 'the Integration Architect', Format: 'the Integration Architect', 'File name pattern': 'the Integration Architect',
  Frequency: 'the Business Analyst', Volume: 'the Business Analyst', Security: 'Information Security',
  Acknowledgement: 'the Integration Architect', 'Error handling': 'the Integration Architect', Version: 'the Integration Architect',
};

interface Attr { name: string; value: string; from: string; open: boolean }

const MARK = /\[(to be confirmed|tbc|tbd)\]/gi;
const PROTOCOL = /\b(HTTPS|HTTP|SFTP|FTPS|FTP|AS2|MQ|SOAP|REST|Kafka|e-?mail)\b/i;

function clean(v: string): string {
  let out = v.replace(MARK, 'to be confirmed').replace(/^to be confirmed[;:,]?\s*/i, '').trim();
  // a value that started "[to be confirmed] (agreed separately with X); ..." keeps the aside as plain words
  const aside = /^\(([^()]+)\)\s*/.exec(out);
  if (aside) out = `${aside[1].charAt(0).toUpperCase()}${aside[1].slice(1)}${out.slice(aside[0].length).replace(/^(?=[^;,.])/, ' ')}`.trim();
  return out;
}

/**
 * Fields named by an interface's requirements when no layout was supplied: "the number of detail records received,
 * accepted, rejected and held in suspense" names four counts. Deterministic; nothing is invented beyond the names.
 */
export function fieldsFromRequirements(reqs: GraphNode<RequirementData>[]): { name: string; holds: string; req: string }[] {
  const out: { name: string; holds: string; req: string }[] = [];
  for (const r of reqs) {
    const text = (r.data?.statement ?? r.title).replace(/\s+/g, ' ');
    const m = /\b(number|count|total)s? of ((?:[a-z-]+ ){0,3}?[a-z-]+s) ([a-z-]+(?:, [a-z- ]+?)+,? and [a-z- ]+?)(?=[.;,]|$| (?:in|on|for|by|to|within) the\b)/i.exec(text);
    if (!m) continue;
    const noun = m[2].trim();
    for (const item of m[3].split(/,\s*(?:and\s+)?|\s+and\s+/).map((x) => x.trim()).filter(Boolean)) {
      const name = `${noun.charAt(0).toUpperCase()}${noun.slice(1)} ${item}`;
      if (!out.some((o) => o.name.toLowerCase() === name.toLowerCase())) out.push({ name, holds: `The ${m[1].toLowerCase()} of ${noun} ${item}`, req: r.id });
    }
  }
  return out;
}

/** The cover-sheet format clause that best fits this interface ("nightly snapshot as JSON Lines file"). */
function coverClause(cover: LayoutCover, i: GraphNode<InterfaceData>): { text: string; sentenceId: string } | undefined {
  const fmt = coverValue(cover, /^(format|file format|message format|structure|layout type)$/i);
  if (!fmt) return undefined;
  const clauses = fmt.value.split(/;\s*/).map((c) => c.trim()).filter(Boolean);
  if (clauses.length === 1) return { text: clauses[0], sentenceId: fmt.sentenceId };
  const x = i.data ?? ({} as InterfaceData);
  const text = [i.title, x.format, x.frequency, x.protocol].join(' ');
  const scored = clauses.map((c) => ({ c, s: similarity(c, text) })).sort((a, b) => b.s - a.s);
  if (!scored[0] || scored[0].s <= 0 || (scored[1] && scored[1].s === scored[0].s)) return undefined;
  return { text: scored[0].c, sentenceId: fmt.sentenceId };
}

function acknowledgement(g: Graph, i: GraphNode<InterfaceData>, reqs: GraphNode<RequirementData>[]): { value: string; from: string } | undefined {
  const x = i.data ?? ({} as InterfaceData);
  const ack = /acknowledg/i;
  const back = g.kind<InterfaceData>('interface').find((o) => o.id !== i.id && o.data?.source === x.target && o.data?.target === x.source && ack.test(`${o.title} ${o.data?.format ?? ''}`));
  if (back) return { value: `Acknowledged by ${back.id} ${back.title}.`, from: `Interface ${back.id}` };
  const r = reqs.find((q) => ack.test(q.data?.statement ?? ''));
  if (r) return { value: `${clean(r.data.statement)} (${r.id})`, from: `Requirement ${r.id}` };
  for (const t of [x.errorHandling, x.format]) {
    const part = (t ?? '').split(/(?<=[.;])\s+/).find((p) => ack.test(p));
    if (part) return { value: clean(part), from: 'This interface' };
  }
  return undefined;
}

function attributes(g: Graph, i: GraphNode<InterfaceData>, f: InterfaceFields, covers: LayoutCover[], reqs: GraphNode<RequirementData>[]): Attr[] {
  const x = i.data ?? ({} as InterfaceData);
  const mine = covers.filter((c) => f.layouts.some((l) => l.versionIds.includes(c.versionId)));
  const clause = mine.map((c) => ({ c, cl: coverClause(c, i) })).find((m) => m.cl);
  const coverFrom = (c: LayoutCover) => `Layout cover sheet (${c.file})`;
  const out: Attr[] = [];
  const add = (name: string, v: string | undefined, from = 'Design') => {
    const open = hasOpenPart(v);
    out.push({ name, value: isOpen(v) ? '' : clean(v ?? ''), from: isOpen(v) ? '' : from, open });
  };
  add('Direction', cap(x.direction ?? ''));
  add('Source', x.source);
  add('Target', x.target);

  let protocol = x.protocol;
  let protoFrom = 'Design';
  if (isOpen(protocol) && clause) {
    const m = PROTOCOL.exec(clause.cl!.text);
    if (m) { protocol = m[1].toUpperCase(); protoFrom = coverFrom(clause.c); }
  }
  add('Protocol', protocol, protoFrom);

  let format = x.format;
  let fmtFrom = 'Design';
  if (hasOpenPart(format) && clause) {
    const rest = isOpen(format) ? '' : clean(format ?? '');
    format = rest ? `${cap(clause.cl!.text)}; ${rest}` : cap(clause.cl!.text);
    fmtFrom = coverFrom(clause.c);
  }
  add('Format', format, fmtFrom);

  const notFile = /\b(api|https?|call|alert|e-?mail|message|event)\b/i.test(`${protocol ?? ''} ${i.title}`) && !/\bfile\b/i.test(`${i.title} ${format ?? ''}`);
  if (x.fileNamePattern === undefined && notFile) out.push({ name: 'File name pattern', value: 'Not applicable: not a file transfer', from: 'Derived from the protocol', open: false });
  else add('File name pattern', x.fileNamePattern);
  add('Frequency', x.frequency);
  add('Volume', x.volume);
  add('Security', x.security);
  const ack = acknowledgement(g, i, reqs);
  if (ack) out.push({ name: 'Acknowledgement', value: ack.value, from: ack.from, open: false });
  else add('Acknowledgement', undefined);
  add('Error handling', x.errorHandling);
  const ver = mine.map((c) => ({ c, v: coverValue(c, /^(version|layout version|document version|revision)$/i) })).find((m) => m.v);
  // a layout version field with one literal value ("Layout Version", allowed value 0200) states the version too
  const verField = f.layouts.flatMap((l) => l.records.flatMap((r) => r.des))
    .find((d) => /\bversion\b/i.test(d.data?.name ?? '') && (d.data?.allowedValues?.length === 1) && /^[\w.]+$/.test(d.data.allowedValues[0].trim()));
  if (ver) out.push({ name: 'Version', value: `Layout version ${ver.v!.value}`, from: coverFrom(ver.c), open: false });
  else if (verField) out.push({ name: 'Version', value: `Layout version ${verField.data.allowedValues![0].trim()}`, from: `${verField.data.name} field (${verField.id})`, open: false });
  else add('Version', undefined);
  return out;
}

export function render(b: DocBuilder, g: Graph): void {
  const ifs = g.kind<InterfaceData>('interface');
  const fill = elementFills(g);
  purpose(b, `This interface control document defines each data exchange of ${g.project.name}: who sends and receives, how, in what format and on what schedule, how it is secured, how receipt is acknowledged, how errors are handled and which fields it carries.`);

  if (!ifs.length) {
    b.h('interfaces', 1, 'Interfaces');
    b.missing('interfaces', 'No interfaces have been identified yet.', PRODUCED_BY.interface);
    return;
  }

  const fields = interfaceFields(g);
  const covers = layoutCovers(g);
  const prepared = ifs.map((i) => {
    const reqs = g.in<RequirementData>(i.id, 'derives').filter((n) => n.kind === 'requirement');
    const f = fields.get(i.id)!;
    return { i, reqs, f, attrs: attributes(g, i, f, covers, reqs) };
  });

  // the same context picture as the technical specification and the high-level design
  b.h('context', 1, 'Context');
  if (!addContextDiagram(b, g, 'context', (t) => t.replace('The interface table lists each interface in full.', 'The table that follows lists them, and a section per interface gives the detail.'))) {
    b.p('context-none', 'The interfaces do not name a sending and a receiving party yet, so no context diagram can be drawn.', { nodes: ifs });
  }

  b.h('summary', 1, 'Interfaces at a Glance');
  b.table('summary', ['ID', 'Interface', 'Direction', 'From', 'To', 'Fields', 'Open items'], prepared.map(({ i, f, attrs }) => {
    const n = f.layouts.reduce((s, l) => s + l.records.reduce((t, r) => t + r.des.length, 0), 0);
    const open = attrs.filter((a) => a.open).length + (n ? 0 : 1);
    return { cells: [i.id, i.title, cap(i.data?.direction ?? ''), i.data?.source, i.data?.target, n ? String(n) : 'None supplied', open ? String(open) : 'None'], nodes: [i], tag: open ? 'TO CONFIRM' : undefined };
  }));
  nameLastTable(b, 'Summary');

  for (const { i, reqs, f, attrs } of prepared) {
    // the heading is followed directly by its table so they stay together on the page
    b.h(`if:${i.id}`, 1, label(i));
    b.table(`if:${i.id}`, ['Attribute', 'Value', 'Where it comes from'], attrs.map((a) => ({
      cells: [a.name, a.open ? (a.value ? `${a.value} (part to be confirmed by ${ROLE[a.name]})` : `To be confirmed by ${ROLE[a.name]}`) : a.value, a.open ? 'Open item' : a.from],
      assumption: i.assumption || undefined, tag: a.open ? 'TO CONFIRM' : undefined,
    })));
    nameLastTable(b, `${i.id} attributes`);
    const open = attrs.filter((a) => a.open);
    if (open.length) {
      const byRole = new Map<string, string[]>();
      for (const a of open) (byRole.get(ROLE[a.name]) ?? byRole.set(ROLE[a.name], []).get(ROLE[a.name])!).push(a.name.toLowerCase());
      b.callout(`if:${i.id}:open`, 'question', `To be confirmed for ${i.id}: ${[...byRole].map(([role, names]) => `${listText(names)} by ${role}`).join('; ')}.`, [i.id]);
    }

    b.h(`if:${i.id}:des`, 2, 'Fields');
    if (f.layouts.length) {
      const n = f.layouts.reduce((s, l) => s + l.records.reduce((t, r) => t + r.des.length, 0), 0);
      b.p(`if:${i.id}:des-basis`, `${i.id} carries ${plural(n, 'field')} in ${plural(f.layouts.reduce((s, l) => s + l.records.length, 0), 'record')}. ${f.basis}`, { nodes: [i] });
      if (f.sharedWith.length) b.callout(`if:${i.id}:shared`, 'question', `The same layout is also linked to ${listText(f.sharedWith)}. To be confirmed by the Integration Architect: which of these records ${i.id} carries.`, [i.id]);
      for (const l of f.layouts) for (const r of l.records) {
        b.h(`if:${i.id}:rec:${r.name}`, 3, r.name === 'General' ? 'Fields' : `${r.name} record`);
        elementLayoutTable(b, `if:${i.id}:rec:${r.name}`, r.des, `${i.id} ${recordShort(r.name)}`, fill);
      }
    } else {
      const named = fieldsFromRequirements(reqs);
      if (named.length) {
        b.p(`if:${i.id}:des-named`, `No layout was supplied for ${i.id}. Its requirements name the ${plural(named.length, 'field')} below; type, length and format are not stated.`, { nodes: [i] });
        b.table(`if:${i.id}:des-named`, ['Field', 'What it holds', 'Type and length', 'Named by'], named.map((f) => ({
          cells: [f.name, f.holds, 'To be confirmed by the Integration Architect', f.req], refs: [f.req], tag: 'TO CONFIRM',
        })));
        nameLastTable(b, `${i.id} fields`);
        b.callout(`if:${i.id}:des-open`, 'question', `To be confirmed by the Integration Architect: the full field list of ${i.id}, with type, length and format of each field.`, [i.id]);
      } else {
        b.callout(`if:${i.id}:des-none`, 'question', `No field list was supplied for this interface. To be confirmed by the Integration Architect: the fields ${i.id} carries, with type, length and format.`, [i.id]);
      }
    }

    b.h(`if:${i.id}:reqs`, 2, 'Requirements');
    if (reqs.length) { requirementsTable(b, `if:${i.id}:reqs`, reqs); nameLastTable(b, `${i.id} requirements`); }
    else b.p(`if:${i.id}:reqs-none`, `No requirement is linked to ${i.id} yet.`, { nodes: [i] });

    b.questions(`if:${i.id}:q`, questionsFor(g, reqs.map((r) => r.id)));
  }
}
