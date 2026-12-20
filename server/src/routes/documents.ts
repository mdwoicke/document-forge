// Documents API: render, edit per block, resolve conflicts, snapshot, export, and the whole-package zip.
import express from 'express';
import type { Express, Request, Response } from 'express';
import type { Ctx, Register } from '../context.ts';
import { WRITE } from '../context.ts';
import type { DocType, ExportFormat, FlowData, GraphNode } from '../../../shared/types.ts';
import { DOC_TYPES, docMeta, isDocType } from '../docs/registry.ts';
import { loadGraph } from '../docs/graph.ts';
import { exportFlows } from '../docs/uploads.ts';
import {
  ensureDocTables, getDoc, putEdit, revertEdit, listConflicts, resolveConflict, createSnapshot, listSnapshots, getSnapshot, deleteSnapshot,
  DocError, type ServedBlock,
} from '../docs/store.ts';
import { exportDoc, exportFileName, MIME } from '../export/index.ts';
import { exportPackage } from '../export/package.ts';
import { flowsToDrawio } from '../export/drawio.ts';
import { allPins } from '../flows/pins.ts';
import { listMoves } from '../flows/moves.ts';

const FORMATS: ExportFormat[] = ['docx', 'xlsx', 'pdf', 'md', 'drawio', 'csv'];

function contentDisposition(fileName: string): string {
  const ascii = fileName.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(fileName)}`;
}

export const register: Register = (app: Express, ctx: Ctx) => {
  ensureDocTables(ctx.db);
  const json = express.json({ limit: '2mb' });
  const any = ctx.requireRole();
  const write = ctx.requireRole(...WRITE);

  /** Resolve :p and :type, or respond with 404 and return undefined. */
  const target = (req: Request, res: Response): { projectId: string; projectKey: string; projectName: string; type: DocType } | undefined => {
    const project = ctx.project(req, res);
    if (!project) return undefined;
    const type = String(req.params.type);
    if (!isDocType(type)) {
      ctx.fail(res, 'not-found', `There is no document type called "${type}". See GET /api/doc-types for the list.`);
      return undefined;
    }
    return { projectId: project.id, projectKey: project.key, projectName: project.name, type };
  };
  const failDoc = (res: Response, err: unknown): void => {
    if (err instanceof DocError) ctx.fail(res, err.code, err.message);
    else throw err;
  };
  const audit = (req: Request, projectId: string, action: string, targetId: string, detail?: string) => {
    const u = ctx.user(req);
    ctx.repo.audit({ userId: u.id, userName: u.displayName, projectId, action, target: targetId, detail });
  };

  app.get('/api/doc-types', any, ctx.h((_req, res) => { res.json(DOC_TYPES); }));

  // Summary of every document for the project: version, staleness, edits and open conflicts.
  app.get('/api/projects/:p/documents', any, ctx.h((req, res) => {
    const project = ctx.project(req, res);
    if (!project) return;
    const g = loadGraph(ctx, project.id);
    res.json(DOC_TYPES.map((m) => {
      const d = getDoc(ctx, project.id, m.type, g);
      return {
        ...m, title: d.title, version: d.version, stale: d.stale, staleRefs: d.staleRefs, stats: d.stats,
        conflicts: d.blocks.filter((b) => (b as ServedBlock).conflict).length,
      };
    }));
  }));

  app.get('/api/projects/:p/documents/:type', any, ctx.h((req, res) => {
    const t = target(req, res);
    if (!t) return;
    res.json(getDoc(ctx, t.projectId, t.type));
  }));

  app.put('/api/projects/:p/documents/:type/blocks/:blockId', write, json, ctx.h((req, res) => {
    const t = target(req, res);
    if (!t) return;
    const blockId = String(req.params.blockId);
    try {
      const model = putEdit(ctx, t.projectId, t.type, blockId, req.body, ctx.user(req).id);
      audit(req, t.projectId, 'document.edit', `${t.type}:${blockId}`);
      res.json(model);
    } catch (err) { failDoc(res, err); }
  }));

  app.delete('/api/projects/:p/documents/:type/blocks/:blockId', write, ctx.h((req, res) => {
    const t = target(req, res);
    if (!t) return;
    const blockId = String(req.params.blockId);
    if (!revertEdit(ctx, t.projectId, t.type, blockId)) {
      ctx.fail(res, 'not-found', `Block ${blockId} has no edit to revert.`);
      return;
    }
    audit(req, t.projectId, 'document.revert', `${t.type}:${blockId}`);
    res.json(getDoc(ctx, t.projectId, t.type));
  }));

  app.get('/api/projects/:p/documents/:type/conflicts', any, ctx.h((req, res) => {
    const t = target(req, res);
    if (!t) return;
    res.json(listConflicts(ctx, t.projectId, t.type));
  }));

  app.post('/api/projects/:p/documents/:type/conflicts/:blockId/:action', write, ctx.h((req, res) => {
    const t = target(req, res);
    if (!t) return;
    const action = String(req.params.action);
    if (action !== 'accept' && action !== 'keep') {
      ctx.fail(res, 'not-found', 'Use accept (take the regenerated text) or keep (keep the human edit).');
      return;
    }
    const blockId = String(req.params.blockId);
    try {
      const model = resolveConflict(ctx, t.projectId, t.type, blockId, action);
      audit(req, t.projectId, action === 'accept' ? 'document.conflict.accept-generated' : 'document.conflict.keep-edit', `${t.type}:${blockId}`);
      res.json(model);
    } catch (err) { failDoc(res, err); }
  }));

  app.post('/api/projects/:p/documents/:type/snapshots', write, json, ctx.h((req, res) => {
    const t = target(req, res);
    if (!t) return;
    const note = typeof req.body?.note === 'string' ? req.body.note : '';
    const snap = createSnapshot(ctx, t.projectId, t.type, ctx.user(req).id, note);
    audit(req, t.projectId, 'document.snapshot', `${t.type}:v${snap.version}`, note || undefined);
    res.status(201).json(snap);
  }));

  app.get('/api/projects/:p/documents/:type/snapshots', any, ctx.h((req, res) => {
    const t = target(req, res);
    if (!t) return;
    res.json(listSnapshots(ctx, t.projectId, t.type));
  }));

  app.get('/api/projects/:p/documents/:type/snapshots/:version', any, ctx.h((req, res) => {
    const t = target(req, res);
    if (!t) return;
    const model = getSnapshot(ctx, t.projectId, t.type, Number(req.params.version));
    if (!model) { ctx.fail(res, 'not-found', `Version ${String(req.params.version)} of this document has not been saved.`); return; }
    res.json(model);
  }));

  // Delete a saved snapshot (cannot be undone). Its version number is not reused.
  app.delete('/api/projects/:p/documents/:type/snapshots/:version', write, ctx.h((req, res) => {
    const t = target(req, res);
    if (!t) return;
    const version = Number(req.params.version);
    const snap = Number.isInteger(version) && version > 0 ? deleteSnapshot(ctx, t.projectId, t.type, version) : undefined;
    if (!snap) { ctx.fail(res, 'not-found', `Version ${String(req.params.version)} of this document has not been saved.`); return; }
    audit(req, t.projectId, 'document.snapshot-delete', `${t.type}:v${snap.version}`, 'Saved version deleted.');
    res.json({ ok: true });
  }));

  // ?format=docx|xlsx|pdf|md|drawio|csv, optional &version=n to export a saved snapshot instead of the live document.
  // With format=drawio, &pins=1 draws the impact pins (flows/pins.ts) on each future-state flow; without it the file is unchanged.
  app.get('/api/projects/:p/documents/:type/export', any, ctx.h(async (req, res) => {
    const t = target(req, res);
    if (!t) return;
    const format = String(req.query.format ?? 'docx') as ExportFormat;
    const meta = docMeta(t.type);
    if (!FORMATS.includes(format) || !meta.formats.includes(format)) {
      ctx.fail(res, 'invalid', `${meta.title} can be exported as ${meta.formats.join(', ')}, not "${format}".`);
      return;
    }
    let model;
    if (req.query.version !== undefined) {
      model = getSnapshot(ctx, t.projectId, t.type, Number(req.query.version));
      if (!model) { ctx.fail(res, 'not-found', `Version ${String(req.query.version)} of this document has not been saved.`); return; }
    } else {
      model = getDoc(ctx, t.projectId, t.type);
    }
    const graph = loadGraph(ctx, t.projectId);
    const flows = exportFlows(graph) as GraphNode<FlowData>[];
    const withPins = format === 'drawio' && ['1', 'true', 'yes'].includes(String(req.query.pins ?? '').toLowerCase());
    let out;
    try {
      if (withPins) {
        if (!flows.length) throw new Error('This document has no process flows to export as draw.io.');
        const pins = new Map(allPins(graph, listMoves(ctx.db, t.projectId)).flows.map((fp) => [fp.flowId, fp] as const));
        out = { buffer: Buffer.from(flowsToDrawio(flows, pins), 'utf8'), fileName: exportFileName(model, t.projectKey, 'drawio'), mime: MIME.drawio };
      } else out = await exportDoc(model, format, { projectName: t.projectName, projectKey: t.projectKey, flows });
    } catch (err) {
      ctx.fail(res, 'invalid', err instanceof Error ? err.message : String(err));
      return;
    }
    audit(req, t.projectId, 'document.export', `${t.type}:v${model.version}`, withPins ? `${format} with pins` : format);
    res.setHeader('Content-Type', out.mime);
    res.setHeader('Content-Disposition', contentDisposition(out.fileName || exportFileName(model, t.projectKey, format)));
    res.send(out.buffer);
  }));

  app.get('/api/projects/:p/export/package', any, ctx.h(async (req, res) => {
    const project = ctx.project(req, res);
    if (!project) return;
    const out = await exportPackage(ctx, project.id);
    audit(req, project.id, 'document.export-package', project.key, `${out.files.length} files`);
    res.setHeader('Content-Type', out.mime);
    res.setHeader('Content-Disposition', contentDisposition(out.fileName));
    res.send(out.buffer);
  }));
};

export default register;
