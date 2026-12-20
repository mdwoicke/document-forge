// Impact pins on future-state flows (shared/pins.ts): read the pins of every flow or one flow, and let a person place
// an item on a step, on the whole flow, or set it aside (and reset it to the suggestion). Placement on a step is only
// ever suggested by matching; a person's move is kept in flow_pin_moves. No model calls.
import express from 'express';
import type { Request, Response } from 'express';
import { z } from 'zod';
import type { Ctx, Register } from '../context.ts';
import { REVIEW } from '../context.ts';
import type { FlowData, GraphNode, Project } from '../../../shared/types.ts';
import type { FlowPins } from '../../../shared/pins.ts';
import { loadGraph, type Graph } from '../docs/graph.ts';
import { allPins, flowCandidates, flowPins, pinFlows } from '../flows/pins.ts';
import { ensureMovesTable, listMoves, putMove, deleteMove } from '../flows/moves.ts';

const PlacePinBody = z.object({ stepId: z.union([z.string().min(1).max(200), z.null()]) }).strict();

export const register: Register = (app, ctx: Ctx) => {
  ensureMovesTable(ctx.db);
  const json = express.json({ limit: '16kb' });
  const any = ctx.requireRole();
  const review = ctx.requireRole(...REVIEW);
  const base = '/api/projects/:p/pins';

  const flowOf = (g: Graph, req: Request, res: Response): GraphNode<FlowData> | undefined => {
    const want = String(req.params.flowId);
    const flows = pinFlows(g);
    const flow = flows.find((f) => f.id === want) ?? flows.find((f) => f.id.toUpperCase() === want.toUpperCase());
    if (!flow) ctx.fail(res, 'not-found', `There is no future-state flow ${want} in this project.`);
    return flow;
  };
  const pinsOf = (p: Project, g: Graph, flow: GraphNode<FlowData>): FlowPins => flowPins(g, flow, listMoves(ctx.db, p.id, flow.id));

  app.get(base, any, ctx.h((req, res) => {
    const p = ctx.project(req, res);
    if (!p) return;
    res.json(allPins(loadGraph(ctx, p.id), listMoves(ctx.db, p.id)));
  }));

  app.get(`${base}/:flowId`, any, ctx.h((req, res) => {
    const p = ctx.project(req, res);
    if (!p) return;
    const g = loadGraph(ctx, p.id);
    const flow = flowOf(g, req, res);
    if (flow) res.json(pinsOf(p, g, flow));
  }));

  /** The flow and the item, or a response saying which one is not there. */
  const target = (req: Request, res: Response) => {
    const p = ctx.project(req, res);
    if (!p) return undefined;
    const g = loadGraph(ctx, p.id);
    const flow = flowOf(g, req, res);
    if (!flow) return undefined;
    const want = String(req.params.itemId);
    const cands = flowCandidates(g, flow);
    const cand = cands.find((c) => c.node.id === want) ?? cands.find((c) => c.node.id.toUpperCase() === want.toUpperCase());
    if (!cand) {
      ctx.fail(res, 'not-found', `${want} is not linked to flow ${flow.id}: only work, questions and risks that come from the flow's requirements can be pinned on it.`);
      return undefined;
    }
    return { p, g, flow, itemId: cand.node.id };
  };

  const audit = (req: Request, projectId: string, flowId: string, detail: string) => {
    const u = ctx.user(req);
    ctx.repo.audit({ userId: u.id, userName: u.displayName, projectId, action: 'flow.pin-move', target: flowId, detail });
  };

  app.put(`${base}/:flowId/items/:itemId`, review, json, ctx.h((req, res) => {
    const t = target(req, res);
    if (!t) return;
    const body = PlacePinBody.safeParse(req.body ?? {});
    if (!body.success) return ctx.fail(res, 'invalid', 'Send { "stepId": <a step id of this flow>, null for the whole flow, or "set-aside" }.');
    const { stepId } = body.data;
    const steps = t.flow.data?.steps ?? [];
    const setAside = stepId === 'set-aside';
    const index = stepId && !setAside ? steps.findIndex((s) => s.id === stepId) : -1;
    if (stepId && !setAside && index < 0) {
      return ctx.fail(res, 'invalid', `Flow ${t.flow.id} has no step "${stepId}" now. The flow may have been redrawn: reload the pins and place the item again.`);
    }
    const u = ctx.user(req);
    putMove(ctx.db, t.p.id, { flowId: t.flow.id, itemId: t.itemId, stepId: setAside ? null : stepId, setAside, movedBy: u.displayName, movedAt: new Date().toISOString() });
    // the audit names the item id and where it went (step number in the flow), never the item's text
    audit(req, t.p.id, t.flow.id, setAside ? `Set ${t.itemId} aside as not about this flow.`
      : stepId ? `Placed ${t.itemId} on step ${index + 1} of ${steps.length} (${stepId}).` : `Placed ${t.itemId} on the whole flow.`);
    res.json(pinsOf(t.p, t.g, t.flow));
  }));

  app.delete(`${base}/:flowId/items/:itemId`, review, ctx.h((req, res) => {
    const t = target(req, res);
    if (!t) return;
    const had = deleteMove(ctx.db, t.p.id, t.flow.id, t.itemId);
    if (had) audit(req, t.p.id, t.flow.id, `Reset ${t.itemId} to the suggested place.`);
    res.json(pinsOf(t.p, t.g, t.flow));
  }));
};

export default register;
