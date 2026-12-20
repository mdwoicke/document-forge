// Word exports in worker threads. Working out the page numbers of a large Word document's contents page takes seconds
// of steady computing in the Word layout library, which would hold up every other request to the server meanwhile, and
// the delivery package lays out about thirty documents one after the other. A few worker threads lay documents out
// side by side instead. Diagrams are drawn in the main thread first (one shared browser and cache) and passed in.
// FORGE_EXPORT_WORKERS sets how many threads (0 lays documents out in the main thread, as tests do by default).
import { Worker } from 'node:worker_threads';
import { availableParallelism } from 'node:os';
import type { DocModel } from '../../../shared/types.ts';
import type { ExportOptions } from './common.ts';
import { exportDocx } from './docx.ts';
import { renderDiagrams, type Diagram } from './diagram.ts';

interface Job { model: DocModel; opts: ExportOptions; drawn: [string, Diagram | null][]; resolve: (b: Buffer) => void; reject: (e: Error) => void }
interface Slot { worker: Worker; busy?: Job; idle?: NodeJS.Timeout }

const IDLE_MS = 60_000;
const slots: Slot[] = [];
const queue: Job[] = [];

/** How many worker threads Word exports may use. */
export function docxWorkers(): number {
  const v = process.env.FORGE_EXPORT_WORKERS;
  if (v !== undefined && v !== '') return Math.max(0, Math.min(8, Math.floor(Number(v)) || 0));
  if (process.env.VITEST) return 0;
  return Math.max(1, Math.min(4, availableParallelism() - 1));
}

const WORKER_SOURCE = `
const { parentPort } = require('node:worker_threads');
let mod;
parentPort.on('message', async ({ id, model, opts, drawn }) => {
  try {
    mod ??= await import(${JSON.stringify(new URL('./docx.ts', import.meta.url).href)});
    const map = new Map(drawn.map(([code, d]) => [code, d && { ...d, png: Buffer.from(d.png) }]));
    const buf = await mod.exportDocx(model, opts, map);
    parentPort.postMessage({ id, buf });
  } catch (e) {
    parentPort.postMessage({ id, error: String((e && e.stack) || e) });
  }
});
`;

function startSlot(): Slot {
  const worker = new Worker(WORKER_SOURCE, { eval: true });
  const slot: Slot = { worker };
  worker.unref();
  worker.on('message', (m: { buf?: Uint8Array; error?: string }) => {
    const job = slot.busy;
    slot.busy = undefined;
    if (job) {
      if (m.error !== undefined) job.reject(new Error(m.error));
      else job.resolve(Buffer.from(m.buf!));
    }
    next();
  });
  const fail = (e: Error) => {
    const at = slots.indexOf(slot);
    if (at >= 0) slots.splice(at, 1);
    if (slot.idle) clearTimeout(slot.idle);
    slot.busy?.reject(e);
    slot.busy = undefined;
    next();
  };
  worker.on('error', fail);
  worker.on('exit', (code) => { if (slots.includes(slot)) fail(new Error(`The Word export thread stopped (${code}).`)); });
  slots.push(slot);
  return slot;
}

function next(): void {
  while (queue.length) {
    let slot = slots.find((s) => !s.busy);
    if (!slot && slots.length < docxWorkers()) slot = startSlot();
    if (!slot) return;
    const job = queue.shift()!;
    if (slot.idle) { clearTimeout(slot.idle); slot.idle = undefined; }
    slot.busy = job;
    slot.worker.postMessage({ id: 1, model: job.model, opts: job.opts, drawn: job.drawn });
  }
  for (const s of slots) {
    if (s.busy || s.idle) continue;
    s.idle = setTimeout(() => {
      const at = slots.indexOf(s);
      if (at >= 0 && !s.busy) { slots.splice(at, 1); void s.worker.terminate(); }
    }, IDLE_MS);
    s.idle.unref();
  }
}

/** Lays out a Word document in a worker thread when threads are allowed, else in this one. */
export async function exportDocxPooled(model: DocModel, opts: ExportOptions): Promise<Buffer> {
  if (docxWorkers() === 0) return exportDocx(model, opts);
  const drawn = await renderDiagrams(model.blocks.flatMap((b) => (b.t === 'mermaid' ? [b.code] : [])));
  try {
    return await new Promise<Buffer>((resolve, reject) => {
      queue.push({ model, opts, drawn: [...drawn], resolve, reject });
      next();
    });
  } catch {
    // a thread that could not start or failed: lay the document out here instead
    return exportDocx(model, opts, drawn);
  }
}

/** Stops the worker threads (tests). */
export async function closeDocxWorkers(): Promise<void> {
  const all = slots.splice(0);
  await Promise.all(all.map((s) => { if (s.idle) clearTimeout(s.idle); return s.worker.terminate(); }));
}
