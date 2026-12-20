import { describe, it, expect } from 'vitest';
import type { DataElementData, DocBlock } from '../../../shared/types.ts';
import { eligibilityFixture } from './fixture.ts';
import {
  getDoc, putEdit, revertEdit, listConflicts, resolveConflict, createSnapshot, listSnapshots, getSnapshot, DocError, type ServedBlock,
} from './store.ts';

function firstTable(blocks: DocBlock[]): Extract<DocBlock, { t: 'table' }> {
  return blocks.find((b) => b.t === 'table') as Extract<DocBlock, { t: 'table' }>;
}

describe('document edits', () => {
  it('overlays a human edit on its block and marks it edited', () => {
    const { ctx, project } = eligibilityFixture();
    const before = getDoc(ctx, project.id, 'glossary');
    const purpose = before.blocks[0];
    expect(purpose.t).toBe('p');
    const after = putEdit(ctx, project.id, 'glossary', purpose.id, { text: 'Our shared vocabulary for the intake project.' }, 'u-author');
    const b = after.blocks.find((x) => x.id === purpose.id) as ServedBlock;
    expect(b.t === 'p' && b.text).toBe('Our shared vocabulary for the intake project.');
    expect(b.edited).toBe(true);
    expect(b.conflict).toBeFalsy();
    expect(after.stats.edited).toBe(1);
    // survives a re-render
    expect((getDoc(ctx, project.id, 'glossary').blocks.find((x) => x.id === purpose.id) as ServedBlock).edited).toBe(true);
    // revert
    expect(revertEdit(ctx, project.id, 'glossary', purpose.id)).toBe(true);
    expect(getDoc(ctx, project.id, 'glossary').blocks[0]).toEqual(purpose);
    expect(revertEdit(ctx, project.id, 'glossary', purpose.id)).toBe(false);
  });

  it('rejects edits to unknown blocks and edits that change the block type', () => {
    const { ctx, project } = eligibilityFixture();
    expect(() => putEdit(ctx, project.id, 'glossary', 'glossary:nope', { text: 'x' }, 'u')).toThrow(DocError);
    const table = firstTable(getDoc(ctx, project.id, 'glossary').blocks);
    expect(() => putEdit(ctx, project.id, 'glossary', table.id, { t: 'p', text: 'x' }, 'u')).toThrow(/cannot be changed/);
  });

  it('detects a conflict when the generated content changes under an edit, and resolves it either way', () => {
    const { ctx, repo, project } = eligibilityFixture();
    const table = getDoc(ctx, project.id, 'data-dictionary').blocks.find((b) => b.t === 'table' && b.rows.some((r) => r.refs?.includes('DE-002'))) as Extract<DocBlock, { t: 'table' }>;
    const edited = { ...table, rows: table.rows.map((r) => (r.refs?.includes('DE-003') ? { ...r, cells: r.cells.map((c, i) => (i === 1 ? 'Member Surname' : c)) } : r)) };
    putEdit(ctx, project.id, 'data-dictionary', table.id, edited, 'u-author');
    expect(listConflicts(ctx, project.id, 'data-dictionary')).toEqual([]);

    // the graph changes: Member ID length is corrected upstream
    const de = repo.node<DataElementData>(project.id, 'DE-002')!;
    repo.updateNode<DataElementData>(project.id, 'DE-002', { data: { ...de.data, length: 10 } }, 'pipeline');

    const doc = getDoc(ctx, project.id, 'data-dictionary');
    const served = doc.blocks.find((b) => b.id === table.id) as ServedBlock;
    expect(served.edited).toBe(true);
    expect(served.conflict).toBe(true);
    expect(served.t === 'table' && served.rows.some((r) => r.cells.includes('Member Surname'))).toBe(true);
    expect(served.generated && served.generated.t === 'table' && served.generated.rows.find((r) => r.refs?.includes('DE-002'))!.cells).toContain('10');

    const conflicts = listConflicts(ctx, project.id, 'data-dictionary');
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0].blockId).toBe(table.id);
    expect(conflicts[0].editedBy).toBe('u-author');

    // keep the human text: no conflict any more, still edited
    const kept = resolveConflict(ctx, project.id, 'data-dictionary', table.id, 'keep');
    const k = kept.blocks.find((b) => b.id === table.id) as ServedBlock;
    expect(k.edited).toBe(true);
    expect(k.conflict).toBeFalsy();
    expect(() => resolveConflict(ctx, project.id, 'data-dictionary', table.id, 'keep')).toThrow(/no conflict/);

    // another upstream change, then accept the generated content: the edit is dropped
    repo.updateNode<DataElementData>(project.id, 'DE-002', { data: { ...de.data, length: 11 } }, 'pipeline');
    expect(listConflicts(ctx, project.id, 'data-dictionary')).toHaveLength(1);
    const accepted = resolveConflict(ctx, project.id, 'data-dictionary', table.id, 'accept');
    const a = accepted.blocks.find((b) => b.id === table.id) as ServedBlock;
    expect(a.edited).toBeFalsy();
    expect(a.t === 'table' && a.rows.find((r) => r.refs?.includes('DE-002'))!.cells).toContain('11');
  });

  it('keeps an edit whose block disappears out of the document without failing', () => {
    const { ctx, repo, project } = eligibilityFixture();
    const doc = getDoc(ctx, project.id, 'icd');
    const h = doc.blocks.find((b) => b.t === 'h' && b.id.includes('IF-02'))!;
    putEdit(ctx, project.id, 'icd', h.id, { text: 'Acknowledgement file (outbound)' }, 'u');
    repo.deleteNode(project.id, 'IF-02');
    const after = getDoc(ctx, project.id, 'icd');
    expect(after.blocks.find((b) => b.id === h.id)).toBeUndefined();
    expect(after.stats.edited).toBe(0);
  });
});

describe('document snapshots', () => {
  it('numbers versions and reports the live version against the latest snapshot', () => {
    const { ctx, project } = eligibilityFixture();
    expect(getDoc(ctx, project.id, 'rtm').version).toBe(1);
    const s1 = createSnapshot(ctx, project.id, 'rtm', 'u-author', 'Baseline for review');
    expect(s1.version).toBe(1);
    expect(getDoc(ctx, project.id, 'rtm').version).toBe(1); // unchanged since v1
    const purpose = getDoc(ctx, project.id, 'rtm').blocks[0];
    putEdit(ctx, project.id, 'rtm', purpose.id, { text: 'Traceability for the intake build, reviewed weekly.' }, 'u-author');
    expect(getDoc(ctx, project.id, 'rtm').version).toBe(2); // working on v2
    const s2 = createSnapshot(ctx, project.id, 'rtm', 'u-author');
    expect(s2.version).toBe(2);
    const list = listSnapshots(ctx, project.id, 'rtm');
    expect(list.map((s) => s.version)).toEqual([2, 1]);
    expect(list[1].note).toBe('Baseline for review');
    const v1 = getSnapshot(ctx, project.id, 'rtm', 1)!;
    const v2 = getSnapshot(ctx, project.id, 'rtm', 2)!;
    expect(v1.version).toBe(1);
    expect(v1.blocks[0].t === 'p' && v1.blocks[0].text).not.toContain('reviewed weekly');
    expect(v2.blocks[0].t === 'p' && v2.blocks[0].text).toContain('reviewed weekly');
    expect(getSnapshot(ctx, project.id, 'rtm', 3)).toBeUndefined();
    // snapshots are per document type
    expect(listSnapshots(ctx, project.id, 'wbs')).toEqual([]);
  });
});
