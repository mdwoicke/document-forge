// Pinned tiles on Home: the words on a tile, the order, where a dragged tile lands, and slow reads against newer changes.
import { describe, expect, it } from 'vitest';
import type { HomeTile } from '../../shared/hometiles.ts';
import { dayText, dropAt, freshness, freshOver, inOrder, movedText, moveTo, stamp, type Box } from '../../web/src/screens/home/tiles/tiles-logic.ts';

const now = new Date(2026, 11, 25, 9, 0);
const at = new Date(2026, 11, 24, 14, 5).toISOString();

describe('dates and badges', () => {
  it('uses local time, and the year only when it is another one', () => {
    expect(stamp(at, now)).toBe('24 Dec, 14:05');
    expect(dayText(new Date(2025, 0, 3).toISOString(), now)).toBe('3 Jan 2025');
    expect(stamp('nonsense', now)).toBe('an earlier day');
  });
  it('says what a tile is', () => {
    expect(freshness({ source: 'live', asOf: at }, now)).toMatchObject({ badge: 'Live', text: 'Updated 24 Dec, 14:05' });
    expect(freshness({ source: 'snapshot', asOf: at }, now)).toMatchObject({ badge: 'Snapshot', text: 'Snapshot from 24 Dec, 14:05. Typed answers do not update.' });
    expect(freshness({ source: 'live', stale: 'failed', asOf: at }, now)).toMatchObject({ badge: 'Not refreshed', text: 'Could not refresh this tile. Showing the copy from 24 Dec.' });
    expect(freshness({ source: 'live', stale: 'gone', asOf: at }, now).badge).toBe('Not refreshed');
  });
});

describe('order', () => {
  it('moves one tile and stays inside the list', () => {
    expect(moveTo(['a', 'b', 'c'], 'a', 1)).toEqual(['b', 'a', 'c']);
    expect(moveTo(['a', 'b', 'c'], 'c', 0)).toEqual(['c', 'a', 'b']);
    expect(moveTo(['a', 'b', 'c'], 'a', 99)).toEqual(['b', 'c', 'a']);
    expect(moveTo(['a', 'b'], 'x', 0)).toEqual(['a', 'b']);
    expect(movedText('Tests', ['b', 'a'], 'a')).toBe('Tests moved to place 2 of 2.');
  });
  it('puts tiles in order, newcomers last', () => {
    expect(inOrder([{ id: 'new' }, { id: 'a' }, { id: 'b' }], ['b', 'a']).map((t) => t.id)).toEqual(['b', 'a', 'new']);
  });
  it('finds where a dragged tile lands', () => {
    const boxes: Box[] = [{ id: 'a', left: 0, top: 0, width: 100, height: 100 }, { id: 'b', left: 110, top: 0, width: 100, height: 100 }, { id: 'c', left: 0, top: 110, width: 100, height: 100 }];
    expect(dropAt(boxes, 'a', 150, 50)).toBe('b');
    expect(dropAt(boxes, 'a', 50, 50)).toBeUndefined();
    expect(dropAt(boxes, 'a', 105, 50)).toBeUndefined();
    expect(dropAt(boxes, 'a', 180, 150)).toBe('end');
    expect(dropAt(boxes, 'a', 50, 400)).toBe('end');
    expect(dropAt(boxes, 'c', 50, 400)).toBeUndefined();
  });
});

describe('a slow read against a newer change', () => {
  const tile = (id: string, over: Partial<HomeTile> = {}): HomeTile => ({ id, title: id, renamed: false, size: 'small', source: 'live', question: 'q', block: { type: 'stats', items: [{ label: 'x', value: '1' }] }, refs: [], asOf: at, keys: [], ...over });
  it('takes the new numbers and keeps the order, names, sizes and removals', () => {
    const fresh = { block: { type: 'stats' as const, items: [{ label: 'x', value: '2' }] } };
    const out = freshOver([tile('b', { title: 'Mine', renamed: true }), tile('a', { size: 'wide' })], [tile('a', { ...fresh, title: 'a (2)' }), tile('b', fresh), tile('removed')]);
    expect(out.map((t) => [t.id, t.title, t.size])).toEqual([['b', 'Mine', 'small'], ['a', 'a (2)', 'wide']]);
    expect(out[0].block).toEqual(fresh.block);
  });
});
