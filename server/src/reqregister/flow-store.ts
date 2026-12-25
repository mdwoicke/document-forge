// Register > Flows (design 13.1): the reads and writes of the Flows tab. Writes go to reqreg_flowfile, reqreg_callout,
// reqreg_feature_callout, the 'flow-marker' setting and this file's own small key table; features are made only through
// features.ts. Every write is one transaction that checks the register's revision the person saw (409 when it moved on),
// raises it and leaves one audit entry with ids, counts and byte sizes only: never a file name, a callout's text, a
// marker or a feature name.
//
// Stable keys. reqreg_flow.ord is rewritten on every register replacement, so nothing here trusts a stored flow_ord:
//  - a file's Flow Inventory entry is kept by the entry's reference and name in reqreg_flow_key (kind 'file') and looked
//    up again on every read and at the start of every write (resyncFlowOrds rewrites the stored flow_ord then). A file
//    with no key row (one stored before this table, or by the test seeder) is matched again by its file name, unless a
//    person matched it.
//  - a callout's link to a feature is kept by callout id; re-uploading a file (same file name) or changing the marker
//    gives new callout ids and moves each link to the new callout with the same reference and the same occurrence of
//    that reference in the file (the n-th TD-021 to the n-th TD-021); a callout with no reference by its shape id and
//    page. A link whose callout is gone stays, is listed, and keeps the file it came from (kind 'link').
//  - callout and file ids are never reused (the next number is past every id stored in any of the tables).
// Nothing is linked or made by Forge on its own.
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type { Ctx } from '../context.ts';
import { DEFAULT_FLOW_MARKER, type RegisterFlow, type RegisterFlowFile, type FlowMatchBy } from '../../../shared/reqregister.ts';
import {
  bumpRev, flowFilesDir, getImport, getRev, hasTable, loadCallouts, loadFeatureCallouts, loadFeatures, loadFlowFiles, loadFlowMarker,
  loadFlows, loadRows, registerMode, saveSetting, sha256,
} from './store.ts';
import { citedFlowOrds } from './form-extras.ts';
import { FLOW_MAX_CALLOUTS, FlowReadError, keptExtension, markerProblem, matchFlow, readFlowFile, type ReadCallout } from './flow-read.ts';
import { buildFlowsView, flowLabel, nameFromCallout, type FlowsView, type FlowWriteResult } from './flow-coverage.ts';
import { FeatureError, createFeature, type FeatureActor } from './features.ts';

export type FlowDeps = Pick<Ctx, 'db' | 'repo' | 'dataDir'>;

export class FlowError extends Error {
  readonly code: 'invalid' | 'conflict' | 'not-found';
  constructor(code: 'invalid' | 'conflict' | 'not-found', message: string) { super(message); this.code = code; }
}

export const STALE_FLOWS = 'The register changed after you opened this page. Nothing was changed. The page has been refreshed: look again and repeat the action.';
export const NO_REGISTER = 'This project has no register yet. Import the register workbook on Set up first: flow files are matched to its Flow Inventory.';
const AUDIT = 'register.flows';

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const now = () => new Date().toISOString();

// ---------------------------------------------------------------------------------------------------------------------
// The key table (additive, this lane's own)
// ---------------------------------------------------------------------------------------------------------------------

const ready = new WeakSet<DatabaseSync>();

/** Creates this file's key table if it is missing (called from the route's register, never from a read). */
export function ensureFlowTables(db: DatabaseSync): void {
  if (ready.has(db)) return;
  db.exec(`create table if not exists reqreg_flow_key (
    project_id text not null, kind text not null, id text not null,
    file_id text, flow_ref text, flow_name text,
    primary key (project_id, kind, id))`);
  ready.add(db);
}

interface KeyRow { kind: 'file' | 'link' | 'seq'; id: string; file_id: string | null; flow_ref: string | null; flow_name: string | null }

function loadKeys(db: DatabaseSync, pid: string): KeyRow[] {
  if (!hasTable(db, 'reqreg_flow_key')) return [];
  return db.prepare('select kind, id, file_id, flow_ref, flow_name from reqreg_flow_key where project_id = ?').all(pid) as unknown as KeyRow[];
}

function putFileKey(db: DatabaseSync, pid: string, fileId: string, flow: RegisterFlow | null): void {
  db.prepare(`insert into reqreg_flow_key (project_id, kind, id, file_id, flow_ref, flow_name) values (?, 'file', ?, ?, ?, ?)
    on conflict(project_id, kind, id) do update set file_id = excluded.file_id, flow_ref = excluded.flow_ref, flow_name = excluded.flow_name`)
    .run(pid, fileId, fileId, flow ? flow.ref : null, flow ? flow.name : null);
}

function putLinkKey(db: DatabaseSync, pid: string, calloutId: string, fileId: string): void {
  db.prepare(`insert into reqreg_flow_key (project_id, kind, id, file_id) values (?, 'link', ?, ?)
    on conflict(project_id, kind, id) do update set file_id = excluded.file_id`).run(pid, calloutId, fileId);
}

// ---------------------------------------------------------------------------------------------------------------------
// Looking the flow up again
// ---------------------------------------------------------------------------------------------------------------------

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** The Flow Inventory entry with this reference (and name, when several share it), else with this name. */
export function findFlow(flows: readonly RegisterFlow[], ref: string | null, name: string | null): RegisterFlow | undefined {
  if (ref && ref.trim()) {
    const byRef = flows.filter((f) => same(f.ref, ref));
    if (byRef.length === 1) return byRef[0];
    if (byRef.length > 1) return byRef.find((f) => !!name && same(f.name, name)) ?? byRef[0];
  }
  if (name && name.trim()) return flows.find((f) => same(f.name, name));
  return undefined;
}

export type ResolvedFile = RegisterFlowFile & { flowGone: boolean };

/** Every flow file with its Flow Inventory entry looked up now (flowOrd replaced by the current one). */
export function resolvedFiles(db: DatabaseSync, pid: string, flows = loadFlows(db, pid)): ResolvedFile[] {
  const keys = new Map(loadKeys(db, pid).filter((k) => k.kind === 'file').map((k) => [k.id, k]));
  return loadFlowFiles(db, pid).map((f) => {
    const k = keys.get(f.id);
    if (k) {
      if (!k.flow_ref && !k.flow_name) return { ...f, flowOrd: null, flowGone: false };
      const hit = findFlow(flows, k.flow_ref, k.flow_name);
      return { ...f, flowOrd: hit ? hit.ord : null, flowGone: !hit };
    }
    if (f.matchedBy === 'person') {
      const ok = f.flowOrd !== null && flows.some((x) => x.ord === f.flowOrd);
      return { ...f, flowOrd: ok ? f.flowOrd : null, flowGone: f.flowOrd !== null && !ok };
    }
    if (f.matchedBy) {
      const m = matchFlow(f.fileName, flows);
      return { ...f, flowOrd: m.ord, flowGone: m.ord === null };
    }
    return { ...f, flowOrd: null, flowGone: false };
  });
}

/**
 * Rewrites the stored flow_ord of files, callouts and links to the entry each file is matched to now. Run inside a write
 * transaction (every Flows write runs it first). After a register replacement the stored numbers can point at another
 * flow until this runs; the import could call it in its confirm (asked for in the builder's report). Returns how many
 * stored numbers changed.
 */
export function resyncFlowOrds(db: DatabaseSync, pid: string): number {
  if (!hasTable(db, 'reqreg_flowfile')) return 0;
  let changed = 0;
  const files = resolvedFiles(db, pid);
  const setFile = db.prepare('update reqreg_flowfile set flow_ord = ? where project_id = ? and id = ?');
  const setCallouts = db.prepare('update reqreg_callout set flow_ord = ? where project_id = ? and file_id = ? and flow_ord is not ?');
  const stored = new Map(loadFlowFiles(db, pid).map((f) => [f.id, f.flowOrd]));
  for (const f of files) {
    if (stored.get(f.id) !== f.flowOrd) { setFile.run(f.flowOrd, pid, f.id); changed++; }
    changed += Number(setCallouts.run(f.flowOrd, pid, f.id, f.flowOrd).changes);
  }
  const ordOfFile = new Map(files.map((f) => [f.id, f.flowOrd]));
  const calloutFile = new Map(loadCallouts(db, pid).map((c) => [c.id, c.fileId]));
  const linkFile = new Map(loadKeys(db, pid).filter((k) => k.kind === 'link' && k.file_id).map((k) => [k.id, k.file_id!]));
  const setLink = db.prepare('update reqreg_feature_callout set flow_ord = ? where project_id = ? and callout_id = ?');
  for (const l of loadFeatureCallouts(db, pid)) {
    const fileId = calloutFile.get(l.calloutId) ?? linkFile.get(l.calloutId);
    const ord = fileId !== undefined ? ordOfFile.get(fileId) ?? null : l.flowOrd;
    if (ord !== l.flowOrd) { setLink.run(ord, pid, l.calloutId); changed++; }
  }
  return changed;
}

// ---------------------------------------------------------------------------------------------------------------------
// The read
// ---------------------------------------------------------------------------------------------------------------------

export function hasRegister(db: DatabaseSync, pid: string): boolean {
  return !!getImport(db, pid, 'active') || registerMode(db, pid).register;
}

/** Everything the tab shows, in one read. Writes nothing. */
export function flowsView(db: DatabaseSync, pid: string): FlowsView {
  const flows = loadFlows(db, pid);
  const files = resolvedFiles(db, pid, flows);
  const ordOfFile = new Map(files.map((f) => [f.id, f.flowOrd]));
  const callouts = loadCallouts(db, pid).map((c) => ({ ...c, flowOrd: ordOfFile.get(c.fileId) ?? null }));
  const linkFile = new Map(loadKeys(db, pid).filter((k) => k.kind === 'link' && k.file_id).map((k) => [k.id, k.file_id!]));
  return buildFlowsView({
    hasRegister: hasRegister(db, pid), rev: getRev(db, pid), marker: loadFlowMarker(db, pid), flows, files, callouts,
    links: loadFeatureCallouts(db, pid), linkFile, rows: loadRows(db, pid), features: loadFeatures(db, pid), cites: citedFlowOrds,
  });
}

// ---------------------------------------------------------------------------------------------------------------------
// Writes
// ---------------------------------------------------------------------------------------------------------------------

function audit(d: FlowDeps, actor: FeatureActor, pid: string, action: string, target: string, detail: string): void {
  d.repo.audit({ userId: actor.userId, userName: actor.userName, projectId: pid, action: `${AUDIT}-${action}`, target, detail });
}

/** One write: the revision the person saw, the flows looked up again, the change, the revision raised. */
function write<T>(d: FlowDeps, pid: string, rev: number, fn: () => T): { value: T; rev: number } {
  return d.repo.transaction(() => {
    if (!hasRegister(d.db, pid)) throw new FlowError('invalid', NO_REGISTER);
    if (getRev(d.db, pid) !== rev) throw new FlowError('conflict', STALE_FLOWS);
    resyncFlowOrds(d.db, pid);
    const value = fn();
    return { value, rev: bumpRev(d.db, pid) };
  });
}

const numberOf = (id: string, prefix: string): number => { const m = new RegExp(`^${prefix}-(\\d+)$`).exec(id); return m ? Number(m[1]) : 0; };

/** The highest number ever given for a kind of id ('FF' files, 'CO' callouts), kept so a removal never frees one. */
function highWater(db: DatabaseSync, pid: string, prefix: 'FF' | 'CO'): number {
  const r = db.prepare("select flow_ref from reqreg_flow_key where project_id = ? and kind = 'seq' and id = ?").get(pid, prefix) as { flow_ref: string } | undefined;
  return r ? Number(r.flow_ref) || 0 : 0;
}
function setHighWater(db: DatabaseSync, pid: string, prefix: 'FF' | 'CO', n: number): void {
  db.prepare(`insert into reqreg_flow_key (project_id, kind, id, flow_ref) values (?, 'seq', ?, ?)
    on conflict(project_id, kind, id) do update set flow_ref = excluded.flow_ref`).run(pid, prefix, String(n));
}

/** The next file id, past every file id ever given (any table, and the kept high-water mark). */
function nextFileId(db: DatabaseSync, pid: string): string {
  let max = highWater(db, pid, 'FF');
  for (const f of loadFlowFiles(db, pid)) max = Math.max(max, numberOf(f.id, 'FF'));
  for (const k of loadKeys(db, pid)) max = Math.max(max, numberOf(k.file_id ?? '', 'FF'), k.kind === 'file' ? numberOf(k.id, 'FF') : 0);
  setHighWater(db, pid, 'FF', max + 1);
  return `FF-${String(max + 1).padStart(3, '0')}`;
}

/** A source of new callout ids, past every callout id ever given (any table, and the kept high-water mark). */
function calloutIds(db: DatabaseSync, pid: string): () => string {
  let max = highWater(db, pid, 'CO');
  for (const c of loadCallouts(db, pid)) max = Math.max(max, numberOf(c.id, 'CO'));
  for (const l of loadFeatureCallouts(db, pid)) max = Math.max(max, numberOf(l.calloutId, 'CO'));
  for (const k of loadKeys(db, pid)) if (k.kind === 'link') max = Math.max(max, numberOf(k.id, 'CO'));
  return () => { ++max; setHighWater(db, pid, 'CO', max); return `CO-${String(max).padStart(4, '0')}`; };
}

export interface Carry { callouts: number; kept: number; gone: number }

/**
 * Replaces the callouts of one file with what was just read, and moves the person's links to the new callouts (see the
 * top of this file). Links that find no new callout stay, listed as links whose callout is gone.
 */
export function replaceCallouts(db: DatabaseSync, pid: string, fileId: string, flowOrd: number | null, read: readonly ReadCallout[], nextId: () => string): Carry {
  const old = loadCallouts(db, pid, fileId);
  const occ = (list: readonly { ref: string }[]) => {
    const seen = new Map<string, number>();
    return list.map((c) => { const k = c.ref.toLowerCase(); const n = (seen.get(k) ?? 0) + 1; seen.set(k, n); return n; });
  };
  const oldOcc = occ(old);
  const oldInfo = new Map(old.map((c, i) => [c.id, { c, n: oldOcc[i] }]));
  db.prepare('delete from reqreg_callout where project_id = ? and file_id = ?').run(pid, fileId);

  const ins = db.prepare('insert into reqreg_callout (project_id, id, file_id, flow_ord, ref, text, shape_id, page, ord) values (?,?,?,?,?,?,?,?,?)');
  const newOcc = occ(read);
  const byRef = new Map<string, string>();
  const byShape = new Map<string, string>();
  const newRef = new Map<string, string>();
  const refOrder: { id: string; ref: string }[] = [];
  read.forEach((c, i) => {
    const id = nextId();
    ins.run(pid, id, fileId, flowOrd, c.ref, c.text, c.shapeId, c.page, c.ord);
    if (c.ref) byRef.set(`${c.ref.toLowerCase()}\u0000${newOcc[i]}`, id); else byShape.set(`${c.shapeId}\u0000${c.page}`, id);
    newRef.set(id, c.ref);
    refOrder.push({ id, ref: c.ref.toLowerCase() });
  });

  const keys = new Map(loadKeys(db, pid).filter((k) => k.kind === 'link').map((k) => [k.id, k.file_id]));
  const live = new Set(loadCallouts(db, pid).map((c) => c.id));
  const links = loadFeatureCallouts(db, pid).filter((l) => oldInfo.has(l.calloutId) || (!live.has(l.calloutId) && keys.get(l.calloutId) === fileId));
  links.sort((a, b) => (oldInfo.get(a.calloutId)?.c.ord ?? 1e9) - (oldInfo.get(b.calloutId)?.c.ord ?? 1e9));
  const taken = new Set<string>();
  const move = db.prepare('update reqreg_feature_callout set callout_id = ?, flow_ord = ?, ref = ? where project_id = ? and callout_id = ?');
  const dropKey = db.prepare("delete from reqreg_flow_key where project_id = ? and kind = 'link' and id = ?");
  let kept = 0;
  let gone = 0;
  for (const l of links) {
    const was = oldInfo.get(l.calloutId);
    let target: string | undefined;
    if (was) target = was.c.ref ? byRef.get(`${was.c.ref.toLowerCase()}\u0000${was.n}`) : byShape.get(`${was.c.shapeId}\u0000${was.c.page}`);
    else if (l.ref) target = refOrder.find((x) => x.ref === l.ref.toLowerCase() && !taken.has(x.id))?.id;
    if (target && !taken.has(target)) {
      taken.add(target);
      move.run(target, flowOrd, newRef.get(target) ?? l.ref, pid, l.calloutId);
      dropKey.run(pid, l.calloutId);
      putLinkKey(db, pid, target, fileId);
      kept++;
    } else {
      putLinkKey(db, pid, l.calloutId, fileId);
      if (was) gone++;
    }
  }
  return { callouts: read.length, kept, gone };
}

function matchSentence(flows: readonly RegisterFlow[], m: ReturnType<typeof matchFlow>, keptPerson: RegisterFlow | null | undefined): string {
  if (keptPerson !== undefined) return keptPerson ? `It stays matched to ${flowLabel(keptPerson)}, as a person chose.` : 'It stays not matched to a flow, as a person chose.';
  if (m.ord !== null) {
    const f = flows.find((x) => x.ord === m.ord)!;
    return `Matched to ${flowLabel(f)} by its ${m.by === 'link' ? 'Flow Inventory link' : m.by === 'name' ? 'flow name' : 'flow reference'}.`;
  }
  if (m.several.length) return `Not matched: ${plural(m.several.length, 'Flow Inventory entry fits', 'Flow Inventory entries fit')} its name. Choose the flow it belongs to.`;
  return 'Not matched: no Flow Inventory entry has this file\'s name, reference or link. Choose the flow it belongs to.';
}

export interface UploadInput { bytes: Uint8Array; fileName: string }

/**
 * Reads an uploaded flow file and keeps it. A file with the same name as one already kept replaces it: same id, a
 * person's match kept, callouts read again with the links carried over. Refused files change nothing.
 */
export async function uploadFlowFile(d: FlowDeps, pid: string, actor: FeatureActor, input: UploadInput, rev: number): Promise<FlowWriteResult> {
  const marker = loadFlowMarker(d.db, pid).marker;
  let read;
  try { read = await readFlowFile(input.bytes, input.fileName, marker); } catch (e) {
    if (e instanceof FlowReadError) throw new FlowError('invalid', e.message);
    throw e;
  }
  const dir = flowFilesDir(d.dataDir, pid);
  mkdirSync(dir, { recursive: true });
  const tmp = join(dir, `upload-${randomUUID()}.tmp`);
  writeFileSync(tmp, input.bytes);
  try {
    const done = write(d, pid, rev, () => {
      const flows = loadFlows(d.db, pid);
      const files = resolvedFiles(d.db, pid, flows);
      const existing = files.find((f) => same(f.fileName, input.fileName));
      const id = existing?.id ?? nextFileId(d.db, pid);
      const rawPath = join(dir, `${id}${keptExtension(read.format)}`);
      let ord: number | null;
      let by: FlowMatchBy | null;
      let keptPerson: RegisterFlow | null | undefined;
      const m = matchFlow(input.fileName, flows);
      if (existing && existing.matchedBy === 'person') {
        ord = existing.flowOrd; by = 'person';
        keptPerson = ord === null ? null : flows.find((x) => x.ord === ord) ?? null;
      } else {
        ord = m.ord; by = m.ord === null ? null : m.by;
        putFileKey(d.db, pid, id, ord === null ? null : flows.find((x) => x.ord === ord)!);
      }
      const at = now();
      if (existing) {
        d.db.prepare('update reqreg_flowfile set file_name = ?, sha256 = ?, bytes = ?, raw_path = ?, flow_ord = ?, matched_by = ?, uploaded_at = ?, uploaded_by_role = ? where project_id = ? and id = ?')
          .run(input.fileName, sha256(input.bytes), input.bytes.length, rawPath, ord, by, at, actor.role, pid, id);
      } else {
        d.db.prepare(`insert into reqreg_flowfile (project_id, id, file_name, sha256, bytes, raw_path, flow_ord, matched_by, uploaded_at, uploaded_by_role)
          values (?,?,?,?,?,?,?,?,?,?)`).run(pid, id, input.fileName, sha256(input.bytes), input.bytes.length, rawPath, ord, by, at, actor.role);
      }
      const carry = replaceCallouts(d.db, pid, id, ord, read.callouts, calloutIds(d.db, pid));
      audit(d, actor, pid, existing ? 'reupload' : 'upload', id,
        `Flow file ${id} ${existing ? 'uploaded again' : 'uploaded'}: ${plural(input.bytes.length, 'byte')}, ${plural(read.pages.length, 'page')}, ${plural(read.shapes, 'shape')}, ${plural(carry.callouts, 'callout')}`
        + `${existing ? `, ${plural(carry.kept, 'link')} carried over, ${plural(carry.gone, 'link')} whose callout is gone` : ''}; flow ${ord === null ? 'not matched' : `matched (${by})`}.`);
      return { id, existing: existing ? existing.fileName : null, carry, rawPath, sentence: matchSentence(flows, m, keptPerson) };
    });
    renameSync(tmp, done.value.rawPath);
    const { carry, existing, sentence } = done.value;
    const callouts = `${plural(carry.callouts, 'tech-dev callout')} found on ${plural(read.pages.length || 1, 'page')}`;
    // A file is replaced when its name is the same apart from capitals and spaces at the ends (folders never reach the
    // server). The answer names the file it replaced, and says so plainly when the names are not written the same way.
    const differs = existing !== null && existing !== input.fileName;
    const carried = existing !== null
      ? ` It replaces ${existing}${differs ? ' (the same name apart from capitals or spaces, so it counts as the same file)' : ''}: ${plural(carry.kept, 'link')} to a feature kept${carry.gone ? `, ${plural(carry.gone, 'link')} whose callout is gone listed under Coverage` : ''}.`
      : '';
    return {
      message: `${input.fileName} read: ${callouts}. ${sentence}${carried}`, rev: done.rev, view: flowsView(d.db, pid), warnings: read.warnings,
      ...(existing !== null ? { replaced: existing } : {}),
    };
  } finally {
    if (existsSync(tmp)) rmSync(tmp, { force: true });
  }
}

/** A person matches a file to a Flow Inventory entry (by the ord they saw, guarded by the revision), or to none. */
export function setFileMatch(d: FlowDeps, pid: string, actor: FeatureActor, fileId: string, flowOrd: number | null, rev: number): FlowWriteResult {
  const done = write(d, pid, rev, () => {
    const file = loadFlowFiles(d.db, pid).find((f) => f.id === fileId);
    if (!file) throw new FlowError('not-found', 'There is no such flow file. It may have been removed.');
    const flows = loadFlows(d.db, pid);
    const flow = flowOrd === null ? null : flows.find((f) => f.ord === flowOrd);
    if (flow === undefined) throw new FlowError('invalid', 'There is no such entry in the Flow Inventory. The page has been refreshed.');
    putFileKey(d.db, pid, fileId, flow);
    d.db.prepare("update reqreg_flowfile set flow_ord = ?, matched_by = 'person' where project_id = ? and id = ?").run(flow ? flow.ord : null, pid, fileId);
    resyncFlowOrds(d.db, pid);
    audit(d, actor, pid, 'match', fileId, `Flow file ${fileId} ${flow ? `matched to Flow Inventory row ${flow.rowNo}` : 'set to not matched'} by a person.`);
    return flow ? `${flowLabel(flow)} is now the flow of this file.` : 'The file is now not matched to any flow.';
  });
  return { message: done.value, rev: done.rev, view: flowsView(d.db, pid) };
}

/** Removes a flow file and its callouts. Links to features stay, listed as links whose callout is gone. */
export function removeFlowFile(d: FlowDeps, pid: string, actor: FeatureActor, fileId: string, rev: number): FlowWriteResult {
  const done = write(d, pid, rev, () => {
    const file = loadFlowFiles(d.db, pid).find((f) => f.id === fileId);
    if (!file) throw new FlowError('not-found', 'There is no such flow file. It may have been removed already.');
    const ids = new Set(loadCallouts(d.db, pid, fileId).map((c) => c.id));
    const links = loadFeatureCallouts(d.db, pid).filter((l) => ids.has(l.calloutId));
    for (const l of links) putLinkKey(d.db, pid, l.calloutId, fileId);
    d.db.prepare('delete from reqreg_callout where project_id = ? and file_id = ?').run(pid, fileId);
    d.db.prepare('delete from reqreg_flowfile where project_id = ? and id = ?').run(pid, fileId);
    d.db.prepare("delete from reqreg_flow_key where project_id = ? and kind = 'file' and id = ?").run(pid, fileId);
    audit(d, actor, pid, 'remove', fileId, `Flow file ${fileId} removed with ${plural(ids.size, 'callout')}; ${plural(links.length, 'link')} to features kept and listed as gone.`);
    return { rawPath: file.rawPath, callouts: ids.size, links: links.length };
  });
  try { if (done.value.rawPath.startsWith(flowFilesDir(d.dataDir, pid))) rmSync(done.value.rawPath, { force: true }); } catch { /* the record is gone; a stray file is harmless */ }
  const { callouts, links } = done.value;
  return {
    message: `Flow file removed with ${plural(callouts, 'callout')}.${links ? ` ${plural(links, 'link')} to a feature ${links === 1 ? 'is' : 'are'} kept and listed as ${links === 1 ? 'a link' : 'links'} whose callout is gone.` : ''}`,
    rev: done.rev, view: flowsView(d.db, pid),
  };
}

/**
 * Saves the marker (blank goes back to the default) and reads every kept file again with it, carrying links over.
 * A kept file that cannot be read now keeps its callouts and is named in the answer.
 */
export async function setMarker(d: FlowDeps, pid: string, actor: FeatureActor, marker: string, rev: number): Promise<FlowWriteResult> {
  const m = marker.trim();
  const problem = markerProblem(m);
  if (problem) throw new FlowError('invalid', problem);
  const use = m || DEFAULT_FLOW_MARKER;
  const files = loadFlowFiles(d.db, pid);
  const reads = new Map<string, ReadCallout[]>();
  const failed: string[] = [];
  for (const f of files) {
    try { reads.set(f.id, (await readFlowFile(readFileSync(f.rawPath), f.fileName, use)).callouts); } catch (e) {
      // too many shapes hold the new marker: refuse the change whole rather than keep a mix of old and new callouts
      if (e instanceof FlowReadError && e.kind === 'callouts') {
        throw new FlowError('invalid', `With that marker, ${f.fileName} would have more than ${FLOW_MAX_CALLOUTS.toLocaleString('en-GB')} callouts, the most Flows keeps from one file. Choose a marker that only tech-dev shapes hold. Nothing was changed.`);
      }
      failed.push(f.id);
    }
  }
  const done = write(d, pid, rev, () => {
    saveSetting(d.db, pid, 'flow-marker', m, actor.role);
    const ords = new Map(resolvedFiles(d.db, pid).map((f) => [f.id, f.flowOrd]));
    const next = calloutIds(d.db, pid);
    let callouts = 0; let kept = 0; let gone = 0;
    for (const f of files) {
      const r = reads.get(f.id);
      if (!r) continue;
      const c = replaceCallouts(d.db, pid, f.id, ords.get(f.id) ?? null, r, next);
      callouts += c.callouts; kept += c.kept; gone += c.gone;
    }
    audit(d, actor, pid, 'marker', m ? `${m.length} characters` : 'default',
      `Callout marker ${m ? `set (${m.length} characters)` : 'put back to the default'}; ${plural(reads.size, 'file')} read again: ${plural(callouts, 'callout')}, ${plural(kept, 'link')} carried over, ${plural(gone, 'link')} whose callout is gone${failed.length ? `; ${plural(failed.length, 'file')} could not be read (${failed.join(', ')})` : ''}.`);
    return { callouts, kept, gone };
  });
  const v = done.value;
  return {
    message: `Marker ${m ? 'saved' : 'put back to the default, tech-dev'}. ${plural(reads.size, 'file')} read again: ${plural(v.callouts, 'callout')} found, ${plural(v.kept, 'link')} to a feature kept${v.gone ? `, ${plural(v.gone, 'link')} whose callout is gone` : ''}.${failed.length ? ` ${plural(failed.length, 'file')} could not be read again and ${failed.length === 1 ? 'keeps its' : 'keep their'} callouts: ${failed.join(', ')}.` : ''}`,
    rev: done.rev, view: flowsView(d.db, pid),
  };
}

/** A person links a callout to an existing feature, or clears the link (also the link of a callout that is gone). */
export function linkCallout(d: FlowDeps, pid: string, actor: FeatureActor, calloutId: string, featureId: string | null, rev: number): FlowWriteResult {
  const done = write(d, pid, rev, () => {
    const callout = loadCallouts(d.db, pid).find((c) => c.id === calloutId);
    const link = loadFeatureCallouts(d.db, pid).find((l) => l.calloutId === calloutId);
    if (featureId === null) {
      if (!link) throw new FlowError('not-found', 'This callout has no feature linked. The page has been refreshed.');
      d.db.prepare('delete from reqreg_feature_callout where project_id = ? and callout_id = ?').run(pid, calloutId);
      d.db.prepare("delete from reqreg_flow_key where project_id = ? and kind = 'link' and id = ?").run(pid, calloutId);
      audit(d, actor, pid, 'unlink', calloutId, `Callout ${calloutId}${callout ? '' : ' (gone)'} unlinked from feature ${link.featureId}.`);
      return `The link of ${callout?.ref || 'the callout'} to ${link.featureId} is removed.`;
    }
    if (!callout) throw new FlowError('not-found', 'There is no such callout. The file may have been uploaded again or removed. The page has been refreshed.');
    const feature = loadFeatures(d.db, pid).find((f) => f.id === featureId);
    if (!feature) throw new FlowError('not-found', `There is no feature ${featureId}. It may have been deleted or merged.`);
    linkTo(d.db, pid, actor.role, callout.id, callout.fileId, callout.flowOrd, callout.ref, feature.id);
    audit(d, actor, pid, 'link', calloutId, `Callout ${calloutId} of flow file ${callout.fileId} linked to feature ${feature.id}${link ? ` (was ${link.featureId})` : ''}.`);
    return `${callout.ref || 'The callout with no reference'} is linked to ${feature.id}.`;
  });
  return { message: done.value, rev: done.rev, view: flowsView(d.db, pid) };
}

function linkTo(db: DatabaseSync, pid: string, role: string, calloutId: string, fileId: string, flowOrd: number | null, ref: string, featureId: string): void {
  db.prepare(`insert into reqreg_feature_callout (project_id, flow_ord, ref, callout_id, feature_id, by_role, at) values (?,?,?,?,?,?,?)
    on conflict(project_id, callout_id) do update set flow_ord = excluded.flow_ord, ref = excluded.ref, feature_id = excluded.feature_id, by_role = excluded.by_role, at = excluded.at`)
    .run(pid, flowOrd, ref, calloutId, featureId, role, now());
  putLinkKey(db, pid, calloutId, fileId);
}

export interface NewFeatureInput { rowIds: string[]; name?: string; anchor?: string }

/**
 * A person makes a feature from a callout: the chosen rows go to a new feature through features.ts (its checks, its id,
 * its audit), named after the callout unless a name is given, and the callout is linked to it. One transaction.
 */
export function featureFromCallout(d: FlowDeps, pid: string, actor: FeatureActor, calloutId: string, input: NewFeatureInput, rev: number): FlowWriteResult {
  const done = write(d, pid, rev, () => {
    const callout = loadCallouts(d.db, pid).find((c) => c.id === calloutId);
    if (!callout) throw new FlowError('not-found', 'There is no such callout. The file may have been uploaded again or removed. The page has been refreshed.');
    const link = loadFeatureCallouts(d.db, pid).find((l) => l.calloutId === calloutId);
    if (link && loadFeatures(d.db, pid).some((f) => f.id === link.featureId)) {
      throw new FlowError('conflict', `This callout is already linked to ${link.featureId}. Remove that link first if it belongs to a new feature.`);
    }
    const name = (input.name ?? '').trim() || nameFromCallout(callout.text) || callout.ref || 'Feature from a flow callout';
    let made;
    try {
      made = createFeature(d, pid, actor, { name, rowIds: input.rowIds, anchor: input.anchor });
    } catch (e) {
      if (e instanceof FeatureError) throw new FlowError(e.code, e.message);
      throw e;
    }
    linkTo(d.db, pid, actor.role, callout.id, callout.fileId, callout.flowOrd, callout.ref, made.value.id);
    audit(d, actor, pid, 'link', calloutId, `Callout ${calloutId} of flow file ${callout.fileId} linked to the new feature ${made.value.id} (${plural(made.value.rowIds.length, 'row')}).`);
    return { feature: made.value, ref: callout.ref };
  });
  const { feature: f, ref } = done.value;
  return { message: `Feature ${f.id} made with ${plural(f.rowIds.length, 'row')} and linked to ${ref ? `callout ${ref}` : 'the callout with no reference'}.`, rev: done.rev, view: flowsView(d.db, pid), featureId: f.id };
}
