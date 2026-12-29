// Finding the pinned block again, cutting it to a tile, and the keys that say what is pinned.
import { describe, expect, it } from 'vitest';
import type { AskBlock } from '../../../shared/ask.ts';
import { pinKey, type PinnableBlock } from '../../../shared/hometiles.ts';
import { cutBlock, firstSize, onePart, ownTitle, pickBlock, refsFor, wantOf } from './pick.ts';

const bars = (title: string, value = 1): AskBlock => ({ type: 'bars', title, data: [{ label: 'A', value }] });
const stats = (...labels: string[]): AskBlock => ({ type: 'stats', items: labels.map((label, i) => ({ label, value: String(i) })) });
const text: AskBlock = { type: 'text', md: 'x' };

describe('finding the block again', () => {
  it('by type and title, wherever it moved to', () => {
    const want = wantOf([text, bars('Open'), bars('Late')], 2);
    expect(pickBlock([bars('Late', 9), text, bars('Open')], want)).toEqual(bars('Late', 9));
  });
  it('when only the count in the title changed', () => {
    const want = wantOf([bars('Open (12)'), bars('Late (3)')], 1);
    expect(pickBlock([text, bars('Open (10)'), bars('Late (4)')], want)).toEqual(bars('Late (4)'));
  });
  it('by its turn among blocks of its type when it has a new title or none', () => {
    expect(pickBlock([text, bars('Renamed')], wantOf([bars('Before')], 0))).toEqual(bars('Renamed'));
    expect(pickBlock([text, text, stats('a')], wantOf([text, stats('b')], 1))).toEqual(stats('a'));
  });
  it('never slides over to a neighbour or another type', () => {
    expect(pickBlock([bars('Late')], wantOf([bars('Blocked'), bars('Late')], 0))).toBeUndefined();
    expect(pickBlock([bars('Late (9)')], wantOf([bars('Blocked'), bars('Late (3)')], 0))).toBeUndefined();
    expect(pickBlock([bars('Sprint 2')], wantOf([bars('Sprint 1'), bars('Sprint 2')], 0))).toBeUndefined();
    expect(pickBlock([text], wantOf([bars('Blocked')], 0))).toBeUndefined();
  });
  it('one number by its label, never by its place', () => {
    const want = wantOf([stats('Requirements', 'Tests')], 0, 1);
    expect(pickBlock([stats('Tests', 'Requirements')], want)).toEqual({ type: 'stats', items: [{ label: 'Tests', value: '0' }] });
    expect(pickBlock([stats('Requirements', 'Defects')], want)).toBeUndefined();
    expect(onePart(bars('x'), 'A')).toBeUndefined();
  });
});

describe('a tile', () => {
  it('cuts long tables and lists and keeps the full count', () => {
    const table = { type: 'table', columns: [], rows: Array.from({ length: 30 }, () => ({})) } as PinnableBlock;
    expect(cutBlock(table)).toMatchObject({ total: 30 });
    expect((cutBlock(table) as { rows: unknown[] }).rows).toHaveLength(12);
    const list = { type: 'items', items: Array.from({ length: 10 }, (_, i) => ({ id: `REQ-${i}`, kind: 'requirement', title: 't' })), total: 44 } as PinnableBlock;
    expect((cutBlock(list) as { items: unknown[] }).items).toHaveLength(8);
    expect(cutBlock(list)).toMatchObject({ total: 44 });
  });
  it('keeps only the links it mentions', () => {
    const b = { type: 'bars', title: 'x', data: [{ label: 'A', value: 1, ref: 'REQ-001' }] } as PinnableBlock;
    expect(refsFor(b, [{ id: 'REQ-001', kind: 'requirement', title: 'One' }, { id: 'REQ-002', kind: 'requirement', title: 'Two' }]).map((r) => r.id)).toEqual(['REQ-001']);
  });
  it('is named after what it shows, and starts wide when it needs the room', () => {
    expect(ownTitle(bars('Items by kind') as PinnableBlock, 'Q')).toBe('Items by kind');
    expect(ownTitle(stats('a', 'b') as PinnableBlock, 'How big is it?')).toBe('How big is it?');
    expect(ownTitle(stats('Tests') as PinnableBlock, 'Q', 'Tests')).toBe('Tests');
    expect(firstSize(stats('a') as PinnableBlock)).toBe('small');
    expect(firstSize(stats('a', 'b', 'c', 'd') as PinnableBlock)).toBe('wide');
  });
});

describe('pin keys', () => {
  const a = { id: 'one', question: 'What is open?', mode: 'instant' as const, blocks: [text, bars('Open (3)'), stats('x', 'y')] };
  it('are the same each time a ready-made question is asked', () => {
    expect(pinKey(a, 1)).toBe(pinKey({ ...a, id: 'two', question: 'what is OPEN', blocks: [bars('Open (7)')] }, 0));
    expect(pinKey(a, 2, 0)).not.toBe(pinKey(a, 2, 1));
    expect(pinKey(a, 2)).not.toBe(pinKey(a, 2, 1));
  });
  it('are one of a kind for a typed question', () => {
    expect(pinKey({ ...a, mode: 'model' }, 1)).not.toBe(pinKey({ ...a, id: 'two', mode: 'model' }, 1));
  });
});
