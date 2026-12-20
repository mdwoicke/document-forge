// The model task of the decision trail: "decisions@1", with its own prompt and schema (no other task's prompt or
// schema changes, so the sample's recorded run replays as before). Called only with a live provider; with the offline
// mock (replay) or no provider the built-in reader (read.ts) is used and the trail says so.
//
// What is sent: the scrubbed sentences of one meeting, each with its speaker PLACEHOLDER and time; the open questions
// and working assumptions with the role they are addressed to; and the statements of the requirements that share
// terms with the meeting. Nothing else: no document names, no names of people, no answers given by people.
import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { ProviderHub } from '../providers/types.ts';
import type { Confidence } from '../../../shared/types.ts';
import { isSpeakerPlaceholder } from '../intake/transcript.ts';
import { terms, type Found, type MeetingInput, type MeetingSentence, type Targets } from './read.ts';

export const DECISIONS_PROMPT_VERSION = 'decisions@1';
export const DECISIONS_SYSTEM = `You read the record of one project meeting (a transcript or notes) and say what the meeting settled.

You are given numbered meeting sentences (each with the speaker's role placeholder and time when known), the project's open questions and working assumptions with the role each is addressed to, and the statements of requirements the meeting may touch.

Propose only what a sentence plausibly settles. Be precise, not plentiful: when unsure, propose nothing.
Kinds:
- "answer-question": an open question the meeting answered. targetId is the question id; "proposed" is the answer in plain words.
- "edit-requirement": a requirement whose value the meeting changed. targetId is the requirement id; "proposed" is the full new statement, changing only what the meeting changed.
- "confirm-assumption": a working assumption the meeting confirmed or corrected. targetId is the question id; "proposed" is what is now confirmed.
- "new-question": a point the meeting said is still open and no question covers. targetId is null; "proposed" is the question; "addressedTo" is the role that should answer it.

Rules:
1. Cite one to three sentence ids from the input in "sentenceIds"; the last one must be the sentence that settles it (or leaves it open).
2. Use only ids that appear in the input. Do not invent numbers, dates, systems or policies that are not in the cited sentences.
3. Never name a person. Speakers appear only as placeholders such as [Staff: Data Lead] or [Speaker 2]; refer to roles only.
4. A sentence that says something is still open, to be checked, or not decided does not answer anything.
5. "confidence" is high when the sentence plainly settles the item, medium when it very likely does, low otherwise.
6. "reason" is one short sentence on why.

Reply with JSON only.`;

export const decisionsSchema = z.object({
  proposals: z.array(z.object({
    kind: z.enum(['answer-question', 'edit-requirement', 'new-question', 'confirm-assumption']),
    targetId: z.string().nullable(),
    sentenceIds: z.array(z.string()).min(1).max(3),
    proposed: z.string(),
    addressedTo: z.string().nullable().default(null),
    confidence: z.enum(['high', 'medium', 'low']),
    reason: z.string().default(''),
  })).max(40),
});
export type DecisionsOutput = z.infer<typeof decisionsSchema>;

const MAX_SENTENCES = 600;
const MAX_REQUIREMENTS = 40;

/** The payload for one meeting, and the sentence labels it uses. Only placeholders, never names. */
export function decisionsPayload(m: MeetingInput, t: Targets): { user: string; labels: Map<string, MeetingSentence>; sentIds: Set<string> } {
  const labels = new Map<string, MeetingSentence>();
  const lines: string[] = [];
  const sents = m.sentences.filter((s) => s.kind !== 'heading').sort((a, b) => a.idx - b.idx).slice(0, MAX_SENTENCES);
  for (const s of sents) {
    const label = `S-${s.idx}`;
    labels.set(label, s);
    const who = isSpeakerPlaceholder(s.speaker) ? `${s.speaker} ` : '';
    lines.push(`${label} ${who}${s.at ? `${s.at} ` : ''}${s.text.replace(/\s+/g, ' ')}`);
  }
  const said = terms(sents.map((s) => s.text).join(' '));
  const reqs = t.requirements
    .map((r) => ({ r, n: [...terms(r.statement)].filter((x) => said.has(x)).length }))
    .filter((x) => x.n >= 2).sort((a, b) => b.n - a.n).slice(0, MAX_REQUIREMENTS).map((x) => x.r);
  const qs = t.questions.slice(0, 80);
  const user = [
    `Meeting${m.date ? ` on ${m.date}` : ''}, ${sents.length} sentences:`,
    ...lines,
    '',
    qs.length ? 'Open questions and working assumptions:' : 'There are no open questions.',
    ...qs.map((q) => `${q.id} (${q.state === 'assumed' ? `accepted as an assumption${q.assumed ? `: ${q.assumed}` : ''}` : 'open'}; addressed to ${q.addressedTo || 'no role'}): ${q.text}`),
    '',
    reqs.length ? 'Requirements the meeting may touch:' : 'No requirement shares terms with the meeting.',
    ...reqs.map((r) => `${r.id}: ${r.statement}`),
  ].join('\n');
  return { user, labels, sentIds: new Set([...qs.map((q) => q.id), ...reqs.map((r) => r.id)]) };
}

/** Whether a live model can be asked (not the offline mock, not missing). */
export function liveModel(providers: ProviderHub | undefined): boolean {
  return !!providers && providers.active().id !== 'mock';
}

/**
 * Ask the model about one meeting. Returns undefined when no live model answered (the caller then uses the built-in
 * reader). Every id the model returns is checked against what was sent; anything else is dropped.
 */
export async function modelRead(providers: ProviderHub | undefined, m: MeetingInput, t: Targets, signal?: AbortSignal): Promise<Found[] | undefined> {
  if (!liveModel(providers)) return undefined;
  const { user, labels, sentIds } = decisionsPayload(m, t);
  let res;
  try {
    res = await providers!.active().complete({
      stage: 'quality', task: 'decisions', promptVersion: DECISIONS_PROMPT_VERSION, system: DECISIONS_SYSTEM, user, schema: decisionsSchema,
      replay: { docHash: createHash('sha256').update(user).digest('hex'), chunkKey: m.docId }, maxTokens: 4000, signal,
    });
  } catch {
    return undefined;
  }
  if (res.mode !== 'live') return undefined;
  const qs = new Map(t.questions.map((q) => [q.id, q]));
  const rs = new Map(t.requirements.map((r) => [r.id, r]));
  const out: Found[] = [];
  for (const p of res.output.proposals) {
    const cites = p.sentenceIds.map((id) => labels.get(id.trim())).filter((s): s is MeetingSentence => !!s);
    const proposed = p.proposed.replace(/\s+/g, ' ').trim().slice(0, 1500);
    if (!cites.length || !proposed) continue;
    const base = { cites, meetingDate: m.date, confidence: p.confidence as Confidence, why: `The model: ${p.reason.replace(/\s+/g, ' ').trim().slice(0, 300) || 'no reason given.'}`, score: p.confidence === 'high' ? 3 : p.confidence === 'medium' ? 2 : 1 };
    const id = p.targetId?.trim() ?? '';
    if (p.kind === 'new-question') { out.push({ ...base, kind: p.kind, proposed, addressedTo: p.addressedTo?.trim().slice(0, 120) || 'Business owner' }); continue; }
    if (!sentIds.has(id)) continue;
    if ((p.kind === 'answer-question' || p.kind === 'confirm-assumption') && qs.has(id)) {
      const q = qs.get(id)!;
      if ((p.kind === 'confirm-assumption') !== (q.state === 'assumed')) continue;
      out.push({ ...base, kind: p.kind, target: { id, kind: 'question', text: q.text }, proposed, current: q.assumed });
    } else if (p.kind === 'edit-requirement' && rs.has(id)) {
      const r = rs.get(id)!;
      if (proposed === r.statement) continue;
      out.push({ ...base, kind: p.kind, target: { id, kind: 'requirement', text: r.statement }, proposed, current: r.statement });
    }
  }
  return out;
}
