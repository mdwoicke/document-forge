// Share packs: documents for one audience (a role, an outside party or the document's author) that ask for specific
// answers and carry a reference so the reply can be matched back (shared/share.ts). The app never sends anything:
// it prepares the file, the covering email text and an unsent .eml draft; a person sends them. No model calls.
// The four /replies routes live in routes/share-replies.ts.
import express from 'express';
import type { Request, Response } from 'express';
import { z } from 'zod';
import type { Ctx, Register } from '../context.ts';
import { REVIEW } from '../context.ts';
import type { Project } from '../../../shared/types.ts';
import type { PackModel, SharePack } from '../../../shared/share.ts';
import { loadGraph } from '../docs/graph.ts';
import { exportDoc } from '../export/index.ts';
import { ensurePackTable, createPack, getPack, listPacks, updatePack, deletePack } from '../share/store.ts';
import { applyEdits, buildPack, packModel, ShareError, PACK_KINDS } from '../share/build.ts';
import { packOffers, itemsOut } from '../share/offers.ts';
import { candidates } from '../share/build.ts';
import { packEmail, packEml, packFileName } from '../share/email.ts';

const DATE = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date like 2027-01-31.');
const text = (max: number) => z.string().max(max);
const edits = z.object({
  header: z.object({ title: text(200).optional(), ask: text(1000).optional(), howToReply: z.array(text(500)).max(8).optional(), note: text(2000).optional() }).strict().optional(),
  blocks: z.record(z.string(), text(4000)).optional(),
  cells: z.record(z.string(), text(4000)).optional(),
}).strict();
const newPack = z.object({
  kind: z.enum(PACK_KINDS as [string, ...string[]]),
  audienceKey: z.string().min(1).max(200),
  refs: z.array(z.string().min(1).max(100)).max(500).optional(),
  replyBy: DATE.optional().or(z.literal('')),
  note: text(2000).optional(),
  from: text(120).optional(),
  edits: edits.optional(),
});
const updateBody = z.object({
  refs: z.array(z.string().min(1).max(100)).max(500).optional(),
  replyBy: DATE.optional().or(z.literal('')),
  note: text(2000).optional(),
  from: text(120).optional(),
  edits: edits.optional(),
  status: z.enum(['prepared', 'reply-imported', 'closed']).optional(),
}).strict();
const FORMATS = ['docx', 'pdf', 'xlsx', 'eml'] as const;

function contentDisposition(fileName: string): string {
  const ascii = fileName.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(fileName)}`;
}
const clean = (s?: string) => (s ?? '').trim() || undefined;

export const register: Register = (app, ctx: Ctx) => {
  ensurePackTable(ctx);
  const json = express.json({ limit: '1mb' });
  const any = ctx.requireRole();
  const review = ctx.requireRole(...REVIEW);
  const base = '/api/projects/:p/share';

  const audit = (req: Request, action: string, projectId: string, target: string, detail: string) => {
    const u = ctx.user(req);
    ctx.repo.audit({ userId: u.id, userName: u.displayName, projectId, action, target, detail });
  };
  const refuse = (res: Response, e: unknown) => {
    if (e instanceof ShareError) return ctx.fail(res, e.code, e.message);
    throw e;
  };
  const invalid = (res: Response, err: z.ZodError) => ctx.fail(res, 'invalid', err.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; '));
  const packOf = (req: Request, res: Response, p: Project): SharePack | undefined => {
    const pack = getPack(ctx, p.id, String(req.params.id));
    if (!pack) ctx.fail(res, 'not-found', `There is no pack ${String(req.params.id)} in this project.`);
    return pack;
  };

  app.get(base, any, ctx.h((req, res) => {
    const p = ctx.project(req, res);
    if (!p) return;
    const packs = listPacks(ctx, p.id);
    res.json({ offers: packOffers(loadGraph(ctx, p.id), packs), packs });
  }));

  // Read (and edit) a pack before saving it. Nothing is stored.
  app.post(`${base}/preview`, any, json, ctx.h((req, res) => {
    const p = ctx.project(req, res);
    if (!p) return;
    const body = newPack.safeParse(req.body ?? {});
    if (!body.success) return invalid(res, body.error);
    const b = body.data;
    try {
      const built = buildPack(loadGraph(ctx, p.id), {
        kind: b.kind as SharePack['kind'], audienceKey: b.audienceKey, refs: b.refs, ref: `${p.key}-PK-NEW`, projectName: p.name, projectId: p.id,
        date: new Date().toISOString(), replyBy: clean(b.replyBy), note: clean(b.note), from: clean(b.from),
      });
      res.json(applyEdits(built.model, b.edits).model);
    } catch (e) { refuse(res, e); }
  }));

  app.post(`${base}/packs`, review, json, ctx.h((req, res) => {
    const p = ctx.project(req, res);
    if (!p) return;
    const body = newPack.safeParse(req.body ?? {});
    if (!body.success) return invalid(res, body.error);
    const b = body.data;
    try {
      const g = loadGraph(ctx, p.id);
      // Without a chosen list, an item already in another pack not yet closed is left out, so one question is not
      // sent twice (a person's combined pack and a party's pack can both carry it). Naming refs sends them anyway.
      let refs = b.refs;
      if (!refs) {
        const out = itemsOut(listPacks(ctx, p.id));
        const offered = candidates(g, b.kind as SharePack['kind']).find((c) => c.key === b.audienceKey);
        if (offered) {
          const fresh = offered.items.filter((i) => !out.has(i.ref.toUpperCase()));
          if (!fresh.length) {
            const where = [...new Set(offered.items.map((i) => out.get(i.ref.toUpperCase())))].join(', ');
            return ctx.fail(res, 'conflict', `Everything on offer for ${offered.label} is already in ${where}. Choose the items again to send them a second time.`);
          }
          if (fresh.length < offered.items.length) refs = fresh.map((i) => i.ref);
        }
      }
      const built = buildPack(g, {
        kind: b.kind as SharePack['kind'], audienceKey: b.audienceKey, refs, ref: `${p.key}-PK-NEW`, projectName: p.name, projectId: p.id,
        date: new Date().toISOString(), replyBy: clean(b.replyBy), note: clean(b.note), from: clean(b.from),
      });
      const u = ctx.user(req);
      const title = clean(b.edits?.header?.title) ?? built.model.pack.title;
      const pack = createPack(ctx, {
        projectId: p.id, kind: b.kind as SharePack['kind'], audienceKey: b.audienceKey, audienceLabel: built.audienceLabel, title,
        replyBy: clean(b.replyBy), note: clean(b.note), from: clean(b.from), items: built.items, createdBy: u.displayName, edits: b.edits,
      });
      // the audit entry names the kind, audience (a role or party) and count, never the question text
      audit(req, 'share.pack-create', p.id, pack.id, `Prepared a ${pack.kind} pack for ${pack.audienceLabel} with ${pack.items.length} item${pack.items.length === 1 ? '' : 's'}${pack.edits ? ', with wording edits' : ''}.`);
      res.status(201).json(pack);
    } catch (e) { refuse(res, e); }
  }));

  app.get(`${base}/packs/:id`, any, ctx.h((req, res) => {
    const p = ctx.project(req, res);
    if (!p) return;
    const pack = packOf(req, res, p);
    if (pack) res.json(pack);
  }));

  app.put(`${base}/packs/:id`, review, json, ctx.h((req, res) => {
    const p = ctx.project(req, res);
    if (!p) return;
    const pack = packOf(req, res, p);
    if (!pack) return;
    const body = updateBody.safeParse(req.body ?? {});
    if (!body.success) return invalid(res, body.error);
    const b = body.data;
    try {
      let items = pack.items;
      if (b.refs) {
        // items already in the pack keep their snapshot (even if settled since); added refs are snapshotted as they are now
        const want = [...new Set(b.refs.map((r) => r.trim().toUpperCase()))];
        const kept = pack.items.filter((i) => want.includes(i.ref.toUpperCase()));
        const added = want.filter((r) => !kept.some((i) => i.ref.toUpperCase() === r));
        const fresh = added.length ? buildPack(loadGraph(ctx, p.id), { kind: pack.kind, audienceKey: pack.audienceKey, refs: added, ref: pack.id, projectName: p.name, projectId: p.id, date: pack.createdAt }).items : [];
        items = [...kept, ...fresh].sort((x, y) => x.ref.localeCompare(y.ref, 'en', { numeric: true }));
        if (!items.length) throw new ShareError('invalid', 'A pack needs at least one item. Delete the pack instead.');
      }
      const changed: string[] = [];
      if (b.refs) changed.push(`items (${items.length})`);
      if (b.replyBy !== undefined) changed.push('reply-by date');
      if (b.note !== undefined) changed.push('note');
      if (b.from !== undefined) changed.push('sender');
      if (b.edits !== undefined) changed.push(Object.keys(b.edits).length ? 'wording edits' : 'wording reset to generated');
      if (b.status !== undefined) changed.push(`status ${b.status}`);
      const updated = updatePack(ctx, p.id, pack.id, {
        ...(b.refs ? { items } : {}),
        ...(b.replyBy !== undefined ? { replyBy: clean(b.replyBy) ?? null } : {}),
        ...(b.note !== undefined ? { note: clean(b.note) ?? null } : {}),
        ...(b.from !== undefined ? { from: clean(b.from) ?? null } : {}),
        ...(b.status !== undefined ? { status: b.status } : {}),
        ...(b.edits !== undefined ? { edits: b.edits, title: clean(b.edits.header?.title) ?? undefined, by: ctx.user(req).displayName } : {}),
      })!;
      // restore the generated title when the edits no longer change it
      let out = updated;
      if (b.edits !== undefined && !clean(b.edits.header?.title)) {
        const generated = buildPack(loadGraph(ctx, p.id), { kind: updated.kind, audienceKey: updated.audienceKey, audienceLabel: updated.audienceLabel, items: updated.items, ref: updated.id, projectName: p.name, projectId: p.id, date: updated.createdAt }).model.pack.title;
        out = updatePack(ctx, p.id, pack.id, { title: generated })!;
      }
      audit(req, 'share.pack-update', p.id, pack.id, changed.length ? `Changed ${changed.join(', ')}.` : 'No change.');
      res.json(out);
    } catch (e) { refuse(res, e); }
  }));

  const modelOf = (p: Project, pack: SharePack): PackModel => packModel(loadGraph(ctx, p.id), pack, p.name);

  app.get(`${base}/packs/:id/preview`, any, ctx.h((req, res) => {
    const p = ctx.project(req, res);
    if (!p) return;
    const pack = packOf(req, res, p);
    if (pack) res.json(modelOf(p, pack));
  }));

  app.get(`${base}/packs/:id/email`, any, ctx.h((req, res) => {
    const p = ctx.project(req, res);
    if (!p) return;
    const pack = packOf(req, res, p);
    if (pack) res.json(packEmail(pack, modelOf(p, pack)));
  }));

  app.get(`${base}/packs/:id/export`, any, ctx.h(async (req, res) => {
    const p = ctx.project(req, res);
    if (!p) return;
    const pack = packOf(req, res, p);
    if (!pack) return;
    const format = String(req.query.format ?? 'docx') as (typeof FORMATS)[number];
    if (!FORMATS.includes(format)) return ctx.fail(res, 'invalid', `A pack can be exported as ${FORMATS.join(', ')}, not "${format}".`);
    const model = modelOf(p, pack);
    const opts = { projectName: p.name, projectKey: p.key, date: pack.createdAt };
    let buffer: Buffer, fileName: string, mime: string;
    try {
      if (format === 'eml') {
        const docx = await exportDoc(model, 'docx', opts);
        buffer = packEml(packEmail(pack, model), docx.buffer);
        fileName = packFileName(pack, model, 'eml');
        mime = 'message/rfc822';
      } else {
        const out = await exportDoc(model, format, opts);
        buffer = out.buffer; mime = out.mime; fileName = packFileName(pack, model, format);
      }
    } catch (err) {
      return ctx.fail(res, 'invalid', err instanceof Error ? err.message : String(err));
    }
    audit(req, 'share.pack-export', p.id, pack.id, format);
    res.setHeader('Content-Type', mime);
    res.setHeader('Content-Disposition', contentDisposition(fileName));
    res.send(buffer);
  }));

  app.delete(`${base}/packs/:id`, review, ctx.h((req, res) => {
    const p = ctx.project(req, res);
    if (!p) return;
    const pack = packOf(req, res, p);
    if (!pack) return;
    // Replies imported for this pack go with it (the table belongs to the share-replies area and may not exist yet).
    try { ctx.db.prepare('DELETE FROM share_reply_imports WHERE project_id = ? AND upper(pack_id) = upper(?)').run(p.id, pack.id); } catch { /* no replies table yet */ }
    deletePack(ctx, p.id, pack.id);
    audit(req, 'share.pack-delete', p.id, pack.id, `Deleted the ${pack.kind} pack for ${pack.audienceLabel}. Its reference is not reused.`);
    res.json({ ok: true });
  }));
};

export default register;
