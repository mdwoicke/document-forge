// Human edits (overlays keyed by block id), conflict detection against regenerated content, and versioned snapshots.
import { createHash, randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { Ctx } from '../context.ts';
import type { DocBlock, DocModel, DocSnapshot, DocType } from '../../../shared/types.ts';
import { loadGraph, type Graph } from './graph.ts';
import { renderFromGraph, finalizeModel } from './registry.ts';

/**
 * A block as served to the UI. Local extension of the contract's DocBlock: `edited` on every block type (the contract
 * only has it on paragraphs), and on a conflict the regenerated content beside the human text.
 */
export type ServedBlock = DocBlock & { edited?: boolean; conflict?: boolean; generated?: DocBlock; editedBy?: string; editedAt?: string };

export interface DocConflict { blockId: string; human: DocBlock; generated: DocBlock; editedBy: string; editedAt: string }

const ready = new WeakSet<DatabaseSync>();

export function ensureDocTables(db: DatabaseSync): void {
  if (ready.has(db)) return;
  db.exec(`
    create table if not exists doc_edits (
      project_id text not null, doc_type text not null, block_id text not null,
      content text not null, base_hash text not null, by text not null, at text not null,
      primary key (project_id, doc_type, block_id)
    );
    create table if not exists doc_snapshots (
      id text primary key, project_id text not null, doc_type text not null, version integer not null,
      model text not null, content_hash text not null, note text not null default '',
      created_by text not null, created_at text not null,
      unique (project_id, doc_type, version)
    );
  `);
  ready.add(db);
}

// ---------- hashing ----------

function stable(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stable).join(',')}]`;
  if (v && typeof v === 'object') {
    return `{${Object.keys(v as object).filter((k) => (v as Record<string, unknown>)[k] !== undefined).sort()
      .map((k) => `${JSON.stringify(k)}:${stable((v as Record<string, unknown>)[k])}`).join(',')}}`;
  }
  return JSON.stringify(v);
}

/** Hash of a block's generated content (ignores the overlay fields). */
export function hashBlock(b: DocBlock): string {
  const { edited: _e, conflict: _c, generated: _g, editedBy: _b, editedAt: _a, ...rest } = b as ServedBlock;
  return createHash('sha256').update(stable(rest)).digest('hex');
}

export function hashBlocks(blocks: DocBlock[]): string {
  return createHash('sha256').update(stable(blocks.map((b) => {
    const { generated: _g, editedBy: _b, editedAt: _a, conflict: _c, ...rest } = b as ServedBlock;
    return rest;
  }))).digest('hex');
}

// ---------- edits ----------

interface EditRow { block_id: string; content: string; base_hash: string; by: string; at: string }

function editRows(ctx: Ctx, projectId: string, type: DocType): EditRow[] {
  ensureDocTables(ctx.db);
  return ctx.db.prepare('select block_id, content, base_hash, by, at from doc_edits where project_id = ? and doc_type = ?')
    .all(projectId, type) as unknown as EditRow[];
}

/** Overlay human edits onto a freshly rendered model. Edits whose block no longer exists are kept but not shown. */
export function applyEdits(model: DocModel, rows: EditRow[], g: Graph): DocModel {
  const byId = new Map(rows.map((r) => [r.block_id, r] as const));
  const blocks = model.blocks.map((gen) => {
    const row = byId.get(gen.id);
    if (!row) return gen;
    const human = { ...(JSON.parse(row.content) as DocBlock), id: gen.id } as ServedBlock;
    human.edited = true;
    human.editedBy = row.by;
    human.editedAt = row.at;
    if (hashBlock(gen) !== row.base_hash) {
      human.conflict = true;
      human.generated = gen;
    }
    return human as DocBlock;
  });
  return finalizeModel({ ...model, blocks }, g);
}

function projectIdOf(ctx: Ctx, projectId: string): string {
  const p = ctx.repo.getProject(projectId);
  if (!p) throw new DocError('not-found', 'That project does not exist.');
  return p.id;
}

export class DocError extends Error {
  code: 'not-found' | 'invalid' | 'conflict';
  constructor(code: 'not-found' | 'invalid' | 'conflict', message: string) {
    super(message);
    this.code = code;
  }
}

/** The live document: rendered from the graph, human edits overlaid, version set from the snapshots. */
export function getDoc(ctx: Ctx, projectId: string, type: DocType, graph?: Graph): DocModel {
  const g = graph ?? loadGraph(ctx, projectId);
  const pid = g.project.id;
  const model = applyEdits(renderFromGraph(g, type), editRows(ctx, pid, type), g);
  const latest = latestSnapshot(ctx, pid, type);
  let version = 1;
  if (latest) version = latest.content_hash === hashBlocks(model.blocks) ? latest.version : latest.version + 1;
  const high = deletedHigh(ctx, pid, type);
  if (high >= version && !(latest && latest.content_hash === hashBlocks(model.blocks))) version = high + 1;
  return { ...model, version };
}

/** Validate an edited block against the generated block it replaces. Returns the content to store. */
export function validateEdit(generated: DocBlock, input: unknown): DocBlock {
  const raw = (input && typeof input === 'object' && 'block' in (input as object) ? (input as { block: unknown }).block : input) as Record<string, unknown> | undefined;
  if (!raw || typeof raw !== 'object') throw new DocError('invalid', 'Send the edited block as JSON.');
  const t = (raw.t ?? generated.t) as string;
  if (t !== generated.t) throw new DocError('invalid', `This block is a ${generated.t} block and cannot be changed into a ${t} block.`);
  const str = (v: unknown, what: string): string => {
    if (typeof v !== 'string') throw new DocError('invalid', `The ${what} must be text.`);
    return v;
  };
  const refsOf = (v: unknown): string[] | undefined => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : undefined);
  const g = generated;
  switch (g.t) {
    case 'h': return { id: g.id, t: 'h', level: g.level, text: str(raw.text ?? g.text, 'heading text') };
    case 'p': {
      const b: DocBlock = { id: g.id, t: 'p', text: str(raw.text ?? g.text, 'paragraph text') };
      const refs = refsOf(raw.refs) ?? g.refs;
      if (refs?.length) b.refs = refs;
      const assumption = typeof raw.assumption === 'boolean' ? raw.assumption : g.assumption;
      if (assumption) b.assumption = true;
      return b;
    }
    case 'callout': {
      const tone = raw.tone ?? g.tone;
      if (!['question', 'assumption', 'risk', 'info'].includes(tone as string)) throw new DocError('invalid', 'The callout tone must be question, assumption, risk or info.');
      const b: DocBlock = { id: g.id, t: 'callout', tone: tone as 'info', text: str(raw.text ?? g.text, 'callout text') };
      const refs = refsOf(raw.refs) ?? g.refs;
      if (refs?.length) b.refs = refs;
      return b;
    }
    case 'list': {
      const items = raw.items ?? g.items;
      if (!Array.isArray(items)) throw new DocError('invalid', 'A list block needs an items array.');
      return {
        id: g.id, t: 'list', ordered: typeof raw.ordered === 'boolean' ? raw.ordered : g.ordered,
        items: items.map((i: unknown) => {
          const it = (typeof i === 'string' ? { text: i } : i) as Record<string, unknown>;
          const out: { text: string; refs?: string[]; assumption?: boolean } = { text: str(it?.text, 'list item text') };
          const refs = refsOf(it.refs);
          if (refs?.length) out.refs = refs;
          if (it.assumption === true) out.assumption = true;
          return out;
        }),
      };
    }
    case 'table': {
      const columns = raw.columns ?? g.columns;
      const rows = raw.rows ?? g.rows;
      if (!Array.isArray(columns) || !Array.isArray(rows)) throw new DocError('invalid', 'A table block needs columns and rows arrays.');
      const cols = columns.map((c: unknown) => str(c, 'column name'));
      return {
        id: g.id, t: 'table', columns: cols,
        rows: rows.map((r: unknown) => {
          const row = r as Record<string, unknown>;
          if (!row || !Array.isArray(row.cells)) throw new DocError('invalid', 'Every table row needs a cells array.');
          const out: { cells: string[]; refs?: string[]; assumption?: boolean; tag?: string } = { cells: cols.map((_, i) => String((row.cells as unknown[])[i] ?? '')) };
          const refs = refsOf(row.refs);
          if (refs?.length) out.refs = refs;
          if (row.assumption === true) out.assumption = true;
          if (typeof row.tag === 'string' && row.tag) out.tag = row.tag;
          return out;
        }),
      };
    }
    case 'mermaid': {
      const b: DocBlock = { id: g.id, t: 'mermaid', code: str(raw.code ?? g.code, 'diagram source') };
      if (g.refs?.length) b.refs = g.refs;
      if (g.flowId) b.flowId = g.flowId;
      return b;
    }
  }
}

export function putEdit(ctx: Ctx, projectId: string, type: DocType, blockId: string, input: unknown, by: string): DocModel {
  const g = loadGraph(ctx, projectId);
  const generated = renderFromGraph(g, type).blocks.find((b) => b.id === blockId);
  if (!generated) throw new DocError('not-found', `The block ${blockId} is not in the current ${type} document. It may have been removed when the graph changed.`);
  const content = validateEdit(generated, input);
  ensureDocTables(ctx.db);
  ctx.db.prepare(`insert into doc_edits (project_id, doc_type, block_id, content, base_hash, by, at) values (?, ?, ?, ?, ?, ?, ?)
    on conflict (project_id, doc_type, block_id) do update set content = excluded.content, base_hash = excluded.base_hash, by = excluded.by, at = excluded.at`)
    .run(g.project.id, type, blockId, JSON.stringify(content), hashBlock(generated), by, new Date().toISOString());
  return getDoc(ctx, projectId, type, g);
}

/** Remove a human edit (revert to generated). Returns false when there was no edit. */
export function revertEdit(ctx: Ctx, projectId: string, type: DocType, blockId: string): boolean {
  ensureDocTables(ctx.db);
  const r = ctx.db.prepare('delete from doc_edits where project_id = ? and doc_type = ? and block_id = ?').run(projectIdOf(ctx, projectId), type, blockId);
  return Number(r.changes) > 0;
}

export function listConflicts(ctx: Ctx, projectId: string, type: DocType): DocConflict[] {
  return getDoc(ctx, projectId, type).blocks
    .map((b) => b as ServedBlock)
    .filter((b) => b.conflict && b.generated)
    .map((b) => {
      const { generated, conflict: _c, edited: _e, editedBy, editedAt, ...human } = b;
      return { blockId: b.id, human: human as DocBlock, generated: generated!, editedBy: editedBy ?? '', editedAt: editedAt ?? '' };
    });
}

/** Resolve a conflict: `accept` takes the regenerated content (drops the edit); `keep` keeps the human text against the new base. */
export function resolveConflict(ctx: Ctx, projectId: string, type: DocType, blockId: string, action: 'accept' | 'keep'): DocModel {
  const g = loadGraph(ctx, projectId);
  const generated = renderFromGraph(g, type).blocks.find((b) => b.id === blockId);
  ensureDocTables(ctx.db);
  const row = ctx.db.prepare('select base_hash from doc_edits where project_id = ? and doc_type = ? and block_id = ?').get(g.project.id, type, blockId) as { base_hash: string } | undefined;
  if (!row || !generated) throw new DocError('not-found', `There is no edit on block ${blockId} to resolve.`);
  if (row.base_hash === hashBlock(generated)) throw new DocError('conflict', `The edit on block ${blockId} has no conflict to resolve.`);
  if (action === 'accept') ctx.db.prepare('delete from doc_edits where project_id = ? and doc_type = ? and block_id = ?').run(g.project.id, type, blockId);
  else ctx.db.prepare('update doc_edits set base_hash = ? where project_id = ? and doc_type = ? and block_id = ?').run(hashBlock(generated), g.project.id, type, blockId);
  return getDoc(ctx, projectId, type, g);
}

// ---------- snapshots ----------

interface SnapRow { id: string; version: number; content_hash: string; note: string; created_by: string; created_at: string; model?: string }

function latestSnapshot(ctx: Ctx, projectId: string, type: DocType): SnapRow | undefined {
  ensureDocTables(ctx.db);
  return ctx.db.prepare('select id, version, content_hash, note, created_by, created_at from doc_snapshots where project_id = ? and doc_type = ? order by version desc limit 1')
    .get(projectId, type) as SnapRow | undefined;
}

const toSnapshot = (type: DocType, r: SnapRow): DocSnapshot => ({ id: r.id, docType: type, version: r.version, createdAt: r.created_at, createdBy: r.created_by, note: r.note });

export function createSnapshot(ctx: Ctx, projectId: string, type: DocType, by: string, note = ''): DocSnapshot {
  const g = loadGraph(ctx, projectId);
  const pid = g.project.id;
  return ctx.repo.transaction(() => {
    const live = getDoc(ctx, pid, type, g);
    // A deleted snapshot's number is never given to a new one.
    const version = Math.max(latestSnapshot(ctx, pid, type)?.version ?? 0, deletedHigh(ctx, pid, type)) + 1;
    const model: DocModel = { ...live, version };
    const row: SnapRow = { id: randomUUID(), version, content_hash: hashBlocks(live.blocks), note: note.slice(0, 500), created_by: by, created_at: new Date().toISOString() };
    ctx.db.prepare('insert into doc_snapshots (id, project_id, doc_type, version, model, content_hash, note, created_by, created_at) values (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(row.id, pid, type, version, JSON.stringify(model), row.content_hash, row.note, by, row.created_at);
    return toSnapshot(type, row);
  });
}

export function listSnapshots(ctx: Ctx, projectId: string, type: DocType): DocSnapshot[] {
  ensureDocTables(ctx.db);
  const rows = ctx.db.prepare('select id, version, content_hash, note, created_by, created_at from doc_snapshots where project_id = ? and doc_type = ? order by version desc')
    .all(projectIdOf(ctx, projectId), type) as unknown as SnapRow[];
  return rows.map((r) => toSnapshot(type, r));
}

const highKey = (pid: string, type: DocType) => `doc-snapshot-deleted-high:${pid}:${type}`;
export function deletedHigh(ctx: Ctx, pid: string, type: DocType): number {
  const n = Number(ctx.repo.getSetting<number>(highKey(pid, type), 0));
  return Number.isFinite(n) ? n : 0;
}

/** Delete a saved snapshot (cannot be undone). Returns the snapshot as it was, or undefined when there is none. */
export function deleteSnapshot(ctx: Ctx, projectId: string, type: DocType, version: number): DocSnapshot | undefined {
  ensureDocTables(ctx.db);
  const pid = projectIdOf(ctx, projectId);
  const r = ctx.db.prepare('select id, version, content_hash, note, created_by, created_at from doc_snapshots where project_id = ? and doc_type = ? and version = ?')
    .get(pid, type, version) as SnapRow | undefined;
  if (!r) return undefined;
  ctx.repo.transaction(() => {
    ctx.db.prepare('delete from doc_snapshots where id = ?').run(r.id);
    if (version > deletedHigh(ctx, pid, type)) ctx.repo.setSetting(highKey(pid, type), version);
  });
  return toSnapshot(type, r);
}

export function getSnapshot(ctx: Ctx, projectId: string, type: DocType, version: number): DocModel | undefined {
  ensureDocTables(ctx.db);
  const r = ctx.db.prepare('select model from doc_snapshots where project_id = ? and doc_type = ? and version = ?')
    .get(projectIdOf(ctx, projectId), type, version) as { model: string } | undefined;
  return r ? (JSON.parse(r.model) as DocModel) : undefined;
}
