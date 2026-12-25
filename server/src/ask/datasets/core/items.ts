// Any item of any kind: counting, listing, full detail, edit history. And the requirement views built on them.
import type { AskBlock, AskDatum, AskTone } from '../../../../../shared/ask.ts';
import type { BacklogData, GraphNode, NodeKind, QuestionData, RequirementData, Sentence, TestData } from '../../../../../shared/types.ts';
import { capabilityOf, requirementsOf } from '../../../docs/graph.ts';
import { assumedValue, questionState, SOURCE_ANSWERER } from '../../../docs/signals.ts';
import { bars, clip, day, items, plural, ring, screenRef, table, tally, toneOf, words } from '../../lib.ts';
import type { Dataset } from '../../types.ts';
import { levelName } from './overview.ts';
import {
  KIND_MANY, KIND_ONE, LOOSE, STATUS_HELP, badStatus, bestHits, byId, countOf, dataWords, dataset, findDocs, findIds, inSectionNamed, itemOf, hasStatus, kindFilter, lineOf, limitOf, missingText, moscowWord, none, norm, personName, pick,
  priorityOf, quoteBlock, refsOf, route, rowsText, search, sentenceTag, tallyText, testState, typeWord, type Snap,
} from './snap.ts';

type Row = Record<string, any>;
/** Requirement id -> capability title, by the coverage map's own rule, so counts by capability agree everywhere. */
function capabilityTitles(s: Snap): Map<string, string> {
  const m = new Map<string, string>();
  for (const r of s.cov().rows) if (!r.group) for (const x of [...r.items.map((i) => i.reqId), ...r.outOfScope.map((i) => i.reqId)]) m.set(x, r.capabilityId ? `${r.capability} ${r.title}` : 'No capability');
  for (const r of s.cov().rows) if (r.group) for (const i of r.items) { const c = capabilityOf(s.g, s.g.get(i.reqId)! as GraphNode<RequirementData>); m.set(i.reqId, c ? `${(c.data as Row).number} ${c.title}` : 'No capability'); }
  return m;
}
export const RESULT_WORD: Record<string, string> = { passed: 'Passed', failed: 'Failed', blocked: 'Blocked', skipped: 'Skipped', flaky: 'Flaky', 'not-run': 'Not run' };
const yes = (v: unknown, y: string, n: string) => (v ? y : n);

const GROUPS = 'status, kind, confidence, origin, stage, assumption, human-edited, type, priority, level, state, role, likelihood, impact, severity, layer, result, automation, capability, system, change, work-type, direction, record, document, blocking, points';
/** How items are grouped for a count. Undefined when the field means nothing for this kind of item. */
function groupKey(s: Snap, by: string): ((n: GraphNode) => string | undefined) | undefined {
  const d = (n: GraphNode) => (n.data ?? {}) as Row; const w = (v: unknown) => (v === undefined || v === null || v === '' ? undefined : words(String(v)));
  switch (by) {
    case 'status': return (n) => words(n.status);
    case 'kind': return (n) => words(KIND_MANY[n.kind]);
    case 'confidence': return (n) => words(n.confidence);
    case 'origin': return (n) => ({ generated: 'Written by the app', human: 'Written by a person', imported: 'Imported', heuristic: 'Found by a rule' })[n.origin];
    case 'stage': return (n) => s.stages.find((x) => x.stage === n.stage)?.label ?? words(n.stage);
    case 'assumption': return (n) => yes(hasStatus(s, n, 'assumption'), 'Assumption', 'Supported by a source');
    case 'human-edited': case 'edited': return (n) => yes(n.humanEdited, 'Changed by hand', 'Not changed by hand');
    case 'type': return (n) => (n.kind === 'backlog' ? levelName(s, Number(d(n).level)) : d(n).type ? typeWord(String(d(n).type)) : w(d(n).raidType ?? d(n).dataType ?? d(n).docType));
    case 'priority': case 'moscow': return (n) => { const p = priorityOf(s.g, n); return moscowWord[p ?? ''] ?? w(p); };
    case 'level': return (n) => (n.kind === 'backlog' ? levelName(s, Number(d(n).level)) : d(n).level === undefined ? undefined : `Level ${d(n).level}`);
    case 'state': return (n) => (n.kind === 'question' ? ({ open: 'Open', assumed: 'Assumed, to confirm', answered: 'Answered' })[questionState(n as GraphNode<QuestionData>)] : w(d(n).state));
    case 'role': case 'owner': return (n) => w(n.kind === 'question' ? d(n).readdressedTo || d(n).addressedTo : d(n).owner);
    case 'likelihood': case 'probability': return (n) => w(d(n).probability);
    case 'impact': return (n) => w(d(n).impact);
    case 'severity': return (n) => w(d(n).severity ?? d(n).impact);
    case 'layer': return (n) => w(d(n).layer);
    case 'result': return (n) => (n.kind === 'test' ? RESULT_WORD[testState(s, n.id)] : undefined);
    case 'automation': { const plan = s.g.automationPlan?.(); return (n) => (n.kind === 'test' ? w(plan?.get(n.id)?.completeness ?? d(n).automation) : undefined); }
    case 'capability': { const m = capabilityTitles(s); return (n) => (n.kind === 'requirement' ? m.get(n.id) : m.get(n.kind === 'test' ? s.g.out(n.id, 'verifies')[0]?.id ?? '' : requirementsOf(s.g, n.id)[0]?.id ?? '') ?? (n.kind === 'backlog' || n.kind === 'test' ? 'No capability' : undefined)); }
    case 'system': return (n) => w(d(n).system ?? d(n).targetSystem ?? d(n).target);
    case 'change': return (n) => w(d(n).changeType ?? d(n).changeFromCurrent ?? d(n).change);
    case 'work-type': case 'worktype': return (n) => w(d(n).workType);
    case 'direction': return (n) => w(d(n).direction);
    case 'record': return (n) => w(d(n).record);
    case 'document': case 'source': return (n) => (n.citations.length ? s.docs.find((x) => x.doc.id === s.sentence(n.citations[0].sentenceId)?.docId)?.doc.name : undefined) ?? 'No source sentence';
    case 'blocking': return (n) => (n.kind === 'question' ? yes(d(n).blocking, 'Blocking', 'Not blocking') : undefined);
    case 'points': return (n) => (n.kind === 'backlog' && d(n).level === 3 ? (d(n).estimate ? plural(d(n).estimate.points, 'point') : 'No estimate') : undefined);
    default: return undefined;
  }
}
/** The groupings worth seeing first for a kind, when nobody named one. */
const DEFAULT_GROUPS: Partial<Record<NodeKind, string[]>> = {
  requirement: ['type', 'priority', 'status', 'confidence'], backlog: ['level', 'status'], test: ['type', 'priority', 'result'], risk: ['type', 'impact', 'likelihood'], question: ['state', 'role', 'blocking'],
  component: ['type', 'change', 'system'], interface: ['direction', 'system'], 'data-element': ['record', 'type'], mapping: ['change'], flow: ['state'], capability: ['level'], defect: ['severity', 'state'],
};
const ORDERED = ['Critical', 'High', 'Medium', 'Low', 'Must have', 'Should have', 'Could have', "Won't have"];
export function grouped(s: Snap, list: GraphNode[], by: string): AskDatum[] {
  const key = groupKey(s, by); if (!key) return [];
  const rows = tally(list, key).map((r) => ({ ...r, tone: by === 'confidence' ? ({ High: 'green', Medium: 'amber', Low: 'red' } as Record<string, AskTone>)[r.label] : by === 'status' || by === 'result' ? toneOf(r.label) : undefined })).map(({ tone, ...r }) => (tone ? { ...r, tone } : r));
  return rows.every((r) => ORDERED.includes(r.label) || r.label === 'Not set') ? rows.sort((a, b) => ORDERED.indexOf(a.label) - ORDERED.indexOf(b.label)) : rows;
}
export const ringOf = (s: Snap, list: GraphNode[], by: string, title: string, unit: string): AskBlock => ring(title, grouped(s, list, by), { value: String(list.length), label: unit });

/** Every filter an item listing takes. */
export function filterItems(s: Snap, p: { kind?: string; status?: string; q?: string; doc?: string; since?: string }) {
  const kf = kindFilter(p.kind); const notes: string[] = kf.bad ? [kf.bad] : [];
  let list = s.g.nodes.filter(kf.test); let what = kf.label;
  if (p.status) {
    list = list.filter((n) => hasStatus(s, n, p.status!)); what += ` that are ${norm(p.status).replace(/-/g, ' ')}`;
    if (!/^(removed|retired|deleted)$/.test(norm(p.status)) && badStatus(p.status)) notes.push(badStatus(p.status));
    if (/^(removed|retired|deleted)$/.test(norm(p.status))) notes.push('Removed items are left out here. The removed items dataset lists them.');
  }
  if (p.doc) { const ids = new Set(findDocs(s, p.doc).map((d) => d.doc.id)); if (!ids.size) notes.push(`No source document is called "${clip(p.doc, 80)}".`); list = list.filter((n) => n.citations.some((c) => ids.has(s.sentence(c.sentenceId)?.docId ?? ''))); what += ` drawn from ${clip(p.doc, 60)}`; }
  if (p.since && !Number.isNaN(Date.parse(p.since))) { const from = new Date(p.since).toISOString(); list = list.filter((n) => n.updatedAt >= from); what += ` changed since ${day(from)}`; }
  if (p.q) { const b = bestHits(search(list, p.q, (n) => s.hay(n)), p.q); list = b.hits.map((h) => h.item); if (b.loose) notes.push(LOOSE); what += ` about "${clip(p.q, 60)}"`; } else list = [...list].sort(byId);
  return { list, what, notes, kind: kf.kind };
}

/** What a kind-specific line adds after the title. */
export function gist(s: Snap, n: GraphNode): string {
  const d = n.data as Row;
  switch (n.kind) {
    case 'requirement': return [moscowWord[d.priority], words(String(d.type ?? '')).toLowerCase(), d.sourceRef && `source id ${d.sourceRef}`].filter(Boolean).join(', ');
    case 'backlog': return [levelName(s, Number(d.level)), d.estimate && plural(d.estimate.points, 'point')].filter(Boolean).join(', ');
    case 'test': return `${d.type}, ${d.priority} priority, ${RESULT_WORD[testState(s, n.id)].toLowerCase()}`;
    case 'risk': return `${d.raidType}, likelihood ${d.probability}, impact ${d.impact}`;
    case 'question': return `${questionState(n as GraphNode<QuestionData>)}, asked of ${d.readdressedTo || d.addressedTo || 'no role'}`;
    case 'component': return `${words(String(d.type)).toLowerCase()} in ${d.system}, ${d.changeType}`;
    case 'interface': return `${d.direction}, ${d.source} to ${d.target}`;
    case 'mapping': return `${d.sourceField} to ${d.targetField}`;
    case 'data-element': return [d.dataType, d.record].filter(Boolean).join(', ');
    case 'term': return clip(d.definition, 160);
    case 'defect': return `${d.severity}, ${d.state}`;
    default: return '';
  }
}

const HIDE = new Set(['quality', 'invest', 'answeredBy', 'readdressedBy', 'body', 'sectionKey', 'order', 'rank', 'gap', 'gapTopic', 'carried', 'question', 'level']);
/** An item's own fields as label and value, in plain words. No person's id or name is among them. */
export function fields(s: Snap, n: GraphNode): { label: string; value: string }[] {
  const d = (n.data ?? {}) as Row; const out: { label: string; value: string }[] = [];
  const put = (label: string, v: unknown) => { const t = v === undefined || v === null ? '' : String(v).trim(); if (t) out.push({ label, value: t }); };
  if (n.kind === 'question') {
    const q = n as GraphNode<QuestionData>; const st = questionState(q);
    put('Question', d.question); put('State', st === 'assumed' ? 'Accepted as an assumption, still to confirm' : words(st)); put('Why it matters', d.why); put('Blocking', d.blocking ? 'Yes' : 'No');
    put('Asked of', d.readdressedTo || d.addressedTo); if (d.readdressedTo) put('First asked of', d.addressedTo);
    if (st === 'answered') put(d.answeredBy === SOURCE_ANSWERER ? 'Answer, from the source documents' : 'Answer', d.answer); if (st === 'assumed') put('Assumed', assumedValue(q) ?? 'No value was written down'); if (d.answeredAt) put(st === 'assumed' ? 'Accepted on' : 'Answered on', day(d.answeredAt));
    return out;
  }
  if (n.kind === 'backlog') { put('Level', levelName(s, Number(d.level))); put('Priority', moscowWord[priorityOf(s.g, n) ?? '']); }
  if (n.kind === 'test') put('Latest result', RESULT_WORD[testState(s, n.id)]);
  for (const [k, v] of Object.entries(d)) {
    if (HIDE.has(k)) continue;
    const label = ({ statement: 'Statement', sourceRef: 'Source id', capabilityRef: 'Capability', pii: 'Personal data', raidType: 'Type', workType: 'Kind of work', effortDays: 'Effort in days', changeFromCurrent: 'Compared with today', changeType: 'Change', addressedTo: 'Asked of' } as Row)[k] ?? words(k.replace(/([A-Z])/g, ' $1').toLowerCase());
    if (k === 'priority') put(label, moscowWord[v as string] ?? words(String(v)));
    else if (k === 'estimate') { put('Points', (v as Row)?.points); put('Why that size', (v as Row)?.reasoning); }
    else if (k === 'acceptance') (v as BacklogData['acceptance']).forEach((a, i) => put(`Acceptance ${i + 1}`, `Given ${a.given}, when ${a.when}, then ${a.then}`));
    else if (k === 'steps' && n.kind === 'test') (v as TestData['steps']).forEach((x, i) => put(`Step ${i + 1}`, `${x.action} Expected: ${x.expected}`));
    else if (k === 'steps') put('Steps', (v as Row[]).map((x) => `${x.label} (${x.lane})`).join('; '));
    else if (k === 'position' && v) put(label, `${(v as Row).start} to ${(v as Row).end}`);
    else if (Array.isArray(v)) put(label, v.map((x) => (typeof x === 'object' ? JSON.stringify(x) : String(x))).join('; '));
    else if (typeof v === 'boolean') put(label, v ? 'Yes' : 'No');
    else if (typeof v !== 'object') put(label, /At$/.test(k) ? day(String(v)) : v);
  }
  if (n.kind === 'section') put('Text', ((d.body ?? []) as Row[]).map((b) => b.text ?? (b.items ?? []).map((i: Row) => i.text).join('; ')).filter(Boolean).join(' '));
  const issues = ((d.quality as RequirementData['quality'])?.issues ?? []);
  if (d.quality) put('Quality score', `${d.quality.overall} of 100${issues.length ? `. Points raised: ${issues.map((i) => i.note).join(' ')}` : ''}`);
  return out;
}
export const sourcesOf = (s: Snap, n: GraphNode): Sentence[] => n.citations.map((c) => s.sentence(c.sentenceId)).filter((x): x is Sentence => !!x);
const LINK_WORD: Record<string, [string, string]> = {
  derives: ['Leads to', 'Comes from'], parent: ['Contains', 'Part of'], implements: ['Built in', 'Built by'], verifies: ['Checks', 'Checked by'], tests: ['Tests', 'Tested by'],
  'depends-on': ['Depends on', 'Needed by'], raises: ['Raises', 'Raised by'], conflicts: ['Conflicts with', 'Conflicts with'], duplicates: ['Overlaps with', 'Overlaps with'], 'defect-of': ['Found by', 'Has defect'],
};
export function linksOf(s: Snap, id: string): { label: string; nodes: GraphNode[] }[] {
  const m = new Map<string, GraphNode[]>();
  for (const e of s.g.edges) if (e.from === id || e.to === id) { const out = e.from === id; const n = s.g.get(out ? e.to : e.from)!; const k = LINK_WORD[e.type][out ? 0 : 1]; const l = m.get(k) ?? m.set(k, []).get(k)!; if (!l.includes(n)) l.push(n); }
  return [...m].map(([label, nodes]) => ({ label, nodes: nodes.sort(byId) }));
}

export const ITEMS: Dataset[] = [
  dataset({
    id: 'items.count', title: 'Count items by a field',
    describe: `Counts items of one kind, split by a field, over all matching items. Params: kind = requirement, capability, backlog, epic, feature, story, component, test, risk, question, interface, data-element, mapping, flow, term, section, defect, or a type (functional, negative ...); groupBy = ${GROUPS}; plus the filters status (${STATUS_HELP}), q, doc, since. Without groupBy it returns the usual splits for the kind.`,
    run(s, p) {
      const { list, what, notes, kind } = filterItems(s, p); const by = norm(p.groupBy);
      let dims = by ? [by] : DEFAULT_GROUPS[kind!] ?? ['kind', 'status'];
      if (by && !groupKey(s, by)) { notes.push(`"${p.groupBy}" is not a field items can be grouped by. The fields are ${GROUPS}.`); dims = DEFAULT_GROUPS[kind!] ?? ['kind', 'status']; }
      const splits = dims.map((d) => ({ d, rows: grouped(s, list, d) })).filter((x) => x.rows.length);
      return {
        label: `Count of ${what} (${list.length})`, empty: !list.length,
        text: [`${list.length} live ${what}.`, ...notes, ...splits.map((x) => `By ${x.d.replace(/-/g, ' ')}: ${tallyText(x.rows.slice(0, 40))}${x.rows.length > 40 ? `; and ${x.rows.length - 40} more groups` : ''}`)].join('\n'),
        visuals: Object.fromEntries(list.length ? splits.map((x, i) => [i ? `by${words(x.d).replace(/\s/g, '')}` : 'main', bars(`${words(what)} by ${x.d.replace(/-/g, ' ')}`, x.rows.length > 20 ? [...x.rows.slice(0, 19), { label: `${x.rows.length - 19} other groups`, value: x.rows.slice(19).reduce((t, r) => t + r.value, 0), tone: 'neutral' as AskTone }] : x.rows, { keepOrder: true })]) : []),
      };
    },
  }),
  dataset({
    id: 'items.list', title: 'List items',
    describe: `Lists items with id, status, title and key fields. Pick it for "find requirements about X", "which are must-have", "which changed by hand", "which are stale". Params: kind (as items.count); status = ${STATUS_HELP}; q = topic words, best match first; doc = only items citing that source document; since = changed since a date; limit (default 30, max 80).`,
    run(s, p) {
      const { list, what, notes } = filterItems(s, p); const max = limitOf(p, 30, 80);
      return {
        label: `List of ${what} (${plural(list.length, 'item')})`, empty: !list.length,
        text: [`${plural(list.length, 'live item')} matched: ${what}.`, ...notes, rowsText(list.map((n) => lineOf(n, [gist(s, n), n.assumption && 'assumption', n.confidence === 'low' && 'low confidence', n.humanEdited && 'changed by hand', n.staleReason && `out of date: ${clip(n.staleReason, 140)}`].filter(Boolean).join(' | '))), max, 'items')].join('\n'),
        visuals: !list.length ? undefined : {
          list: items(list.map((n) => itemOf(n, clip(gist(s, n), 120) || undefined)), { max: Math.min(max, 20) }),
          table: table([{ key: 'id', label: 'Id', ids: true }, { key: 'title', label: 'Title' }, { key: 'about', label: 'About' }, { key: 'status', label: 'Status' }], list.map((n) => ({ id: n.id, title: clip(n.title, 170), about: clip(gist(s, n), 120), status: words(n.status) })), { max: Math.min(max, 40) }),
        },
        refs: refsOf(list),
      };
    },
  }),
  dataset({
    id: 'items.detail', title: 'Items in full',
    describe: 'Everything about given items: every field, status, confidence, what they link to in each direction, and the source sentences they came from, quoted. Pick it whenever an item id is named ("show REQ-012", "why is STO-031 there", "what is the answer to Q-007"). Params: ids (up to 6 shown in full).',
    run(s, p, env) {
      if (!p.ids?.length) return none('Items in full', 'No item id was given. Use items.list or search.everything to find ids first.');
      const { found, missing } = findIds(s, p.ids);
      const gone = missing.filter((id) => env.ctx.repo.node(s.pid, id.toUpperCase())?.status === 'retired');
      const notes = [gone.length ? `${gone.join(', ')} was removed from the project.` : '', missingText(missing.filter((x) => !gone.includes(x)))].filter(Boolean);
      if (!found.length) return none('Items in full', notes.join(' '));
      const shown = found.slice(0, 6); const each = Math.floor(13500 / shown.length);
      const block = (n: GraphNode) => {
        const src = sourcesOf(s, n); const own = fields(s, n).map((f) => `${f.label}: ${clip(f.value, 700)}`);
        return clipLines([`${n.id}, ${KIND_ONE[n.kind]}: ${n.title}`, `Status ${n.status}, confidence ${n.confidence}${n.assumption ? ', an assumption with no source sentence behind it' : ''}${n.humanEdited ? ', changed by hand' : ''}. Written ${day(n.createdAt)}, last changed ${day(n.updatedAt)}, revision ${n.rev}.${n.staleReason ? ` Out of date: ${n.staleReason}` : ''}`,
          ...src.slice(0, 5).map((x) => `Source: "${clip(x.text, 500)}" (${sentenceTag(s, x)})`), ...(src.length ? [] : ['It cites no source sentence.']),
          ...(n.kind === 'question' ? own : []), ...linksOf(s, n.id).map((l) => `${l.label}: ${l.nodes.slice(0, 14).map((x) => `${x.id} ${clip(x.title, 60)}`).join('; ')}${l.nodes.length > 14 ? `; and ${l.nodes.length - 14} more` : ''}`),
          ...(n.kind === 'question' ? [] : own)], each);
      };
      const first = shown[0]; const src = shown.flatMap((n) => sourcesOf(s, n)); const quotes = [...new Map(src.map((x) => [x.id, x])).values()].slice(0, 4);
      const near = linksOf(s, first.id);
      return {
        label: `Items in full (${shown.map((n) => n.id).join(', ')})`,
        text: [...notes, ...shown.map(block), found.length > 6 ? `Only the first 6 of ${found.length} items are shown.` : ''].filter(Boolean).join('\n\n'),
        visuals: pick({
          items: items(found.map((n) => itemOf(n, clip(gist(s, n), 120) || undefined)), { max: 12 }),
          fields: table([{ key: 'label', label: first.id }, { key: 'value', label: clip(first.title, 90) }], [{ label: 'Status', value: words(first.status) }, ...fields(s, first).map((f) => ({ label: f.label, value: clip(f.value, 400) }))], { max: 24 }),
          links: near.length > 0 && items(near.flatMap((l) => l.nodes.map((n) => itemOf(n, l.label))), { title: `What ${first.id} is linked to`, max: 20 }),
          ...Object.fromEntries(quotes.map((x, i) => [`quote${i + 1}`, quoteBlock(s, x)])),
        }),
        refs: refsOf(found),
      };
    },
  }),
  dataset({
    id: 'items.history', title: 'Edit history of items',
    describe: 'Every change made to given items: when, which fields changed, and the wording before and after. Pick it for "what changed on REQ-012" and "who edited REQ-012". Who made each change is only in the visual "history", never in this text. Params: ids (up to 5).',
    run(s, p, env) {
      if (!p.ids?.length) return none('Edit history', 'No item id was given.');
      const { found, missing } = findIds(s, p.ids); const rows: Record<string, string | number | null>[] = []; const out: string[] = [];
      for (const n of found.slice(0, 5)) {
        // rows from before this item was written belong to an earlier item that had the same id
        const hist = env.ctx.repo.nodeHistory(s.pid, n.id).filter((h) => h.rev < n.rev && h.at >= n.createdAt && (h.snapshot.createdAt ?? n.createdAt) >= n.createdAt).sort((a, b) => b.rev - a.rev);
        out.push(`${n.id} ${clip(n.title, 140)}: written ${day(n.createdAt)}, ${hist.length ? `changed ${plural(hist.length, 'time')}` : 'not changed since'}.`);
        let after: GraphNode = n;
        for (const h of hist.slice(0, 20)) {
          const changed = changes(h.snapshot, after);
          rows.push({ id: n.id, at: day(h.at), what: clip(changed.map((c) => c.label).join(', '), 120) || 'Saved with no visible change', by: personName(env, h.by) });
          out.push(`  ${day(h.at)}: ${changed.length ? changed.slice(0, 5).map((c) => `${c.label} from "${clip(c.from, 160)}" to "${clip(c.to, 160)}"`).join('; ') : 'saved with no visible change'}`);
          after = h.snapshot;
        }
      }
      return {
        label: `Edit history (${found.map((n) => n.id).slice(0, 5).join(', ') || 'no item found'})`, empty: !found.length, text: [missingText(missing), ...out].filter(Boolean).join('\n'),
        visuals: rows.length ? { history: table([{ key: 'id', label: 'Id', ids: true }, { key: 'at', label: 'Date' }, { key: 'what', label: 'What changed' }, { key: 'by', label: 'By' }], rows, { max: 40 }) } : {}, refs: refsOf(found),
      };
    },
  }),
  dataset({
    id: 'requirements.summary', title: 'Requirements at a glance',
    describe: 'All requirements split by type, priority (MoSCoW), status, confidence and source document, plus a chart of type against priority. Pick it for general questions about the requirements as a whole. Reads no params.',
    available: (s) => s.g.kind('requirement').length > 0,
    run(s) {
      const list = s.g.kind<RequirementData>('requirement'); const dims = ['type', 'priority', 'status', 'confidence', 'document', 'assumption'];
      const types = grouped(s, list, 'type').map((x) => x.label); const pri = ['must', 'should', 'could', 'wont'].filter((x) => list.some((n) => n.data.priority === x));
      const tones: Record<string, AskTone> = { must: 'teal', should: 'green', could: 'amber', wont: 'neutral' };
      return {
        label: `Requirements at a glance (${countOf(list.length, 'requirement')})`,
        text: [`${countOf(list.length, 'requirement')}.`, ...dims.map((d) => `By ${d}: ${tallyText(grouped(s, list, d))}`), `By type and priority: ${types.map((t) => `${t} ${pri.map((x) => `${moscowWord[x]} ${list.filter((n) => typeWord(n.data.type) === t && n.data.priority === x).length}`).join(', ')}`).join('; ')}`].join('\n'),
        visuals: {
          byType: bars('Requirements by type', grouped(s, list, 'type')), byPriority: ringOf(s, list, 'priority', 'Requirements by priority', 'requirements'), byStatus: ringOf(s, list, 'status', 'Requirements by status', 'requirements'),
          byConfidence: ringOf(s, list, 'confidence', 'Requirements by confidence', 'requirements'), byDocument: bars('Requirements by the document they came from', grouped(s, list, 'document')),
          typeByPriority: { type: 'stacked', title: 'Requirement types, split by priority', categories: types, series: pri.map((x) => ({ label: moscowWord[x], tone: tones[x], values: types.map((t) => list.filter((n) => typeWord(n.data.type) === t && n.data.priority === x).length) })) },
        },
        refs: [screenRef(s.key, 'understand', 'Understand')],
      };
    },
  }),
  dataset({
    id: 'requirements.byCapability', title: 'Requirements by capability',
    describe: 'Every capability with how many requirements it has, how many of those have stories and tests, and how many stories and tests that is. Pick it for "which capabilities have the most requirements" and "how many stories for X". Params: q = a capability name or number; limit (default 40, max 60).',
    available: (s) => s.g.kind('capability').length > 0,
    run(s, p) {
      let rows = s.cov().rows.filter((r) => r.requirements || r.outOfScope.length); let note = '';
      if (p.q) { const b = bestHits(search(rows, p.q, (r) => ({ head: ` ${`${r.capabilityId ?? ''} ${r.capability} ${r.title}`.toLowerCase().replace(/[^a-z0-9]+/g, ' ')} `, body: ' ' })), p.q); rows = b.hits.map((h) => h.item); note = b.loose ? LOOSE : ''; }
      const f = rows.map((r) => ({ r, name: `${r.capability} ${r.title}`.trim(), stories: new Set(r.items.flatMap((i) => i.stories)).size, tests: new Set(r.items.flatMap((i) => i.tests)).size })).sort((a, b) => b.r.requirements - a.r.requirements);
      const max = limitOf(p, 40, 60);
      if (!f.length) return none('Requirements by capability', 'No capability matches that.');
      return {
        label: `Requirements by capability (${plural(f.length, 'group')})`,
        text: ["Won't-have requirements are left out of the counts. Stated assumptions and obligations on other parties have their own rows. A story or test can serve more than one capability, so those columns must not be added up.", note,
          rowsText(f.map(({ r, name, stories, tests }) => `${r.capabilityId ? `${r.capabilityId} ` : ''}${name}: ${countOf(r.requirements, 'requirement')}, ${r.withStories} with a story, ${r.withTests} with a test; ${plural(stories, 'story', 'stories')}, ${plural(tests, 'test')}${f.length <= 4 ? `. Requirements: ${r.items.map((i) => i.reqId).join(', ')}. Stories: ${[...new Set(r.items.flatMap((i) => i.stories))].sort().slice(0, 60).join(', ')}` : ''}`), max, 'groups')].filter(Boolean).join('\n'),
        visuals: {
          bars: bars('Requirements in each capability', f.filter((x) => x.r.requirements).slice(0, 15).map(({ r, name }) => ({ label: clip(name, 60), value: r.requirements, ...(r.capabilityId ? { ref: r.capabilityId } : {}) }))),
          table: table([{ key: 'id', label: 'Id', ids: true }, { key: 'name', label: 'Capability' }, { key: 'n', label: 'Requirements', align: 'right' }, { key: 'st', label: 'With a story', align: 'right' }, { key: 'te', label: 'With a test', align: 'right' }],
            f.map(({ r }) => ({ id: r.capabilityId ?? null, name: clip(r.title, 90), n: r.requirements, st: r.withStories, te: r.withTests })), { max: Math.min(max, 40) }),
        },
        refs: refsOf(f.map((x) => s.g.get(x.r.capabilityId ?? '')).filter((n): n is GraphNode => !!n)),
      };
    },
  }),
  dataset({
    id: 'requirements.fromSource', title: 'Requirements by source section',
    describe: 'Which requirements came from which source document and section. Pick it for "which requirements came from the BRD" or "from section 3". Params: doc = document name or type (brd, frd ...); q = section words or number; limit (default 60 requirements, max 120).',
    available: (s) => s.docs.length > 0 && s.g.kind('requirement').length > 0,
    run(s, p) {
      const docs = findDocs(s, p.doc); if (!docs.length) return none('Requirements by source section', `No source document is called "${clip(p.doc, 80)}".`);
      const ids = new Set(docs.map((d) => d.doc.id)); const want = norm(p.q); const m = new Map<string, { doc: string; section: string; idx: number; nodes: GraphNode[] }>();
      for (const n of s.g.kind('requirement')) for (const x of sourcesOf(s, n)) {
        const section = x.sectionPath.join(' > ') || 'No heading'; if (!ids.has(x.docId) || (want && !inSectionNamed(x.sectionPath, p.q!))) continue;
        const key = `${x.docId}|${section}`; const row = m.get(key) ?? m.set(key, { doc: s.docs.find((d) => d.doc.id === x.docId)!.doc.name, section, idx: x.idx, nodes: [] }).get(key)!;
        if (!row.nodes.includes(n)) row.nodes.push(n);
      }
      const rows = [...m.values()].sort((a, b) => a.doc.localeCompare(b.doc) || a.idx - b.idx); const all = [...new Set(rows.flatMap((r) => r.nodes))]; const max = limitOf(p, 60, 120);
      if (!rows.length) return none('Requirements by source section', 'No requirement cites a sentence there.');
      return {
        label: `Requirements by source section (${countOf(all.length, 'requirement')})`,
        text: [`${countOf(all.length, 'requirement')} cite ${plural(rows.length, 'section')}. A requirement that cites two sections is listed under both.`, rowsText(rows.map((r) => `${r.doc}, ${clip(r.section, 140)}: ${r.nodes.length} (${r.nodes.slice(0, 25).map((n) => n.id).join(', ')}${r.nodes.length > 25 ? ', ...' : ''})`), 60, 'sections'),
          all.length <= 40 || p.limit ? rowsText(all.map((n) => lineOf(n)), max, 'requirements') : ''].filter(Boolean).join('\n'),
        visuals: { bySection: bars('Requirements by source section', [...rows].sort((a, b) => b.nodes.length - a.nodes.length).slice(0, 15).map((r) => ({ label: clip(r.section, 70), value: r.nodes.length, note: r.doc }))), list: items(all.map((n) => itemOf(n)), { max: 15 }) },
        refs: refsOf(all),
      };
    },
  }),
  dataset({
    id: 'requirements.conflicts', title: 'Requirements that conflict or overlap',
    describe: 'Pairs of requirements that say different things (conflicts) or nearly the same thing (overlaps), with why. Pick it for "which requirements conflict" and "which are duplicates". Params: status = conflicts | duplicates to show only those; ids = requirement ids; q = topic words; limit (default 20 pairs, max 60).',
    available: (s) => s.g.edges.some((e) => e.type === 'conflicts' || e.type === 'duplicates'),
    run(s, p) {
      const reqs = s.g.kind<RequirementData>('requirement'); const max = limitOf(p, 20, 60); const only = /^conflict/.test(norm(p.status)) ? 'conflicts' : /^(duplicate|overlap)/.test(norm(p.status)) ? 'duplicates' : '';
      const { found, missing } = findIds(s, p.ids); if (missing.length && !found.length) return none('Requirements that conflict or overlap', missingText(missing));
      const keep = new Set((found.length ? found : p.q ? bestHits(search(reqs, p.q, (n) => s.hay(n)), p.q).hits.map((h) => h.item) : reqs).map((n) => n.id));
      const pairs = (type: 'conflicts' | 'duplicates') => { const seen = new Set<string>(); return s.g.edges.filter((e) => e.type === type && (keep.has(e.from) || keep.has(e.to)) && !seen.has([e.from, e.to].sort().join()) && !!seen.add([e.from, e.to].sort().join())); };
      const con = only === 'duplicates' ? [] : pairs('conflicts'); const dup = only === 'conflicts' ? [] : pairs('duplicates');
      const draw = (l: typeof con, title: string) => l.length > 0 && table([{ key: 'a', label: 'Requirement', ids: true }, { key: 'at', label: 'Says' }, { key: 'b', label: 'And', ids: true }, { key: 'bt', label: 'Says' }, { key: 'note', label: 'Why' }], l.map((e) => ({ a: e.from, at: clip(s.g.get(e.from)!.title, 110), b: e.to, bt: clip(s.g.get(e.to)!.title, 110), note: clip(e.note, 160) || null })), { title, max: Math.min(max, 25) });
      const say = (l: typeof con, word: string) => rowsText(l.map((e) => `${e.from} ${word} ${e.to}${e.note ? `: ${clip(e.note, 200)}` : ''}`), max, 'pairs');
      return {
        label: `Requirements that conflict or overlap (${plural(con.length + dup.length, 'pair')})`, empty: !con.length && !dup.length,
        text: [missingText(missing), only !== 'duplicates' ? `${plural(con.length, 'pair')} of requirements ${con.length === 1 ? 'conflicts' : 'conflict'}.` : '', say(con, 'conflicts with'), only !== 'conflicts' ? `${plural(dup.length, 'pair')} of requirements ${dup.length === 1 ? 'overlaps' : 'overlap'}.` : '', say(dup, 'overlaps with')].filter(Boolean).join('\n'),
        visuals: pick({ conflicts: draw(con, 'Requirements that conflict'), overlaps: draw(dup, 'Requirements that overlap') }),
        refs: [...refsOf([...con, ...dup].map((e) => s.g.get(e.from)!)), { id: 'screen:quality', kind: 'screen', title: 'Quality gate', route: route(s, 'quality') }],
      };
    },
  }),
];

function clipLines(lines: string[], max: number): string {
  let out = '';
  for (const l of lines) { if (out.length + l.length + 1 > max) return `${out}(More fields were left out to keep this short.)`; out += `${l}\n`; }
  return out.trimEnd();
}
/** What differs between two versions of an item, field by field, in the words the detail view uses. */
function changes(before: GraphNode, after: GraphNode): { label: string; from: string; to: string }[] {
  const out: { label: string; from: string; to: string }[] = []; const text1 = (v: unknown) => (v === undefined || v === null || v === '' ? 'nothing' : typeof v === 'object' ? ('overall' in v ? `score ${(v as Row).overall}` : dataWords(v)) : /^\d{4}-\d\d-\d\dT/.test(String(v)) ? day(String(v)) : String(v));
  const cmp = (label: string, a: unknown, b: unknown) => { if (JSON.stringify(a) !== JSON.stringify(b)) out.push({ label, from: text1(a), to: text1(b) }); };
  cmp('Title', before.title, after.title); cmp('Status', before.status, after.status); cmp('Confidence', before.confidence, after.confidence); cmp('Assumption', before.assumption ? 'yes' : 'no', after.assumption ? 'yes' : 'no');
  const a = (before.data ?? {}) as Row; const b = (after.data ?? {}) as Row;
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) if (!/^(answeredBy|readdressedBy)$/.test(k)) cmp(words(k.replace(/([A-Z])/g, ' $1').toLowerCase()), a[k], b[k]);
  if (JSON.stringify((before.citations ?? []).map((c) => c.sentenceId)) !== JSON.stringify((after.citations ?? []).map((c) => c.sentenceId))) out.push({ label: 'Source sentences', from: plural(before.citations?.length ?? 0, 'sentence'), to: plural(after.citations?.length ?? 0, 'sentence') });
  return out;
}
