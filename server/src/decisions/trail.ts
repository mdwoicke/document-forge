// The decision trail of a project (shared/decisions.ts): which meeting documents there are, reading them for
// proposals (the model with a live provider, else the built-in reader), and the summary the screen shows.
// Names: only stored (scrubbed) sentences and the speaker placeholders beside them are read; a document whose staff
// names were not removed (scrub profile 1, or a failed name read) is refused and never read or sent anywhere.
import type { Ctx } from '../context.ts';
import type { CoreCtx } from '../app.ts';
import type { GraphNode, QuestionData, RequirementData, SourceDoc, SourceDocVersion } from '../../../shared/types.ts';
import type { Cite, DecisionTrail, MeetingDoc } from '../../../shared/decisions.ts';
import { staffNameStatus } from '../scrub/scrub.ts';
import { assumedValue, questionState } from '../docs/signals.ts';
import { datesIn, parseDate, readMeetingRecords } from '../docs/people.ts';
import { isSpeakerPlaceholder, loadTurns } from '../intake/transcript.ts';
import { readMeetings, summaryOf, type Found, type MeetingInput, type MeetingSentence, type Targets } from './read.ts';
import { liveModel, modelRead } from './model.ts';
import { addProposal, ensureDecisionTables, hasKey, listProposals, markRead, readsOf, waitingTargets } from './store.ts';

export class DecisionError extends Error {
  code: 'not-found' | 'invalid' | 'conflict';
  constructor(code: DecisionError['code'], message: string) { super(message); this.code = code; }
}

export const REFUSED_NAMES = 'Staff names were not removed from this document, so the decision trail does not read it. Upload it again so staff names are removed first.';

interface Meeting { doc: SourceDoc; version: SourceDocVersion; transcript: boolean; names: MeetingDoc['names'] }

/** Meeting documents: meeting notes, and any document read as a transcript. */
export function meetings(ctx: Ctx, projectId: string): Meeting[] {
  const out: Meeting[] = [];
  for (const doc of ctx.repo.listDocs(projectId)) {
    const version = ctx.repo.getDocVersion(doc.id, doc.currentVersion);
    if (!version) continue;
    const transcript = loadTurns(ctx.db, version.id).size > 0;
    if (doc.docType !== 'meeting-notes' && !transcript) continue;
    const st = staffNameStatus(version.scrub);
    out.push({ doc, version, transcript, names: st === 'removed' ? 'removed' : st === 'failed' ? 'failed' : 'not-removed' });
  }
  return out;
}

/** The date of a meeting: in its file name, else a full date near the top of the document. */
function meetingDate(name: string, sentences: { idx: number; text: string }[]): string | undefined {
  return datesIn(name)[0] ?? sentences.slice(0, 15).map((s) => parseDate(s.text)).find(Boolean);
}

function inputOf(ctx: Ctx, m: Meeting): MeetingInput {
  const stored = ctx.repo.sentences(m.version.id).slice().sort((a, b) => a.idx - b.idx);
  const turns = loadTurns(ctx.db, m.version.id);
  let listed = new Set<string>();
  try { listed = new Set(readMeetingRecords([{ name: m.doc.name, sentences: stored }]).decisions.map((d) => d.full ?? d.text)); } catch { /* no lists */ }
  const sentences: MeetingSentence[] = stored.map((s) => {
    const t = turns.get(s.idx);
    return {
      id: s.id, docId: m.doc.id, docName: m.doc.name, idx: s.idx, hash: s.hash, text: s.text, kind: s.kind, sectionPath: s.sectionPath,
      speaker: isSpeakerPlaceholder(t?.speaker) ? t!.speaker : undefined, at: t?.at, listed: listed.has(s.text) || undefined,
    };
  });
  return { docId: m.doc.id, docName: m.doc.name, date: meetingDate(m.doc.name, stored), sentences };
}

/** Open questions, working assumptions and live requirements: what a meeting can settle. */
export function targetsOf(ctx: Ctx, projectId: string): Targets {
  const live = ctx.repo.nodes(projectId, { kind: ['question', 'requirement'] }).filter((n) => n.status !== 'retired');
  const questions: Targets['questions'] = [];
  for (const n of live.filter((x) => x.kind === 'question') as GraphNode<QuestionData>[]) {
    const st = questionState(n);
    if (st === 'answered') continue;
    const assumed = st === 'assumed' ? assumedValue(n) : undefined;
    if (st === 'assumed' && !assumed) {
      // accepted wholesale with nothing stated: still open as far as a meeting is concerned
      questions.push({ id: n.id, text: n.data.question ?? n.title, addressedTo: n.data.readdressedTo || n.data.addressedTo || '', state: 'open' });
      continue;
    }
    questions.push({ id: n.id, text: n.data.question ?? n.title, addressedTo: n.data.readdressedTo || n.data.addressedTo || '', state: st, assumed });
  }
  const requirements = (live.filter((x) => x.kind === 'requirement') as GraphNode<RequirementData>[])
    .filter((r) => r.data?.statement)
    .map((r) => ({ id: r.id, statement: r.data.statement, actor: r.data.actor, assumption: r.assumption }));
  return { questions, requirements };
}

export const citeOf = (s: MeetingSentence): Cite => {
  const c: Cite = { docId: s.docId, docName: s.docName, sentenceId: `S-${s.idx}`, text: s.text };
  if (isSpeakerPlaceholder(s.speaker)) c.speaker = s.speaker;
  if (s.at) c.at = s.at;
  return c;
};

const keyOf = (f: Found) => {
  const last = f.cites[f.cites.length - 1];
  return `${f.kind}|${f.target?.id ?? ''}|${last.docId}|${last.hash}`;
};

export interface ReadResult { added: number; read: number; refused: number; reader: 'model' | 'built-in' }

/**
 * Read the project's meeting documents (or one) and store new proposals. Documents whose staff names were not removed
 * are skipped (and refused when named). The model is asked only with a live provider.
 */
export async function readTrail(ctx: Ctx, projectId: string, opts: { docId?: string } = {}): Promise<ReadResult> {
  ensureDecisionTables(ctx.db);
  const all = meetings(ctx, projectId);
  let chosen = all;
  if (opts.docId) {
    const one = all.find((m) => m.doc.id === opts.docId);
    if (!one) {
      if (ctx.repo.getDoc(projectId, opts.docId)) throw new DecisionError('invalid', 'This document is not a meeting transcript or meeting notes, so there is nothing to read in it for the decision trail.');
      throw new DecisionError('not-found', 'This document is not in the project.');
    }
    if (one.names !== 'removed') throw new DecisionError('invalid', REFUSED_NAMES);
    chosen = [one];
  }
  const ok = chosen.filter((m) => m.names === 'removed');
  const targets = targetsOf(ctx, projectId);
  const providers = (ctx as CoreCtx).providers;
  const useModel = liveModel(providers);
  let usedModel = false;
  const waiting = waitingTargets(ctx.db, projectId);
  const now = new Date().toISOString();
  let added = 0;
  for (const m of ok) {
    const input = inputOf(ctx, m);
    let found: Found[] | undefined;
    if (useModel) { found = await modelRead(providers, input, targets); if (found) usedModel = true; }
    found ??= readMeetings([input], targets);
    for (const f of found) {
      const key = keyOf(f);
      if (hasKey(ctx.db, projectId, key)) continue;
      if (f.target && waiting.has(`${f.kind}|${f.target.id}`)) continue;
      const id = addProposal(ctx.db, projectId, {
        key, kind: f.kind, target: f.target, summary: summaryOf(f), proposed: f.proposed, current: f.current, addressedTo: f.addressedTo,
        relatedId: f.relatedId, cites: f.cites.map(citeOf), meetingDate: f.meetingDate, confidence: f.confidence,
        foundBy: usedModel && useModel ? 'model' : 'reader', why: f.why,
      }, now);
      if (id) { added++; if (f.target) waiting.add(`${f.kind}|${f.target.id}`); }
    }
    markRead(ctx.db, projectId, m.doc.id, m.version.version, now, found && usedModel ? 'model' : 'built-in');
  }
  return { added, read: ok.length, refused: chosen.length - ok.length, reader: usedModel ? 'model' : 'built-in' };
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The trail as the screen shows it. Proposals are listed without their internal key or reasoning store fields. */
export function trailOf(ctx: Ctx, projectId: string): DecisionTrail {
  ensureDecisionTables(ctx.db);
  const reads = readsOf(ctx.db, projectId);
  const ms: MeetingDoc[] = meetings(ctx, projectId).map((m) => {
    const turns = loadTurns(ctx.db, m.version.id);
    const speakers = new Set([...turns.values()].map((t) => t.speaker).filter(isSpeakerPlaceholder));
    const r = reads.get(m.doc.id);
    const out: MeetingDoc = {
      docId: m.doc.id, name: m.doc.name, kind: m.transcript ? 'transcript' : 'notes', sentences: m.version.sentenceCount, speakers: speakers.size, names: m.names,
    };
    const date = meetingDate(m.doc.name, ctx.repo.sentences(m.version.id).sort((a, b) => a.idx - b.idx).slice(0, 15));
    if (date) out.date = date;
    if (r && r.version === m.version.version) out.readAt = r.at;
    return out;
  });
  const proposals = listProposals(ctx.db, projectId);
  const waiting = proposals.filter((p) => p.status === 'proposed');
  const count = (k: string) => waiting.filter((p) => p.kind === k).length;
  const parts = [
    count('answer-question') && plural(count('answer-question'), 'answer'),
    count('edit-requirement') && plural(count('edit-requirement'), 'requirement change'),
    count('new-question') && plural(count('new-question'), 'new question'),
    count('confirm-assumption') && plural(count('confirm-assumption'), 'assumption to confirm', 'assumptions to confirm'),
  ].filter(Boolean);
  const read = ms.filter((m) => m.readAt).length;
  const summary = !ms.length
    ? 'No meeting transcripts or notes yet. Upload one on Intake (.vtt, .srt, .docx or .txt), then read it here.'
    : !read
      ? `${plural(ms.length, 'meeting')} to read. Nothing changes until a person accepts a proposal.`
      : `${plural(read, 'meeting')} read: ${plural(waiting.length, 'proposal')} waiting${parts.length ? ` (${parts.join(', ')})` : ''}.`;
  const last = [...reads.values()].sort((a, b) => b.at.localeCompare(a.at))[0];
  return { meetings: ms, proposals, summary, reader: last?.reader === 'model' ? 'model' : 'built-in' };
}
