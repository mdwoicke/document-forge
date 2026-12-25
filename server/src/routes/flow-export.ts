// The record of a flow picture download. The browser makes the SVG or PNG itself, so it calls this first: one audit row
// (the same action as any other document export), and the answer holds the marking line, the project and the time for the
// footer of the picture. Any signed-in role may download, as with the draw.io file. Nothing else is written.
import express from 'express';
import { z } from 'zod';
import type { Ctx, Register } from '../context.ts';
import type { FlowData } from '../../../shared/types.ts';
import { INTERNAL_LINE } from '../export/common.ts';

const RecordBody = z.object({ format: z.enum(['svg', 'png']), pins: z.boolean() }).strict();

export const register: Register = (app, ctx: Ctx) => {
  const json = express.json({ limit: '16kb' });
  const any = ctx.requireRole();

  app.post('/api/projects/:p/flows/:flowId/export-record', any, json, ctx.h((req, res) => {
    const p = ctx.project(req, res);
    if (!p) return;
    const want = String(req.params.flowId);
    const flow = ctx.repo.node<FlowData>(p.id, want);
    if (!flow || flow.kind !== 'flow' || flow.status === 'retired') return ctx.fail(res, 'not-found', `There is no flow ${want} in this project.`);
    const body = RecordBody.safeParse(req.body ?? {});
    if (!body.success) return ctx.fail(res, 'invalid', 'A flow picture is an SVG or a PNG: send { "format": "svg" or "png", "pins": true or false }.');
    const { format, pins } = body.data;
    const u = ctx.user(req);
    ctx.repo.audit({
      userId: u.id, userName: u.displayName, projectId: p.id, action: 'document.export',
      target: `process-flows:${flow.id}`, detail: pins ? `${format} with pins` : format,
    });
    res.json({ ok: true, marking: INTERNAL_LINE, projectKey: p.key, projectName: p.name, at: new Date().toISOString() });
  }));
};

export default register;
