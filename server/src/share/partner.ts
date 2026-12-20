// Partner pack: one party the solution exchanges data with (from the context diagram's party model). The interfaces
// with them (direction, what is exchanged, how, change), what we currently assume about each (to confirm or correct),
// and the questions addressed to them or raised by the requirements behind those interfaces, with answer spaces.
import type { ComponentData, GraphNode, InterfaceData, QuestionData, RequirementData } from '../../../shared/types.ts';
import type { PackHeader, PackItem } from '../../../shared/share.ts';
import type { Graph } from '../docs/graph.ts';
import type { DocBuilder } from '../docs/builder.ts';
import { plural } from '../docs/builder.ts';
import { questionImpact } from '../docs/renderers/plain.ts';
import { partyIndex } from '../docs/renderers/parties.ts';
import { contextModel, type ContextParty } from '../docs/renderers/context-diagram.ts';
import { byRef, Candidates, type Candidate, type PackSpec, clip, header, plain, questionRole, replyTable, whatNext } from './common.ts';
import { askable, questionItem, questionTable } from './questions.ts';
import { CONFIRM_CHOICES } from './assumptions.ts';

const ASSUMED = /\(assumption\)|\[\s*to be confirmed\s*\]|\bto be confirmed\b|\bassumed\b|\btbc\b/i;
const FIELDS: [keyof InterfaceData, string][] = [
  ['protocol', 'How it is sent'], ['format', 'Format'], ['frequency', 'When'], ['volume', 'Volume'], ['fileNamePattern', 'File name'],
  ['errorHandling', 'When something is wrong'], ['security', 'Security'],
];

/** The outside parties: every party the context model draws as an interface end, retired ones left out. */
export function partners(g: Graph): ContextParty[] {
  return (contextModel(g)?.parties ?? []).filter((p) => p.kind !== 'retired' && p.interfaces.length);
}

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Questions for a party: addressed to a role named after it, or raised by the requirements behind its interfaces. */
export function partnerQuestions(g: Graph, p: ContextParty): GraphNode<QuestionData>[] {
  const names = [p.name, ...p.aliases, ...(p.parent ? [p.parent] : [])].filter((n) => n.trim().length > 1);
  const named = (role: string) => names.some((n) => new RegExp(`^${esc(n)}\\b`, 'i').test(role));
  const ix = partyIndex(g);
  const behind = new Set(p.interfaces.flatMap((id) => g.in<RequirementData>(id, 'derives').filter((r) => r.kind === 'requirement').flatMap((r) => g.out(r.id, 'raises').map((q) => q.id))));
  return g.kind<QuestionData>('question').filter(askable).filter((q) => {
    const role = questionRole(q);
    return named(role) || ix.canonical(role).name === p.name || behind.has(q.id);
  });
}

/** What we assume about an interface: the fields marked as assumed or to be confirmed, and whether it is inferred. */
export function interfaceAssumptions(i: GraphNode<InterfaceData>): string {
  const parts = FIELDS.map(([k, label]) => [label, String(i.data?.[k] ?? '')] as const)
    .filter(([, v]) => v && ASSUMED.test(v)).map(([label, v]) => `${label}: ${clip(plain(v), 220)}`);
  if (i.assumption) parts.unshift('The source documents do not describe this exchange; the team inferred it.');
  return parts.length ? parts.join(' / ') : 'Nothing is marked as assumed. Please confirm the details in the interfaces table are right.';
}

export function interfaceItem(i: GraphNode<InterfaceData>): PackItem {
  return { ref: i.id, itemKind: 'assumption', nodeIds: [i.id], revs: [i.rev], prompt: `${plain(i.title)}: ${interfaceAssumptions(i)}` };
}

export function partnerCandidates(g: Graph): Candidate[] {
  const c = new Candidates();
  for (const p of partners(g)) {
    for (const id of p.interfaces) { const i = g.get<InterfaceData>(id); if (i) c.add('party', p.name, interfaceItem(i), false); }
    for (const q of partnerQuestions(g, p)) c.add('party', p.name, questionItem(q), questionImpact(g, q).blocking);
  }
  return c.list();
}

function changeOf(g: Graph, i: GraphNode<InterfaceData>): string {
  if (/\b(?:retir|decommission)/i.test(i.title)) return 'Being retired';
  // the components built from the same requirements, at either end of the interface
  const ix = partyIndex(g);
  const ends = new Set([ix.canonical(i.data?.source).name, ix.canonical(i.data?.target).name]);
  const reqs = g.in(i.id, 'derives').map((r) => r.id);
  const comps = [...new Map(reqs.flatMap((r) => g.out<ComponentData>(r, 'derives')).filter((c) => c.kind === 'component' && ends.has(ix.canonical(c.data?.system).name)).map((c) => [c.id, c])).values()];
  if (!comps.length) return 'Not stated';
  if (comps.every((c) => c.data?.changeType === 'retired')) return 'Being retired';
  if (comps.some((c) => c.data?.changeType === 'new')) return 'New';
  if (comps.some((c) => c.data?.changeType === 'changed')) return 'Changed';
  return 'No change';
}

function directionOf(g: Graph, party: string, i: GraphNode<InterfaceData>): string {
  const ix = partyIndex(g);
  const s = ix.canonical(i.data?.source).name, t = ix.canonical(i.data?.target).name;
  if (s === party) return `From ${party} to ${t}`;
  if (t === party) return `From ${s} to ${party}`;
  return i.data?.direction === 'inbound' ? 'Into the solution' : 'Out of the solution';
}

export function renderPartner(b: DocBuilder, g: Graph, spec: PackSpec, items: PackItem[]): PackHeader {
  const party = spec.audienceLabel;
  const ifItems = items.filter((i) => i.itemKind === 'assumption').sort(byRef);
  const qItems = items.filter((i) => i.itemKind === 'question').sort(byRef);
  b.h('intro', 1, `Our exchanges with ${party}`);
  b.p('intro', `${spec.projectName} exchanges data with ${party} through ${plural(ifItems.length, 'interface')}. This document sets out what we understand about each one and asks you to confirm or correct it${qItems.length ? `, and to answer ${plural(qItems.length, 'question')} about them` : ''}.`);
  if (ifItems.length) {
    b.h('interfaces', 2, 'The interfaces');
    b.table('interfaces', ['Ref', 'Interface', 'Direction', 'What is exchanged', 'How and when', 'Change in this project'], ifItems.map((it) => {
      const i = g.get<InterfaceData>(it.ref);
      if (!i || i.kind !== 'interface') return { cells: [it.ref, it.prompt.split(':')[0], '', '', '', ''] };
      return { cells: [i.id, plain(i.title), directionOf(g, party, i), clip(plain(i.data?.format ?? ''), 260), clip(plain([i.data?.protocol, i.data?.frequency].filter(Boolean).join('. ')), 260), changeOf(g, i)] };
    }));
    const t = b.blocks[b.blocks.length - 1];
    if (t.t === 'table') { t.wide = true; t.sheet = 'Interfaces'; }
    b.h('assumed', 2, 'What we currently assume');
    b.p('assumed', 'For each interface, tick Confirm if what we assume is right, or tick Correct and write what is right in the last column.');
    replyTable(b, 'assumed', ['Ref', 'Interface', 'What we currently assume', 'Confirm or correct', 'Correction'], ifItems.map((it) => {
      const i = g.get<InterfaceData>(it.ref);
      return i && i.kind === 'interface' ? [i.id, plain(i.title), interfaceAssumptions(i), '', ''] : [it.ref, it.prompt.split(':')[0], it.prompt.slice(it.prompt.indexOf(':') + 1).trim(), '', ''];
    }), { refColumn: 0, answerColumns: [4], choiceColumn: 3, choices: CONFIRM_CHOICES }, { wide: true, sheet: 'Assumptions' });
  }
  if (qItems.length) {
    b.h('questions', 2, 'Questions for you');
    b.p('questions', `These ${plural(qItems.length, 'question')} are addressed to ${party}, or come from the requirements behind the interfaces above.`);
    questionTable(b, g, 'questions', qItems);
  }
  whatNext(b, spec, 'Confirmed details are recorded as agreed, corrections replace what we assumed, and the interface specifications are brought up to date.');
  const blocking = qItems.filter((it) => { const q = g.get<QuestionData>(it.ref); return q?.kind === 'question' && questionImpact(g, q).blocking; }).length;
  return header(spec, `Interfaces with ${party}: what we need you to confirm`,
    `Please confirm or correct what we assume about the ${plural(ifItems.length, 'interface')} between ${spec.projectName} and ${party}${qItems.length ? `, and answer ${plural(qItems.length, 'question')}` : ''}.`,
    'tick Confirm or Correct for each interface, and answer each question',
    [{ label: 'Interfaces', value: String(ifItems.length) }, { label: 'Questions', value: String(qItems.length) }, ...(qItems.length ? [{ label: 'Blocking', value: String(blocking) }] : [])]);
}

