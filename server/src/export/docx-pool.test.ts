import { describe, it, expect, afterAll } from 'vitest';
import JSZip from 'jszip';
import { exportDocxPooled, closeDocxWorkers, docxWorkers } from './docx-pool.ts';
import { exportDocx } from './docx.ts';
import { sampleModel } from './sample-model.ts';

const opts = { projectName: 'Eligibility File Intake', projectKey: 'ELIG', date: '2026-12-14' };
const body = async (b: Buffer) => (await JSZip.loadAsync(b)).file('word/document.xml')!.async('string');

describe('Word exports in worker threads', () => {
  afterAll(async () => { delete process.env.FORGE_EXPORT_WORKERS; await closeDocxWorkers(); });

  it('stay in this thread under tests unless asked', () => {
    expect(docxWorkers()).toBe(0);
  });

  it('give the same document as laying it out in this thread, several at once', async () => {
    process.env.FORGE_EXPORT_WORKERS = '2';
    const model = sampleModel();
    const [a, b, c] = await Promise.all([exportDocxPooled(model, opts), exportDocxPooled(model, opts), exportDocxPooled(model, opts)]);
    const here = await body(await exportDocx(model, opts));
    for (const x of [a, b, c]) expect(await body(x)).toBe(here);
    expect(here).toMatch(/PAGEREF _Toc\d+ \\h/);
  }, 60_000);
});
