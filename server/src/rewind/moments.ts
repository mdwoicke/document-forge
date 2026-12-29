// Project rewind: the stops of the slider. The audit trail is grouped into the things a person would remember (a stage
// run from start to finish, a batch of uploads, an approval, a sitting of edits), and each stop counts the items written
// since the one before it. Pure.
import type { NodeKind, StageId } from '../../../shared/types.ts';
import type { MomentKind, RewindMoment } from '../../../shared/rewind.ts';
import { STAGES } from '../db/defaults.ts';
import { live, type Life } from './asof.ts';
import { brokenRuns, NO_MODEL, type AuditRow, type RunRow } from './stages.ts';

export interface MomentInput {
  project: { name: string; createdAt: string; createdBy?: string; sample?: boolean };
  audit: AuditRow[]; runs: RunRow[]; lives: Life[]; name: (id: string) => string; now: string;
}
interface Draft { at: string; from: string; kind: MomentKind; title: string; lines: string[]; who?: string; stage?: StageId; batch?: string; n?: number; tally?: Map<string, number>; target?: string }

const ms = (iso: string) => Date.parse(iso);
const num = (n: number) => n.toLocaleString('en-US');
const some = (n: number, one: string, many: string) => `${num(n)} ${n === 1 ? one : many}`;
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const label = (s: string | undefined) => STAGES.find((x) => x.stage === s)?.label ?? 'A stage';
const stageId = (s: string | undefined) => STAGES.find((x) => x.stage === s)?.stage;
const file = (detail = '') => /^(.*?) \(version \d+,/.exec(detail)?.[1] ?? 'A document';
const ORDINAL = ['', 'first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth'];
const list = (xs: string[]) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);

/** What each stage drafts, one and many. */
const DRAFTS: Partial<Record<StageId, [string, string]>> = {
  understand: ['requirement', 'requirements'], quality: ['question or risk', 'questions and risks'], design: ['design item', 'design items'],
  backlog: ['backlog item', 'backlog items'], tests: ['test case', 'test cases'], documents: ['document section', 'document sections'],
};
/** What a person did, as "answered a question" and "answered 4 questions". */
const DEEDS: [RegExp, string, string][] = [
  [/^node\.create$/, 'added an item', 'added # items'], [/^node\.edit$/, 'changed an item', 'changed # items'],
  [/^node\.(remove|retire)$/, 'removed an item', 'removed items # times'], [/^node\.restore$/, 'put an item back', 'put items back # times'],
  [/^edge\./, 'changed a link', 'changed # links'], [/^question\.answer$/, 'answered a question', 'answered # questions'],
  [/^question\.accept$/, 'accepted a question as an assumption', 'accepted # questions as assumptions'],
  [/^question\.readdress$/, 'sent a question to another role', 'sent # questions to other roles'],
  [/^split\.story$/, 'split a story', 'split # stories'], [/^split\.merge$/, 'merged two stories', 'merged stories # times'], [/^split\.move$/, 'moved a story', 'moved # stories'],
  [/^flow\.edit$/, 'changed a flow', 'changed flows # times'], [/^defect\.raise$/, 'raised a defect', 'raised # defects'], [/^defect\.update$/, 'updated a defect', 'updated # defects'],
  [/^proposal\.accept$/, 'accepted a suggested update', 'accepted # suggested updates'], [/^decisions\.accept$/, 'accepted a decision', 'accepted # decisions'],
  [/^document\.edit$/, 'edited a document', 'edited documents # times'], [/^share\.reply-apply$/, 'took in a reply', 'took in # replies'],
];
/** One line for the rest of what is worth a stop. */
const OTHERS: Record<string, (a: AuditRow, who: string) => [MomentKind, string]> = {
  'intake.doc-delete': (_a, w) => ['upload', `A source document was deleted by ${w}`],
  'change.create': (_a, w) => ['change', `A change was opened by ${w}`],
  'change.close': (_a, w) => ['change', `A change was closed by ${w}`],
  'ripple.dismiss': (_a, w) => ['change', `A proposed update from a new version was dismissed by ${w}`],
  'documents.redraft-mark': () => ['change', 'Document sections were marked to be drafted again'],
  'documents.refresh': (a) => ['other', `${/^\d+ documents?/.exec(a.detail ?? '')?.[0] ?? 'Documents'} saved as new versions`],
  'results.run-delete': (_a, w) => ['results', `A test run was deleted by ${w}`],
  'jira.push': (a) => ['other', `Items were sent to Jira: ${a.detail ?? ''}`.replace(/: $/, '')],
  'jira.rollback': () => ['other', 'A push to Jira was undone'],
  'share.pack-create': (a) => ['other', (a.detail ?? 'A pack was prepared').replace(/^Prepared (.*?)\.?$/, (_m, x: string) => `${cap(x)} was prepared`)],
  'objectives.confirm': (_a, w) => ['other', `An objective was confirmed by ${w}`],
  'register.import': () => ['upload', 'A requirements register was brought in'],
};

const SECOND = 1000; const MINUTE = 60 * SECOND;
/** How long a pause may be before the next event of the same kind is a stop of its own. */
const PAUSE: Record<string, number> = { upload: 2 * MINUTE, results: 2 * MINUTE, edit: 10 * MINUTE };

function drafts(i: MomentInput): Draft[] {
  const out: Draft[] = [{ at: i.project.createdAt, from: i.project.createdAt, kind: 'other', title: i.project.sample ? 'The sample project was created' : 'The project was created', lines: [i.project.name], who: i.project.createdBy && i.name(i.project.createdBy) }];
  const last = () => out[out.length - 1];
  const push = (d: Draft) => { out.push(d); return d; };
  /** Joins the draft before it when that is the same batch and the pause was short. */
  const join = (batch: string, a: AuditRow, who: string): Draft | undefined => {
    const p = last();
    if (p.batch !== batch || ms(a.at) - ms(p.at) > PAUSE[batch.split(':')[0]]) return undefined;
    p.at = a.at; p.n = (p.n ?? 1) + 1;
    if (p.who && p.who !== who && !p.who.includes(who)) p.who = `${p.who} and ${who}`;
    return p;
  };
  const open = new Map<string, AuditRow>(); const ran = new Set<string>();
  const audit = [...i.audit, ...brokenRuns(i.audit, i.runs).map((r): AuditRow => ({ at: r.endedAt!, userId: '', userName: '', action: 'stage.run.failed', target: r.stage, detail: 'The server stopped while the stage was running, so the run did not finish.' }))]
    .sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));

  for (const a of audit) {
    const who = a.userId || a.userName ? i.name(a.userId) === a.userId ? i.name(a.userName) : i.name(a.userId) : '';
    const stage = stageId(a.target);
    const base = { at: a.at, from: a.at, ...(who ? { who } : {}) };
    const act = a.action;
    if (act === 'intake.upload') {
      const m = join('upload', a, who) ?? push({ ...base, kind: 'upload', stage: 'intake', batch: 'upload', title: '', lines: [], n: 1 });
      m.lines.push(file(a.detail)); m.target = a.target;
      m.title = m.n === 1 ? `${file(a.detail)} was uploaded` : `${m.n} source documents were uploaded`;
    } else if (act === 'sample.load' || act === 'project.create') { // the creation, or the end of the sample's uploads: already a stop
      if (last().batch === 'upload' && act === 'sample.load') last().at = a.at;
    } else if (act === 'intake.version') {
      const v = Number(/\(version (\d+)/.exec(a.detail ?? '')?.[1] ?? 2);
      push({ ...base, kind: 'upload', stage: 'intake', title: `A ${ORDINAL[v] ?? `${v}th`} version of a source document was uploaded`, lines: [file(a.detail), ...(/ripple \S+ proposed/.test(a.detail ?? '') ? ['The app worked out which items the new version affects.'] : [])], target: a.target });
    } else if (act === 'change.upload') {
      const p = last();
      const doc = (a.detail ?? '').split(' ')[0];
      if (p.kind === 'upload' && p.target === doc && ms(a.at) - ms(p.at) < 10 * SECOND) { p.kind = 'change'; p.at = a.at; p.batch = undefined; p.title = `${p.title.replace(/ was uploaded$/, '')} was added as a change`; } else push({ ...base, kind: 'change', title: `A document was added as a change by ${who}`, lines: [] });
    } else if (act === 'decisions.read') {
      const n = Number(/(\d+) new proposal/.exec(a.detail ?? '')?.[1] ?? 0);
      const said = `${some(n, 'decision', 'decisions')} found in a meeting, waiting for a person to accept or dismiss`;
      if (n && last().kind === 'upload' && ms(a.at) - ms(last().at) < 10 * SECOND) { last().lines.push(`${said}.`); last().at = a.at; } else if (n) push({ ...base, kind: 'other', title: said, lines: [] });
    } else if (act === 'ripple.approve') {
      const n = Number(/^(\d+)/.exec(a.detail ?? '')?.[1] ?? 0);
      push({ ...base, kind: 'change', title: `The new version was accepted: ${some(n, 'item', 'items')} marked out of date`, lines: ['The stages those items belong to have to be run and approved again.'] });
    } else if (act === 'stage.run.start' && stage) {
      open.set(stage, a);
    } else if ((act === 'stage.run' || act === 'stage.run.failed') && stage) {
      if (a.detail === NO_MODEL) continue;
      const start = open.get(stage); open.delete(stage);
      const n = (re: RegExp) => Number(re.exec(a.detail ?? '')?.[1] ?? 0);
      const [made, upd, gone, amber] = [n(/(\d+) created/), n(/(\d+) updated/), n(/(\d+) removed/), n(/(\d+) flagged/)];
      const starter = who || (start ? i.name(start.userId) : '');
      const m = push({ at: a.at, from: start?.at ?? a.at, ...(starter ? { who: starter } : {}), kind: 'run', stage, title: '', lines: [] });
      if (act === 'stage.run.failed') { m.title = `${label(stage)} did not finish`; m.lines = a.detail ? [a.detail] : []; continue; }
      const [one, many] = DRAFTS[stage] ?? ['item', 'items'];
      const bits = [made && `${some(made, one, many)} drafted`, upd && `${num(upd)} updated`, gone && `${num(gone)} removed`].filter(Boolean) as string[];
      m.title = `${label(stage)} ${ran.has(stage) ? 'ran again' : 'finished'}: ${bits.length ? bits.join(', ') : 'nothing needed to change'}`;
      if (amber) m.lines.push(`${some(amber, 'item is', 'items are')} marked as ${amber === 1 ? 'an assumption' : 'assumptions'}, for a person to confirm.`);
      ran.add(stage);
    } else if (act === 'stage.approve' && stage) {
      push({ ...base, kind: 'approval', stage, title: `${label(stage)} approved${who ? ` by ${who}` : ''}`, lines: a.detail ? [a.detail] : [] });
    } else if (act === 'stage.reopen' && stage) {
      push({ ...base, kind: 'approval', stage, title: `${label(stage)} reopened${who ? ` by ${who}` : ''}`, lines: [] });
    } else if (act === 'results.ingest' || act === 'results.manual') {
      const total = Number(/(\d+) (?:manual )?results/.exec(a.detail ?? '')?.[1] ?? 0);
      const m = join('results', a, who) ?? push({ ...base, kind: 'results', stage: 'progress', batch: 'results', title: '', lines: [], n: 1 });
      m.title = m.n === 1 ? `A test run was brought in: ${some(total, 'result', 'results')}` : `${m.n} test runs were brought in, the last with ${some(total, 'result', 'results')}`;
    } else if (act === 'plan.replan') {
      const d = /^(\d+) of (\d+) stories placed in (\d+) sprints?/.exec(a.detail ?? '');
      push({ ...base, kind: 'plan', stage: 'plan', title: d ? `Sprints planned: ${d[1] === d[2] ? `all ${num(+d[2])}` : `${num(+d[1])} of ${num(+d[2])}`} stories placed in ${some(+d[3], 'sprint', 'sprints')}` : 'The sprints were planned again', lines: [] });
    } else if (OTHERS[act]) {
      const [kind, title] = OTHERS[act](a, who);
      push({ ...base, kind, title, lines: [] });
    } else {
      const deed = DEEDS.findIndex(([re]) => re.test(act));
      if (deed < 0) continue;
      const m = join(`edit:${who}`, a, who) ?? push({ ...base, kind: 'edit', batch: `edit:${who}`, title: '', lines: [], n: 1, tally: new Map(), target: a.target });
      m.tally!.set(String(deed), (m.tally!.get(String(deed)) ?? 0) + 1);
      const said = [...m.tally!].map(([k, n]) => { const [, one, many] = DEEDS[Number(k)]; return n === 1 ? one : many.replace('#', num(n)); });
      m.title = `${who || 'Someone'} ${list(said)}${m.n === 1 && /^[A-Z]+-[\w.]+$/.test(a.target ?? '') ? ` (${a.target})` : ''}`;
    }
  }
  for (const [stage, a] of open) push({ at: a.at, from: a.at, who: i.name(a.userId), kind: 'run', stage: stage as StageId, title: `${label(stage)} was started`, lines: ['It had not finished when this was read.'] });
  return out.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
}

/** Adds a stop for items written with nothing in the trail beside them, and stretches a stop over writes just after it. */
function cover(ds: Draft[], lives: Life[]): Draft[] {
  const times = new Set<string>();
  for (const l of lives) { times.add(l.createdAt); for (const k of l.kept) times.add(k.at); if (l.endedAt) times.add(l.endedAt); }
  const extra: Draft[] = []; let j = 0;
  for (const t of [...times].sort()) {
    while (j < ds.length && ds[j].at < t) j++;
    const next = ds[j]; const prev = ds[j - 1];
    if (next && (t >= next.from || ms(next.from) - ms(t) <= 10 * SECOND)) continue;
    if (prev && ms(t) - ms(prev.at) <= 2 * SECOND) { prev.at = t; continue; }
    const e = extra[extra.length - 1];
    if (e && ms(t) - ms(e.at) <= 10 * SECOND && (!prev || prev.at < e.from)) e.at = t;
    else extra.push({ at: t, from: t, kind: 'edit', title: '', lines: [] });
  }
  return extra.length ? [...ds, ...extra].sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0)) : ds;
}

export function buildMoments(i: MomentInput): RewindMoment[] {
  const stops: Draft[] = [];
  for (const d of cover(drafts(i), i.lives)) {
    const p = stops[stops.length - 1];
    // two stops at the same instant could not be told apart in the address: one is kept, and the other becomes a line of it
    if (p && p.at >= d.at) { if (d.title) p.lines.push(`${d.title}.`); continue; }
    stops.push(d);
  }
  const out: RewindMoment[] = stops.map((d) => ({ at: d.at, from: d.from, kind: d.kind, title: d.title, lines: d.lines, ...(d.who ? { who: d.who } : {}), ...(d.stage ? { stage: d.stage } : {}), added: 0, changed: 0, removed: 0, addedKinds: {}, total: 0 }));
  const end = out[out.length - 1].at;
  out.push({ at: i.now > end ? i.now : new Date(ms(end) + 1).toISOString(), from: i.now, kind: 'now', title: 'Now', lines: [], added: 0, changed: 0, removed: 0, addedKinds: {}, total: 0 });

  /** The first stop that includes time t. */
  const stop = (t: string) => { let lo = 0; let hi = out.length - 1; while (lo < hi) { const m = (lo + hi) >> 1; if (out[m].at >= t) hi = m; else lo = m + 1; } return lo; };
  const delta = new Array<number>(out.length).fill(0);
  for (const l of i.lives) {
    const states = l.last ? [...l.kept.map((k) => k.item), l.last] : l.kept.map((k) => k.item);
    const first = stop(l.createdAt); let was = live(states[0]); const touched = new Set<number>();
    const add = (s: number, kind: NodeKind) => { out[s].added++; out[s].addedKinds[kind] = (out[s].addedKinds[kind] ?? 0) + 1; delta[s]++; };
    if (was) add(first, states[0].kind);
    for (let k = 1; k < states.length; k++) {
      const s = stop(l.kept[k - 1].at); const is = live(states[k]);
      if (is && !was) add(s, states[k].kind);
      else if (!is && was) { out[s].removed++; delta[s]--; } else if (is && s !== first) touched.add(s);
      was = is;
    }
    for (const s of touched) out[s].changed++;
    if (was && l.endedAt) { const s = stop(l.endedAt); out[s].removed++; delta[s]--; } else if (was && l.lastSeen) delta[stop(l.lastSeen)]--;
  }
  let total = 0;
  out.forEach((m, k) => {
    total += delta[k]; m.total = total;
    if (!m.title) m.title = m.added && !m.changed ? `${some(m.added, 'item was', 'items were')} added` : `${some(m.added + m.changed + m.removed, 'item was', 'items were')} changed`;
  });
  return out;
}
