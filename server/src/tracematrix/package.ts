// The review package for an auditor: one zip with the matrix workbook, a short review document (Word and PDF), the
// project's audit log as a non-admin sees it, and a manifest with the SHA-256 of every file. Worked out from the
// project at that moment. The long tables are only in the workbook; the review document holds the summary, the holes,
// the definitions, the approvals, the sources and the changes.
import { createHash } from 'node:crypto';
import JSZip from 'jszip';
import type { Ctx } from '../context.ts';
import type { AuditEntry, DocModel, ResultStatus, Role, StageStatus, User } from '../../../shared/types.ts';
import type { LinkRequirement, TraceLinks } from '../../../shared/tracelinks.ts';
import {
  ACCEPTED_WORD, CLOSED_TEXT, DEFINITIONS, HOLE_KINDS, HOLE_TITLE, TESTED_WORD, countedLine, countsOf, deltaOf, evidenceLine, holeWhy, leftOutReason, linkedText, pendingReason,
  readableSource, realHoles, stageReady, stampText, standText, testedAs, type PackageDelta, type StageReady, type TraceCounts,
} from '../../../shared/tracematrix.ts';
import { DocBuilder } from '../docs/builder.ts';
import { loadGraph, type Graph } from '../docs/graph.ts';
import { TRACE_MEANING } from '../docs/renderers/testing-common.ts';
import { exportDoc } from '../export/index.ts';
import { auditForNonAdmin } from '../routes/core.ts';
import { UNGATED_STAGES, presentAudit, presentStages } from '../routes/present.ts';
import { buildLinks } from '../tracelinks/links.ts';
import { actionWords } from './audit-words.ts';
import { insertPackage, listPackages, nextSeq, packageId } from './store.ts';

export const FILES = { matrix: 'Traceability-matrix.xlsx', pdf: 'Traceability-review.pdf', docx: 'Traceability-review.docx', audit: 'audit-log.csv', manifest: 'manifest.json' } as const;
const TYPE = 'trace-review' as const;
const PRIORITY: Record<string, string> = { must: 'Must', should: 'Should', could: 'Could', wont: "Won't" };
const RESULT: Record<ResultStatus, string> = { passed: 'passed', failed: 'failed', skipped: 'skipped', blocked: 'blocked', flaky: 'flaky' };
const ROLE: Record<Role, string> = { admin: 'admin', author: 'author', reviewer: 'reviewer', viewer: 'viewer' };
const STATE: Record<StageStatus['state'], string> = { locked: 'Not started', ready: 'Not started', running: 'Running', 'awaiting-approval': 'Waiting for approval', approved: 'Approved', stale: 'Out of date', error: 'Stopped with an error' };

const sha256 = (b: Buffer | string) => createHash('sha256').update(b).digest('hex');
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
/** An Excel cell holds at most 32,767 characters. */
const cell = (s: string) => (s.length > 32_000 ? `${s.slice(0, 32_000)} (cut here: too long for one cell)` : s);
const ids = (list: string[]) => cell(list.join(', ') || 'None');

export interface SourceDocLine { name: string; version: number; current: boolean; sha256: string; uploadedAt: string; primary: boolean }
/** Everything the files of one package are written from. */
export interface PackageInput {
  id: string; seq: number; builtAt: string; by: { name: string; role: Role };
  project: { id: string; key: string; name: string };
  links: TraceLinks; ready: StageReady; counts: TraceCounts;
  stages: StageStatus[]; docs: SourceDocLine[]; delta?: PackageDelta;
}

// ---------- the workbook ----------

/** The matrix workbook. One sheet per table; the exporter adds an About sheet in front that lists them. */
export function workbookModel(i: PackageInput, g: Graph): DocModel {
  const b = new DocBuilder(TYPE, g);
  const sheet = (name: string, columns: string[], rows: string[][]) => {
    b.h(name, 1, name).table(name, columns, rows.map((cells) => ({ cells })));
    const t = b.blocks[b.blocks.length - 1];
    if (t.t === 'table') t.sheet = name;
  };
  const testById = new Map(i.links.tests.map((t) => [t.id, t]));
  const result = (id: string): string => {
    const t = testById.get(id);
    if (!t) return id;
    if (t.status) return `${id}: ${RESULT[t.status]}${t.ranAt ? ` ${t.ranAt.slice(0, 10)}` : ''}`;
    return `${id}: not run${t.referenceSetAside ? ` (a sample or reference result, ${RESULT[t.referenceSetAside]}, is not counted)` : ''}`;
  };
  const number = (list: string[]) => cell(list.length > 1 ? list.map((x, n) => `${n + 1}. ${x}`).join('\n') : list[0] ?? 'None');
  const left = (r: LinkRequirement) => leftOutReason(r);
  const reqCells = (r: LinkRequirement) => [
    r.id, r.sourceRef ?? '', cell(r.statement), r.priority ? PRIORITY[r.priority] : '', r.capability ? `${r.capability.number} ${r.capability.title}`.trim() : '',
    number(r.sources.map((s) => `${s.docName}, version ${s.version}${s.section ? `, ${s.section}` : ''}`)), number(r.sources.map((s) => readableSource(s.text))), number(r.sources.map((s) => s.text)),
    ids(r.stories), ids(r.tests), cell(r.tests.map(result).join('\n') || 'None'),
    r.trace.label, left(r) ? 'Not counted' : TESTED_WORD[testedAs(r)], left(r) ? 'Not counted' : ACCEPTED_WORD[r.accepted], r.unsettled ?? '', r.stale ?? '',
  ];
  const reqCols = ['Requirement', 'Source id', 'Statement', 'Priority', 'Capability', 'Document and section', 'Source sentence', 'Source text exactly as stored', 'Stories', 'Tests', 'Latest real result per test', 'Status', 'Tested', 'Accepted', 'Still open behind it', 'Out of date because'];

  sheet('Matrix', reqCols, i.links.requirements.filter((r) => !left(r)).map(reqCells));
  sheet('Stories', ['Story', 'Title', 'Requirements', 'Tests of its own', 'A test case covers its requirement', 'Jira issue'],
    i.links.stories.map((s) => [s.id, cell(s.title), ids(s.requirements), ids(s.tests), s.tests.length ? 'Has its own test' : s.coveredViaRequirement ? 'Yes' : 'No', s.jiraKey ?? 'None']));
  sheet('Holes', ['Kind', 'Item', 'Title', 'Why'], [
    ...realHoles(i.links, i.ready).map((h) => [HOLE_TITLE[h.kind], h.id, cell(h.title), holeWhy(h)]),
    ...HOLE_KINDS.flatMap((k) => { const why = pendingReason(k, i.ready); return why ? [[HOLE_TITLE[k], 'Not known yet', '', `${why}.`]] : []; }),
  ]);
  sheet('Left out', ['Requirement', 'Why it is in no count', ...reqCols.slice(1)], i.links.requirements.filter((r) => left(r)).map((r) => { const [id, ...rest] = reqCells(r); return [id, left(r)!, ...rest]; }));
  sheet('Approvals', APPROVAL_COLUMNS, approvalRows(i.stages));
  sheet('Definitions', ['Term', 'Meaning'], definitionRows());
  return model(i, b, 'Traceability matrix');
}

const APPROVAL_COLUMNS = ['Stage', 'State', 'Approved by', 'Approved at'];
const USER_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-/i;
function approvalRows(stages: StageStatus[]): string[][] {
  return stages.map((s) => {
    if ((UNGATED_STAGES as string[]).includes(s.stage)) return [`${s.n}. ${s.label}`, 'No approval step', '', ''];
    const by = s.approvedBy && (USER_ID.test(s.approvedBy) ? 'A former user' : s.approvedBy);
    return [`${s.n}. ${s.label}`, STATE[s.state] ?? s.state, by || 'Nobody yet', s.approvedAt ? stampText(s.approvedAt) : ''];
  });
}
const definitionRows = (): string[][] => [...DEFINITIONS, ...Object.values(TRACE_MEANING).map(([name, meaning]) => [`Status: ${name}`, meaning])].map((r) => [...r]);

// ---------- the review document ----------

/** The review document: what an auditor reads first. No matrix rows: they are in the workbook. */
export function reviewModel(i: PackageInput, g: Graph): DocModel {
  const b = new DocBuilder(TYPE, g);
  const c = i.counts;
  const rows = (key: string, columns: string[], list: string[][]) => b.table(key, columns, list.map((cells) => ({ cells })));

  b.h('about', 1, 'About this package');
  rows('about', ['Item', 'Value'], [
    ['Project', `${i.project.name} (${i.project.key})`], ['Package', i.id], ['Built', stampText(i.builtAt)], ['Built by', `${i.by.name} (role: ${ROLE[i.by.role]})`], ['Test evidence', evidenceLine(i.links.evidence)],
  ]);
  b.p('about', `Every figure was worked out from the project at the moment above. The full matrix, with each requirement's source sentence, stories, tests and status, is in ${FILES.matrix}. ${FILES.manifest} holds the SHA-256 of every file, so a changed file can be spotted.`);
  if (i.links.referenceSetAside) b.p('set-aside', `${plural(i.links.referenceSetAside, 'test has', 'tests have')} only a sample or reference result. Those results are set aside and not counted.`);

  b.h('totals', 1, 'Totals');
  rows('totals', ['Figure', 'Count'], totalsRows(c).map(([k, v]) => [k, v]));
  b.p('counted', countedLine(c));

  b.h('changes', 1, 'Changes since the last package');
  if (!i.delta) b.p('first', 'This is the first package.');
  else {
    const d = i.delta;
    b.p('since', `Compared with ${d.since.id}, built ${stampText(d.since.builtAt)}: ${plural(d.opened.length, 'hole')} opened and ${d.closed.length} closed.`);
    d.notes.forEach((n, k) => b.p(`note-${k}`, n));
    const then = totalsRows(d.before);
    rows('then-now', ['Figure', `In ${d.since.id}`, 'Now'], totalsRows(d.after).map(([k, v], n) => [k, then[n][1], v]));
    const why = new Map(i.links.holes.map((h) => [`${h.kind}:${h.id}`, holeWhy(h)]));
    if (d.opened.length) { b.h('opened', 2, 'Holes opened'); rows('opened', ['Item', 'Kind', 'Why'], d.opened.map((h) => [h.id, HOLE_TITLE[h.kind], why.get(`${h.kind}:${h.id}`) ?? ''])); }
    if (d.closed.length) { b.h('closed', 2, 'Holes closed'); rows('closed', ['Item', 'Kind', 'How'], d.closed.map((h) => [h.id, HOLE_TITLE[h.kind], CLOSED_TEXT[h.how]])); }
  }

  b.h('holes', 1, 'Holes');
  const holes = realHoles(i.links, i.ready);
  for (const k of HOLE_KINDS) {
    const list = holes.filter((h) => h.kind === k);
    const pending = pendingReason(k, i.ready);
    b.h(`holes-${k}`, 2, `${HOLE_TITLE[k]}: ${pending ? 'not known yet' : list.length || 'none'}`);
    if (pending) b.p(`pending-${k}`, `${pending}.`);
    if (k === 'story-no-test' && c.coveredViaRequirement) b.p('via', `${c.coveredViaRequirement} of these have no test of their own, but a test case covers their requirement.`);
    if (list.length) rows(`holes-${k}`, ['Item', 'Title', 'Why'], list.map((h) => [h.id, h.title, holeWhy(h)]));
  }

  b.h('left-out', 1, 'Left out of the counts');
  b.p('left-out', `${plural(c.outOfScope, "Won't-have requirement")}, and ${plural(c.separate, 'stated assumption or obligation on another party', 'stated assumptions and obligations on other parties')}. Each one is listed with its reason on the Left out sheet of ${FILES.matrix}.`);

  b.h('definitions', 1, 'What every figure means');
  rows('definitions', ['Term', 'Meaning'], definitionRows());
  b.h('approvals', 1, 'Stage approvals');
  rows('approvals', APPROVAL_COLUMNS, approvalRows(i.stages));
  b.h('sources', 1, 'Source documents');
  if (i.docs.length) {
    rows('sources', ['Document', 'Version', 'Uploaded', 'SHA-256 of the file'], i.docs.map((d) => [`${d.name}${d.primary ? ' (main document)' : ''}`, `${d.version}${d.current ? '' : ' (earlier version, still cited)'}`, stampText(d.uploadedAt), d.sha256]));
  } else b.p('no-sources', 'No source documents are stored in this project.');
  return model(i, b, 'Traceability review');
}

function totalsRows(c: TraceCounts): [string, string][] {
  return [
    ['Requirements counted', String(c.requirements)], ['Requirements with a story', linkedText(c, 'story')], ['Requirements with a test', linkedText(c, 'test')],
    ['Requirements tested', standText(c, 'tested')], ['Requirements accepted', standText(c, 'accepted')],
    ["Won't-have requirements, not counted", String(c.outOfScope)], ['Assumptions and obligations on other parties, not counted', String(c.separate)],
    ['Stories', String(c.stories)], ['Stories with a test of their own', String(c.storiesWithTests)], ['Test cases', String(c.tests)],
    ...HOLE_KINDS.map((k): [string, string] => [HOLE_TITLE[k], pendingReason(k, c.ready) ? 'Not known yet' : String(c.holes[k])]),
  ];
}

function model(i: PackageInput, b: DocBuilder, title: string): DocModel {
  return {
    type: TYPE, title, projectId: i.project.id, version: i.seq, generatedAt: i.builtAt, blocks: b.blocks,
    stale: false, staleRefs: [], stats: { cited: 0, assumptions: 0, edited: 0 }, compact: true,
  };
}

// ---------- the audit log ----------

/**
 * The project's whole audit log, oldest first, exactly as GET /api/audit shows it to someone who is not an admin: no
 * failed sign-ins or refused uploads, and network addresses hidden. Read in one query, because the API's own list
 * stops at 1,000 entries and an extract must not be cut short without saying so.
 */
export function auditExtract(ctx: Ctx, projectId: string): AuditEntry[] {
  const rows = ctx.db.prepare('select id, at, user_id, user_name, action, target, detail, model, prompt_version from audit where project_id = ? order by at, rowid').all(projectId) as Record<string, string | null>[];
  const entries = rows.map((r): AuditEntry => ({
    id: r.id!, at: r.at!, userId: r.user_id!, userName: r.user_name!, projectId, action: r.action!,
    ...(r.target ? { target: r.target } : {}), ...(r.detail ? { detail: r.detail } : {}), ...(r.model ? { model: r.model } : {}), ...(r.prompt_version ? { promptVersion: r.prompt_version } : {}),
  }));
  return presentAudit(ctx.db, auditForNonAdmin(entries), (pid, nid) => ctx.repo.node(pid, nid));
}

/** One CSV cell. Text a spreadsheet would run as a formula gets a leading apostrophe. */
export function csvCell(v: string | undefined): string {
  const s = v ?? '';
  const inert = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return /[",\r\n]/.test(inert) ? `"${inert.replace(/"/g, '""')}"` : inert;
}
export function auditCsv(entries: AuditEntry[]): string {
  const rows = [['When (UTC)', 'Who', 'What happened', 'Action code', 'Item', 'Detail', 'Stage', 'Model', 'Prompt version'], ...entries.map((e) => [e.at, e.userName, actionWords(e.action), e.action, e.target, e.detail, e.stage, e.model, e.promptVersion])];
  return `\ufeff${rows.map((r) => r.map(csvCell).join(',')).join('\r\n')}\r\n`;
}

// ---------- the package ----------

/** Each document's current version, and any earlier version a requirement in the matrix still cites. */
function sourceDocs(ctx: Ctx, projectId: string, links: TraceLinks): SourceDocLine[] {
  const cited = new Set(links.requirements.flatMap((r) => r.sources.map((s) => `${s.docId}:${s.version}`)));
  return ctx.repo.listDocs(projectId).flatMap((d) => ctx.repo.listDocVersions(d.id)
    .filter((v) => v.version === d.currentVersion || cited.has(`${d.id}:${v.version}`))
    .map((v) => ({ name: d.name, version: v.version, current: v.version === d.currentVersion, sha256: v.sha256, uploadedAt: v.uploadedAt, primary: !!d.primary })));
}

export class PackageError extends Error {
  code: 'invalid' | 'conflict';
  constructor(code: PackageError['code'], message: string) { super(message); this.code = code; }
}

export interface BuiltPackage { id: string; fileName: string; zip: Buffer; manifestSha: string }

const building = new Set<string>();

/** Build the package, store its record and write the audit entry. Nothing is stored when a file cannot be made. */
export async function buildPackage(ctx: Ctx, projectId: string, user: User, now = new Date()): Promise<BuiltPackage> {
  if (building.has(projectId)) throw new PackageError('conflict', 'A review package is being built for this project right now. Try again in a moment.');
  building.add(projectId);
  try {
    const g = loadGraph(ctx, projectId);
    const links = buildLinks(ctx, projectId, g);
    if (!links.requirements.length) throw new PackageError('invalid', 'There are no requirements to review yet. Run Understand first.');
    const ready = stageReady(links, g.stages);
    const counts = countsOf(links, ready);
    const holes = realHoles(links, ready);
    const last = listPackages(ctx.db, projectId)[0];
    const seq = nextSeq(ctx.db, projectId);
    const id = packageId(seq);
    const builtAt = now.toISOString();
    const audit = auditExtract(ctx, projectId);
    const input: PackageInput = {
      id, seq, builtAt, by: { name: user.displayName || user.username, role: user.role },
      project: { id: projectId, key: g.project.key, name: g.project.name }, links, ready, counts,
      stages: presentStages(ctx.db, g.stages, projectId), docs: sourceDocs(ctx, projectId, links),
      ...(last ? { delta: deltaOf(last, links, ready) } : {}),
    };

    const opts = { projectName: g.project.name, projectKey: g.project.key, date: builtAt };
    const review = reviewModel(input, g);
    const [xlsx, pdf, docx] = await Promise.all([exportDoc(workbookModel(input, g), 'xlsx', opts), exportDoc(review, 'pdf', opts), exportDoc(review, 'docx', opts)]);
    const files: [string, Buffer][] = [[FILES.matrix, xlsx.buffer], [FILES.pdf, pdf.buffer], [FILES.docx, docx.buffer], [FILES.audit, Buffer.from(auditCsv(audit), 'utf8')]];
    const manifest = Buffer.from(`${JSON.stringify({
      package: id, builtAt, builtBy: input.by, project: { key: g.project.key, name: g.project.name },
      evidence: evidenceLine(links.evidence), counts,
      previousPackage: last ? { id: last.id, manifestSha256: last.manifestSha } : null,
      files: files.map(([name, b]) => ({ name, bytes: b.length, sha256: sha256(b) })),
      notes: [
        'A null tested or accepted means no counted requirement has a real result. It does not mean zero. testedNoData and acceptedNoData count the requirements with no real result of their own.',
        `${FILES.audit} holds ${plural(audit.length, 'entry', 'entries')}, up to the moment this package was built. Failed sign-ins are left out and network addresses are hidden.`,
        'Document Forge keeps the SHA-256 of this manifest in its package history. Compare the two to check that nothing here was changed.',
      ],
    }, null, 2)}\n`, 'utf8');
    const manifestSha = sha256(manifest);

    const zip = new JSZip();
    for (const [name, b] of [...files, [FILES.manifest, manifest] as [string, Buffer]]) zip.file(name, b, { date: now });
    const buffer = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 6 } });

    ctx.repo.transaction(() => {
      insertPackage(ctx.db, { seq, projectId, builtAt, by: { id: user.id, name: input.by.name, role: user.role }, counts, holes, manifestSha });
      ctx.repo.audit({ userId: user.id, userName: user.displayName, projectId, action: 'trace.package', target: id, detail: `Built a traceability review package: ${plural(counts.requirements, 'requirement')} counted, ${plural(holes.length, 'hole')}. Manifest SHA-256 ${manifestSha}.` });
    });
    return { id, fileName: `${g.project.key.replace(/[^A-Za-z0-9-]/g, '_')}-traceability-review-${id}-${builtAt.slice(0, 10)}.zip`, zip: buffer, manifestSha };
  } finally { building.delete(projectId); }
}
