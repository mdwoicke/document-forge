import { describe, expect, it } from 'vitest';
import { checkItem, dealSchema, type DealOutput } from './model.ts';

type Item = DealOutput['items'][number];
const a = { label: 'From receipt', example: 'It counts from Friday.', result: 'Rejected', answer: 'Count from the date of receipt.' };
const b = { label: 'From processing', example: 'It counts from Monday.', result: 'Accepted', answer: 'Count from the date of processing.' };
const item = (over: Partial<NonNullable<Item['card']>> = {}): Item => ({ id: 'Q-1', suited: true, card: { prompt: 'Which date?', case: 'A file arrives on Friday.', a, b, ...over } });

describe('checking a drafted card', () => {
  it('takes a card with two different results, and tidies it', () => {
    const r = checkItem(item({ prompt: '  Which \n date \u2014 receipt? ' }));
    expect(r && 'draft' in r && r.draft.prompt).toBe('Which date, receipt?');
  });
  it('drops a card whose results, labels or answers say the same', () => {
    expect(checkItem(item({ b: { ...b, result: 'rejected.' } }))).toBeUndefined();
    expect(checkItem(item({ b: { ...b, label: 'from  receipt' } }))).toBeUndefined();
    expect(checkItem(item({ b: { ...b, answer: a.answer } }))).toBeUndefined();
  });
  it('drops a card with a gap, an overlong text or an answer that reads as an assumption', () => {
    expect(checkItem(item({ case: ' ' }))).toBeUndefined();
    expect(checkItem(item({ a: { ...a, example: '' } }))).toBeUndefined();
    expect(checkItem(item({ a: { ...a, answer: 'x'.repeat(601) } }))).toBeUndefined();
    expect(checkItem(item({ a: { ...a, answer: 'Accepted as a working assumption.' } }))).toBeUndefined();
    expect(checkItem({ id: 'Q-1', suited: true, card: null })).toBeUndefined();
  });
  it('keeps a refusal only with its reason', () => {
    expect(checkItem({ id: 'Q-1', suited: false, reason: 'It asks for a name.' })).toEqual({ refused: 'It asks for a name.' });
    expect(checkItem({ id: 'Q-1', suited: false, reason: null })).toBeUndefined();
  });
  it('the reply must have the agreed shape', () => {
    expect(dealSchema.safeParse({ items: [{ id: 'Q-1', suited: 'yes' }] }).success).toBe(false);
    expect(dealSchema.safeParse({ items: [{ id: 'Q-1', suited: true, card: { prompt: 'x', case: 'y', a } }] }).success).toBe(false);
  });
});
