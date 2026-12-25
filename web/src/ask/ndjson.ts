// Reads the answer stream: newline-delimited JSON, one AskEvent per line, ending in exactly one `answer` or `error`.
import type { AskEvent } from '@shared/ask.ts';

export type AnswerEvent = Extract<AskEvent, { type: 'answer' }>;
/** `said`: the server explained what went wrong. `dropped`: the stream ended or went silent with no answer. */
export class StreamError extends Error {
  readonly why: 'said' | 'dropped';
  constructor(why: 'said' | 'dropped', message: string) { super(message); this.name = 'StreamError'; this.why = why; }
}
export const DROPPED = 'The connection closed before the answer arrived. Your question was not lost, so you can try it again.';

/** Collects text into whole lines; a line may arrive in any number of pieces. */
export function lineReader() {
  let rest = '';
  return {
    push(chunk: string): string[] { const parts = (rest + chunk).split('\n'); rest = parts.pop()!; return parts; },
    /** What is left once the stream has ended (a last line with no line break). */
    end(): string[] { const last = rest; rest = ''; return last ? [last] : []; },
  };
}

/** One line as an event; undefined for a blank line, a broken line or a type this version does not know. */
export function parseEvent(line: string): AskEvent | undefined {
  if (!line.trim()) return undefined;
  try {
    const e = JSON.parse(line) as AskEvent;
    return e && ['status', 'ping', 'answer', 'error'].includes(e.type) ? e : undefined;
  } catch { return undefined; }
}

/** Follows the stream to its answer. The server pings at least every 10 seconds, so `idleMs` of silence means the connection is gone. */
export async function readAnswer(body: ReadableStream<Uint8Array>, onStatus: (text: string) => void, idleMs = 45_000): Promise<AnswerEvent> {
  const reader = body.getReader();
  const text = new TextDecoder();
  const lines = lineReader();
  const take = (ls: string[]): AnswerEvent | undefined => {
    for (const l of ls) {
      const e = parseEvent(l);
      if (e?.type === 'status') onStatus(e.text);
      else if (e?.type === 'answer') return e;
      else if (e?.type === 'error') throw new StreamError('said', e.message);
    }
    return undefined;
  };
  try {
    for (;;) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const quiet = new Promise<never>((_, no) => { timer = setTimeout(() => no(new StreamError('dropped', DROPPED)), idleMs); });
      let step: ReadableStreamReadResult<Uint8Array>;
      try { step = await Promise.race([reader.read(), quiet]); } finally { clearTimeout(timer); }
      const got = take(step.done ? [...lines.push(text.decode()), ...lines.end()] : lines.push(text.decode(step.value, { stream: true })));
      if (got) return got;
      if (step.done) throw new StreamError('dropped', DROPPED);
    }
  } finally { void reader.cancel().catch(() => {}); }
}
