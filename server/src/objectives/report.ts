// The whole Objectives report of a project: what was found, what people decided, and the figures. Requirement-level
// state (stories, tests, tested, accepted) comes from buildLinks and is not worked out again here; the only thing
// added is "built", from the Jira statuses on record. No writes, no model.
import type { Ctx } from '../context.ts';
import type { Evidence, LinkRequirement, TraceLinks } from '../../../shared/tracelinks.ts';
import { DEFINITIONS } from '../../../shared/objectives.ts';
import type {
  BuildState, DecisionMark, Figure, JiraRead, Objective, ObjectiveLink, ObjectiveRequirement, ObjectivesReport, ObjectiveSource, OpenGroup, UntiedRequirement,
} from '../../../shared/objectives.ts';
import { mentions } from '../export/common.ts';
import { buildLinks } from '../tracelinks/links.ts';
import { findObjectives, isRef, objectiveDocs, wordingHash, type FoundObjective } from './find.ts';
import { MAX_PER_OBJECTIVE, suggestLinks, type Suggestion } from './suggest.ts';
import { linkRows, objectiveRows, statusRows, type LinkRow, type ObjectiveRow, type StatusRow } from './store.ts';

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export const EVIDENCE_TEXT: Record<Evidence, string> = {
  real: 'Tested and accepted count real test results only.',
  'reference-only': "Only the sample's reference run exists. It is not counted, so nothing here shows as tested or accepted.",
  none: 'There are no test results yet, so nothing here shows as tested or accepted.',
};
export const NO_TEST_DATA: Record<'reference-only' | 'none', string> = {
  'reference-only': "Only the sample's reference run exists; it is not counted.",
  none: 'No test results yet.',
};
/** The dashboard counts a posted result for a test with no runnable script as real; every document leaves it out, so it proves nothing here. */
export const NOT_COUNTED_TEXT = 'Test results were posted, but only reference results or results for tests with no script that can run yet. They are not counted, so nothing here shows as tested or accepted.';
const NOT_COUNTED = 'The posted results are not counted: they are reference results, or their tests have no script that can run yet.';

// ---------- built ----------

type Cause = 'no-story' | 'no-issue' | 'no-status';
interface Built { state: BuildState; why: string; cause?: Cause }
type StoryRef = { id: string; jiraKey?: string };

/** Not built when any story has a status on record that is not Done; built when every story is Done; else no data. */
export function builtOf(stories: StoryRef[], statusOf: (s: StoryRef) => StatusRow | undefined): Built {
  if (!stories.length) return { state: 'no-data', why: 'No story yet', cause: 'no-story' };
  const st = stories.map((s) => ({ s, r: statusOf(s) }));
  const open = st.filter((x) => x.r?.category && x.r.category !== 'done');
  if (open.length) return { state: 'no', why: `Not done in Jira: ${open.map((x) => `${x.s.id} (${x.r!.statusName ?? (x.r!.category === 'new' ? 'to do' : 'in progress')})`).join(', ')}` };
  if (st.every((x) => x.r?.category === 'done')) return { state: 'yes', why: stories.length === 1 ? 'Its story is done in Jira' : `All ${stories.length} stories are done in Jira` };
  const noIssue = st.filter((x) => !x.s.jiraKey).map((x) => x.s.id);
  if (noIssue.length) return { state: 'no-data', why: `No Jira issue for ${noIssue.join(', ')}`, cause: 'no-issue' };
  return { state: 'no-data', why: `No status on record for ${st.filter((x) => !x.r?.category).map((x) => x.s.id).join(', ')}`, cause: 'no-status' };
}

// ---------- figures ----------

export type Row = ObjectiveRequirement & { cause?: Cause };
const ids = (rows: Row[]) => rows.map((r) => r.id);
const CAUSE_TEXT: Record<Cause, string> = { 'no-story': 'no story yet', 'no-issue': 'a story that has no Jira issue', 'no-status': 'a story with no status on record' };

/** The four figures over the requirements of one objective. Call it only with at least one requirement. */
export function figuresOf(rows: Row[], evidence: Evidence, jiraReadAt?: string, postedOnly = false): Figure[] {
  const total = rows.length;
  const unproven = evidence === 'real' ? '' : postedOnly ? NOT_COUNTED : NO_TEST_DATA[evidence];
  const none = { total, yes: [] as string[], no: [] as string[], noData: [] as string[], noUat: [] as string[] };
  const parts = (...p: (string | false)[]) => p.filter(Boolean).join(', ');

  const backlog = rows.filter((r) => r.stories.length);
  const out: Figure[] = [{
    ...none, key: 'backlog', label: 'In the backlog', yes: ids(backlog), no: ids(rows.filter((r) => !r.stories.length)), known: true,
    text: parts(`${backlog.length} of ${total} in the backlog`, backlog.length < total && `${total - backlog.length} with no story`),
  }];

  const built = rows.filter((r) => r.built === 'yes'), notBuilt = rows.filter((r) => r.built === 'no'), unread = rows.filter((r) => r.built === 'no-data');
  const why = (Object.keys(CAUSE_TEXT) as Cause[]).flatMap((c) => { const k = unread.filter((r) => r.cause === c).length; return k ? [`${k} with ${CAUSE_TEXT[c]}`] : []; }).join(', ');
  if (unread.length === total) {
    out.push({ ...none, key: 'built', label: 'Built', noData: ids(rows), known: false, text: 'No data', reason: jiraReadAt ? `Jira was read, but it says nothing about these requirements: ${why}.` : 'Build status has not been read from Jira.' });
  } else {
    out.push({
      ...none, key: 'built', label: 'Built', yes: ids(built), no: ids(notBuilt), noData: ids(unread), known: true,
      text: parts(`${built.length} of ${total} built`, notBuilt.length > 0 && `${notBuilt.length} not built`, unread.length > 0 && `${unread.length} no data`),
      ...(unread.length ? { reason: `No data: ${why}.` } : {}),
    });
  }

  // each part comes from the requirement's own `tested` or `accepted`, so the figure and the lists behind it always agree
  const tested = rows.filter((r) => r.tested === 'yes'), notTested = rows.filter((r) => r.tested === 'no'), unrun = rows.filter((r) => r.tested === 'no-data');
  const noTests = unrun.filter((r) => !r.tests.length).length;
  if (unrun.length === total) {
    const reason = unproven ? unproven : noTests === total ? 'None of these requirements has a test yet.' : 'No real result yet for the tests of these requirements.';
    out.push({ ...none, key: 'tested', label: 'Tested', noData: ids(rows), known: false, text: 'No data', reason });
  } else {
    const cause = parts(unrun.length > noTests && `${unrun.length - noTests} with no real result yet`, noTests > 0 && `${noTests} with no test yet`);
    out.push({
      ...none, key: 'tested', label: 'Tested', yes: ids(tested), no: ids(notTested), noData: ids(unrun), known: true,
      text: parts(`${tested.length} of ${total} tested`, notTested.length > 0 && `${notTested.length} not yet`, unrun.length > 0 && `${unrun.length} no data`),
      ...(cause ? { reason: `No data: ${cause}.` } : {}),
    });
  }

  const ok = rows.filter((r) => r.accepted === 'yes'), notYet = rows.filter((r) => r.accepted === 'no');
  const uatUnrun = rows.filter((r) => r.accepted === 'no-data'), noUat = rows.filter((r) => r.accepted === 'no-uat-test');
  const sets = { ...none, key: 'accepted' as const, label: 'Accepted', yes: ids(ok), no: ids(notYet), noData: ids(uatUnrun), noUat: ids(noUat) };
  if (ok.length + notYet.length) {
    out.push({
      ...sets, known: true,
      text: parts(`${ok.length} of ${total} accepted`, notYet.length > 0 && `${notYet.length} not yet`, uatUnrun.length > 0 && `${uatUnrun.length} no data`, noUat.length > 0 && `${noUat.length} with no acceptance test`),
      ...(uatUnrun.length ? { reason: `No data: ${uatUnrun.length} with no real result yet for an acceptance test.` } : {}),
    });
  } else {
    const missing = noUat.length ? ` ${noUat.length} of ${total} ${noUat.length === 1 ? 'has' : 'have'} no acceptance test.` : '';
    const reason = unproven ? `${unproven}${missing}`
      : noUat.length === total ? (total === 1 ? 'The requirement has no acceptance test.' : `None of the ${total} requirements has an acceptance test.`)
        : `No acceptance test of these requirements has a real result yet.${missing}`;
    out.push({ ...sets, known: false, text: 'No data', reason });
  }
  return out;
}

/** What is still open. One requirement can be in several lists. */
export function openOf(rows: Row[]): OpenGroup[] {
  const group = (key: OpenGroup['key'], label: string, hit: (r: Row) => boolean, note: (r: Row) => string): OpenGroup => ({ key, label, items: rows.filter(hit).map((r) => ({ id: r.id, note: note(r) })) });
  const trace = (...keys: string[]) => (r: Row) => keys.includes(r.trace.key);
  return [
    group('no-story', 'No story yet', (r) => !r.stories.length, () => 'No story builds it yet.'),
    group('no-test', 'No test yet', (r) => !r.tests.length, () => 'No test case verifies it yet.'),
    group('failing', 'Failing or flaky test', trace('failing', 'flaky'), (r) => r.trace.label),
    group('not-run', 'Tests not run in a real run', trace('not-run'), (r) => r.trace.label),
    group('not-proven', 'Run, but not proven', trace('unconfirmed', 'not-testable'), (r) => r.trace.label),
    group('unsettled', 'Rests on an open question or conflict', (r) => !!r.unsettled, (r) => r.unsettled!),
    group('not-built', 'Not built', (r) => r.built === 'no', (r) => `${r.builtWhy}.`),
  ].filter((g) => g.items.length);
}

// ---------- stated links ----------

/** Why the source itself ties the requirement to the objective, or undefined when it does not. */
export function statedWhy(r: Pick<LinkRequirement, 'sources' | 'sourceRef'>, o: FoundObjective, all: FoundObjective[]): string | undefined {
  if (r.sources.some((s) => s.sentenceId === o.source.sentenceId || (s.docId === o.source.docId && s.text === o.sentenceText))) return "Stated in the source: this requirement was read from the objective's own words.";
  const ref = o.sourceRef;
  if (!ref || !isRef(ref)) return undefined;
  const same = all.filter((y) => y.sourceRef?.toUpperCase() === ref.toUpperCase());
  // two documents can use the same id: the one the sentence is in wins, else the first
  const isThis = (docId?: string) => (same.find((y) => y.source.docId === docId) ?? same[0]) === o;
  if (r.sourceRef?.toUpperCase() === ref.toUpperCase() && isThis(r.sources[0]?.docId)) return `Stated in the source: the requirement carries the id ${ref}.`;
  const s = r.sources.find((x) => mentions(x.text, ref) && isThis(x.docId));
  return s ? `Stated in the source: ${s.docName} names ${ref} beside this requirement.` : undefined;
}

// ---------- the report ----------

const markOf = (r: { role?: DecisionMark['role']; at: string; reason?: string }): DecisionMark => ({ ...(r.role ? { role: r.role } : {}), at: r.at, ...(r.reason ? { reason: r.reason } : {}) });
const LINK_ORDER: Record<ObjectiveLink['state'], number> = { stated: 0, confirmed: 1, suggested: 2, dismissed: 3, removed: 4 };
/** The start of a sentence: the screen ends it with who (a role) and when, so nothing is said twice. */
const whyDecided = (d: LinkRow): string => {
  if (d.state === 'confirmed') return d.origin === 'suggested' ? 'Suggested by shared words, then confirmed' : 'Added';
  if (d.state === 'removed') return d.origin === 'stated' ? 'Stated in the source, then removed' : 'Removed';
  return 'Suggested by shared words, then dismissed';
};
/** "Strong match: shares receipt, coverage." or "Weak match: the only telling word shared is coverage. Also shares common words: file." */
export const whySuggested = (s: Pick<Suggestion, 'shared' | 'strong' | 'subject'>): string => {
  if (s.strong) return `Strong match: shares ${s.shared.join(', ')}.${s.subject ? ` Its capability is named after "${s.subject}" too.` : ''}`;
  const [telling, ...rest] = s.shared; // heaviest first, and a weak match has one telling word
  return `Weak match: the only telling word shared is ${telling}.${rest.length ? ` Also shares common words: ${rest.join(', ')}.` : ''}`;
};

export function buildReport(ctx: Ctx, projectId: string, links: TraceLinks = buildLinks(ctx, projectId)): ObjectivesReport {
  const docs = objectiveDocs(ctx, projectId);
  const found = findObjectives(docs);
  const foundKeys = new Set(found.map((f) => f.key));
  const decidedObjectives = objectiveRows(ctx.db, projectId);
  const decidedLinks = new Map<string, Map<string, LinkRow>>();
  for (const l of linkRows(ctx.db, projectId)) (decidedLinks.get(l.key) ?? decidedLinks.set(l.key, new Map()).get(l.key)!).set(l.reqId, l);
  const entries: { key: string; found?: FoundObjective; row?: ObjectiveRow }[] = [
    ...found.map((f) => ({ key: f.key, found: f, row: decidedObjectives.get(f.key) })),
    ...[...decidedObjectives.values()].filter((r) => !foundKeys.has(r.key)).map((r) => ({ key: r.key, row: r })),
  ];

  // ---------- requirements ----------
  const statuses = new Map(statusRows(ctx.db, projectId).map((s) => [s.nodeId, s]));
  // a status counts only for the issue the story is linked to now
  const statusOf = (s: StoryRef) => { const r = statuses.get(s.id); return r && s.jiraKey && r.jiraKey === s.jiraKey ? r : undefined; };
  const storyById = new Map(links.stories.map((s) => [s.id, s]));
  // the dashboard says "real" for posted results that give no test a status (see NOT_COUNTED_TEXT): still no data
  const postedOnly = links.evidence === 'real' && !links.tests.some((t) => t.status);
  const evidence: Evidence = postedOnly ? 'reference-only' : links.evidence;
  /** A value of 'no' needs at least one real result behind it: a requirement with no test, or none that ran, has no data. */
  const proofOf = <T extends 'yes' | 'no' | 'no-data' | 'no-uat-test'>(value: T, tests: string[]): T | 'no-data' =>
    (value === 'no-uat-test' || (evidence === 'real' && (value !== 'no' || tests.some((id) => testById.get(id)?.status))) ? value : 'no-data');
  const testById = new Map(links.tests.map((t) => [t.id, t]));
  const reqById = new Map(links.requirements.map((r) => [r.id, r]));
  const inScope = links.requirements.filter((r) => !r.outOfScope);
  const rowOf = new Map<string, Row>(inScope.map((r) => {
    const stories = r.stories.flatMap((id) => storyById.get(id) ?? []);
    const b = builtOf(stories, statusOf);
    return [r.id, {
      id: r.id, title: r.title, statement: r.statement, ...(r.group ? { group: r.group } : {}), built: b.state, builtWhy: b.why, ...(b.cause ? { cause: b.cause } : {}),
      tested: proofOf(r.tested, r.tests), accepted: proofOf(r.accepted, r.uatTests), trace: r.trace, ...(r.unsettled ? { unsettled: r.unsettled } : {}), ...(r.stale ? { stale: r.stale } : {}),
      stories: stories.map((s) => {
        const st = statusOf(s);
        return { id: s.id, title: s.title, ...(s.jiraKey ? { jiraKey: s.jiraKey } : {}), ...(st?.category ? { jiraStatus: st.statusName ?? st.category } : {}) };
      }),
      tests: r.tests.flatMap((id) => testById.get(id) ?? []).map((t) => ({
        id: t.id, title: t.title, uat: t.uat, ...(t.status ? { status: t.status } : {}), ...(t.referenceSetAside ? { referenceSetAside: t.referenceSetAside } : {}),
      })),
    }];
  }));

  // ---------- Jira ----------
  const at = [...statuses.values()].map((s) => s.readAt).sort().at(-1);
  const asked = links.stories.flatMap((s) => statusOf(s) ?? []);
  const withStatus = asked.filter((s) => s.category).length;
  const jira: JiraRead = {
    ...(at ? { at } : {}), asked: asked.length, withStatus,
    text: at ? `Jira gave a status for ${withStatus} of ${count(links.stories.length, 'story', 'stories')}.` : 'Build status has not been read from Jira.',
  };

  // ---------- objectives ----------
  const words = entries.map((e) => (e.found ? { text: e.found.text, measure: e.found.measure } : { text: e.row!.text, measure: e.row!.measure }));
  const allSuggested = suggestLinks(words, inScope);
  const docById = new Map(ctx.repo.listDocs(projectId).map((d) => [d.id, d]));
  /** Where a decided objective was, when no current document has it any more. */
  const oldSource = (row: ObjectiveRow): ObjectiveSource | undefined => {
    const s = row.sentenceId ? ctx.repo.sentence(row.sentenceId) : undefined;
    const d = s && docById.get(s.docId);
    if (!s || !d) return undefined;
    return { sentenceId: s.id, docId: d.id, docName: d.name, version: ctx.repo.listDocVersions(d.id).find((v) => v.id === s.docVersionId)?.version ?? d.currentVersion, section: s.sectionPath.join(' > ') };
  };

  const objectives: Objective[] = entries.map(({ key, found: f, row }, i) => {
    const { text, measure } = words[i];
    const state = row?.state ?? 'suggested';
    const source = f?.source ?? (row ? oldSource(row) : undefined);
    const decided = decidedLinks.get(key) ?? new Map<string, LinkRow>();
    const stated = new Map<string, string>();
    if (f) for (const r of links.requirements) { const why = statedWhy(r, f, found); if (why) stated.set(r.id, why); }
    // the closest 15 the source does not tie already; decided ones keep their place, so deciding one never brings up another
    const suggested = allSuggested[i].filter((s) => !stated.has(s.reqId)).slice(0, MAX_PER_OBJECTIVE);
    const shared = new Map(allSuggested[i].map((s) => [s.reqId, s.shared]));
    const rank = new Map(suggested.map((s, k) => [s.reqId, k]));
    const strength = new Map(suggested.map((s) => [s.reqId, s.strong ? 'strong' as const : 'weak' as const]));

    const list: ObjectiveLink[] = [];
    const add = (reqId: string, linkState: ObjectiveLink['state'], why: string, d?: LinkRow) => {
      const r = reqById.get(reqId);
      const holds = linkState === 'stated' || linkState === 'confirmed';
      const notCounted = !holds ? undefined : !r ? 'Requirement removed' : r.outOfScope ? "Won't have in this release" : undefined;
      list.push({
        reqId, title: r?.title ?? 'This requirement is no longer in the project', state: linkState, shared: shared.get(reqId) ?? [], why, counts: holds && !notCounted,
        ...(notCounted ? { notCounted } : {}), ...(d ? { decided: markOf(d) } : {}), ...(linkState === 'suggested' ? { strength: strength.get(reqId)! } : {}),
        ...(linkState === 'removed' && d?.origin === 'stated' ? { statedInSource: true } : {}), ...(r?.stale ? { stale: r.stale } : {}),
      });
    };
    for (const [reqId, why] of stated) if (!decided.has(reqId)) add(reqId, 'stated', why);
    for (const d of decided.values()) add(d.reqId, d.state, whyDecided(d), d);
    for (const s of suggested) if (!decided.has(s.reqId)) add(s.reqId, 'suggested', whySuggested(s));
    list.sort((a, b) => LINK_ORDER[a.state] - LINK_ORDER[b.state] || (a.state === 'suggested' ? rank.get(a.reqId)! - rank.get(b.reqId)! : a.reqId.localeCompare(b.reqId, 'en', { numeric: true })));

    const rows = state === 'confirmed' ? list.filter((l) => l.counts).map((l) => rowOf.get(l.reqId)!).sort((a, b) => a.id.localeCompare(b.id, 'en', { numeric: true })) : [];
    const waiting = list.filter((l) => l.state === 'suggested').length;
    const noFigures = state === 'suggested' ? 'Confirm this is an objective to see its figures.'
      : state === 'confirmed' && !rows.length ? `No requirements are tied to this objective yet.${waiting ? ` ${count(waiting, 'suggestion')} below ${waiting === 1 ? 'is' : 'are'} waiting for a person.` : ' Add one by its id below.'}` : undefined;
    const sourceRef = f?.sourceRef ?? row?.sourceRef;
    return {
      key, ...(sourceRef ? { sourceRef } : {}), text, ...(measure ? { measure } : {}),
      state, origin: row?.origin ?? 'document', ...(source ? { source } : {}), alsoIn: f?.alsoIn ?? [],
      ...(row ? { decided: markOf(row) } : {}),
      ...(f && row && row.textHash !== wordingHash(text, measure) ? { changed: { text: row.text, ...(row.measure ? { measure: row.measure } : {}), version: f.source.version } } : {}),
      ...(!f && row?.origin === 'document' ? { notFound: true } : {}),
      links: list, requirements: rows.length, ...(rows.length ? { figures: figuresOf(rows, evidence, at, postedOnly) } : {}), open: openOf(rows), stale: rows.filter((r) => r.stale).map((r) => r.id), ...(noFigures ? { noFigures } : {}),
    };
  });

  // ---------- tied to nothing ----------
  const confirmed = objectives.filter((o) => o.state === 'confirmed');
  const kept = objectives.filter((o) => o.state !== 'dismissed');
  const tied = new Set(confirmed.flatMap((o) => o.links.filter((l) => l.counts).map((l) => l.reqId)));
  const untied: UntiedRequirement[] = inScope.filter((r) => !tied.has(r.id)).map((r) => ({
    id: r.id, title: r.title, ...(r.group ? { group: r.group } : {}),
    suggestions: kept.flatMap((o) => { const l = o.links.find((x) => x.reqId === r.id && x.state === 'suggested'); return l ? [{ key: o.key, shared: l.shared }] : []; }),
    waitingOn: kept.filter((o) => o.state === 'suggested' && o.links.some((l) => l.reqId === r.id && l.counts)).map((o) => o.key),
    removedFrom: kept.flatMap((o) => { const l = o.links.find((x) => x.reqId === r.id && x.statedInSource); return l ? [{ key: o.key, ...(l.decided ? { decided: l.decided } : {}) }] : []; }),
    ...(r.stale ? { stale: r.stale } : {}),
  }));

  return {
    projectKey: links.projectKey, generatedAt: links.generatedAt, evidence, evidenceText: postedOnly ? NOT_COUNTED_TEXT : EVIDENCE_TEXT[evidence], jira,
    documents: docs.map((d) => d.docName), objectives,
    requirements: [...rowOf.values()].map(({ cause: _cause, ...r }) => r), untied,
    totals: {
      found: found.length, confirmed: confirmed.length, waiting: objectives.filter((o) => o.state === 'suggested').length, dismissed: objectives.filter((o) => o.state === 'dismissed').length,
      requirements: inScope.length, tied: tied.size, untied: untied.length, outOfScope: links.requirements.length - inScope.length,
      suggestedLinks: kept.reduce((k, o) => k + o.links.filter((l) => l.state === 'suggested').length, 0),
    },
    definitions: DEFINITIONS,
  };
}
