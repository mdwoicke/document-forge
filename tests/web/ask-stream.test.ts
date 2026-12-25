// Ask Forge: reading the answer stream, however the network cuts it up.
import { describe, expect, it } from 'vitest';
import { lineReader, parseEvent, readAnswer, StreamError } from '../../web/src/ask/ndjson.ts';

const turn = (role: string) => ({ id: role, role, at: '' });
const answer = { type: 'answer', answer: { id: 'a1', question: 'Größe?', blocks: [], refs: [], followUps: [], mode: 'instant', sources: [], durationMs: 1, at: '' }, userTurn: turn('user'), assistantTurn: turn('assistant') };
const lines = (...e: unknown[]) => e.map((x) => `${JSON.stringify(x)}\n`).join('');

/** A stream of the text's bytes in pieces of `size`; `end: false` leaves the connection open. */
function stream(text: string, size: number, end = true) {
  const bytes = new TextEncoder().encode(text);
  let cancelled = false;
  const body = new ReadableStream<Uint8Array>({
    start(c) { for (let i = 0; i < bytes.length; i += size) c.enqueue(bytes.slice(i, i + size)); if (end) c.close(); },
    cancel() { cancelled = true; },
  });
  return { body, wasCancelled: () => cancelled };
}
const why = (p: Promise<unknown>) => p.then(() => 'answered', (e) => (e instanceof StreamError ? [e.why, e.message] : e));

describe('lines and events', () => {
  it('joins pieces and keeps a last line with no line break', () => {
    const r = lineReader();
    expect([r.push('{"a"'), r.push(':1}\n\n{"b"'), r.push(':2}'), r.end(), r.end()]).toEqual([[], ['{"a":1}', ''], [], ['{"b":2}'], []]);
  });
  it('passes over blank, broken and unknown lines', () => {
    for (const l of ['', '  ', '{"type":', '{"type":"later"}', 'null', '3']) expect(parseEvent(l)).toBeUndefined();
    expect(parseEvent('{"type":"ping"}\r')).toEqual({ type: 'ping' });
  });
});

describe('readAnswer', () => {
  const full = lines({ type: 'status', step: 'plan', text: 'Choosing' }, { type: 'ping' }, { type: 'status', step: 'write', text: 'Writing' }, answer);
  it('gives the same answer for every cut, even inside a letter', async () => {
    for (const size of [1, 2, 3, 7, 64, 10_000]) {
      const said: string[] = [];
      const got = await readAnswer(stream(full, size).body, (t) => said.push(t));
      expect(got.answer.question).toBe('Größe?');
      expect(said).toEqual(['Choosing', 'Writing']);
    }
  });
  it('takes an answer whose last line has no line break', async () => { expect((await readAnswer(stream(full.trimEnd(), 5).body, () => {})).answer.id).toBe('a1'); });
  it('stops at the answer and lets the connection go', async () => {
    const s = stream(full, 50, false);
    await readAnswer(s.body, () => {});
    expect(s.wasCancelled()).toBe(true);
  });
  it('an error event carries the server\'s words', async () => { expect(await why(readAnswer(stream(lines({ type: 'ping' }, { type: 'error', message: 'Too slow.' }), 4).body, () => {}))).toEqual(['said', 'Too slow.']); });
  it('a stream that ends with no answer is a dropped connection', async () => {
    for (const t of ['', lines({ type: 'ping' }), full.slice(0, -20)]) expect(await why(readAnswer(stream(t, 9).body, () => {}))).toMatchObject(['dropped', expect.stringContaining('try it again')]);
  });
  it('so is one that goes silent', async () => { expect(await why(readAnswer(stream(lines({ type: 'ping' }), 9, false).body, () => {}, 20))).toMatchObject(['dropped', expect.any(String)]); });
});
