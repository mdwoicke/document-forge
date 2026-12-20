import { describe, it, expect } from 'vitest';
import { detectDocType } from './detect.ts';
import { parseFile } from './parse.ts';
import * as fx from './test-fixtures.ts';

async function detect(buf: Buffer | string, name: string) {
  const parsed = await parseFile(typeof buf === 'string' ? Buffer.from(buf) : buf, name);
  return detectDocType(parsed, name);
}

describe('detectDocType', () => {
  it('BRD', async () => {
    const d = await detect(await fx.brdDocx(), 'Eligibility Intake BRD v1.docx');
    expect(d.docType).toBe('brd');
    expect(d.confidence).toBeGreaterThan(0.5);
    expect(d.signals.some((s) => s.includes('Business Objectives'))).toBe(true);
  });

  it('BRD from vocabulary alone, without a telling file name', async () => {
    const d = await detect(await fx.brdDocx(), 'intake.docx');
    expect(d.docType).toBe('brd');
  });

  it('FRD', async () => {
    const d = await detect(fx.FRD_MD, 'intake.md');
    expect(d.docType).toBe('frd');
    expect(d.signals.join(' ')).toMatch(/shall/);
  });

  it('requirements sheet', async () => {
    const d = await detect(await fx.requirementsXlsx(), 'capabilities.xlsx');
    expect(d.docType).toBe('requirements-sheet');
    expect(d.signals.join(' ')).toMatch(/capability numbering/);
  });

  it('spec template', async () => {
    const d = await detect(fx.SPEC_TEMPLATE_TXT, 'tds.txt');
    expect(d.docType).toBe('spec-template');
    expect(d.signals.join(' ')).toMatch(/Processing Logic/);
  });

  it('file layout', async () => {
    const d = await detect(fx.LAYOUT_CSV, 'eligibility.csv');
    expect(d.docType).toBe('file-layout');
    expect(d.signals.join(' ')).toMatch(/layout columns/);
  });

  it('current-state flow from drawio and vsdx', async () => {
    expect((await detect(fx.drawioCompressed(), 'intake.drawio')).docType).toBe('current-state-flow');
    expect((await detect(await fx.minimalVsdx(), 'x.vsdx')).docType).toBe('current-state-flow');
  });

  it('companion guide', async () => {
    const d = await detect(fx.COMPANION_TXT, 'guide.txt');
    expect(d.docType).toBe('companion-guide');
  });

  it('meeting notes', async () => {
    const d = await detect(fx.MEETING_TXT, 'session.txt');
    expect(d.docType).toBe('meeting-notes');
    expect(d.signals.join(' ')).toMatch(/attendees|Action Items/i);
  });

  it('other when nothing matches', async () => {
    const d = await detect('Lunch is at noon on Thursday.', 'misc.txt');
    expect(d).toMatchObject({ docType: 'other' });
    expect(d.signals.length).toBeGreaterThan(0);
  });
});
