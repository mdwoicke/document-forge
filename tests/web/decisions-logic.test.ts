// Pure helpers behind the decision trail screen (web/src/screens/decisions/decisions-logic.ts). Invented data only.
import { describe, expect, it } from 'vitest';
import type { DecisionProposal, MeetingDoc } from '../../shared/decisions.ts';
import {
  acceptedToast, cardTitle, citeWho, confidenceBadge, decidedLine, foundByText, groupProposals, longDate, meetingLine, namesStatus, proposedLabel, readText, showRefreshLink,
  statusCounts,
} from '../../web/src/screens/decisions/decisions-logic.ts';

const cite = { docId: 'doc_a', docName: 'Weekly sync.vtt', sentenceId: 'S-3', text: 'We agreed 30 minutes.', speaker: '[Speaker 1]', at: '00:14:32' };
const p = (over: Partial<DecisionProposal>): DecisionProposal => ({
  id: 'DEC-001', kind: 'answer-question', status: 'proposed', summary: 'Answer Q-01: 30 minutes.', proposed: '30 minutes.', cites: [cite],
  confidence: 'high', foundBy: 'reader', target: { id: 'Q-01', kind: 'question', text: 'How soon?' }, ...over,
});

describe('grouping and counts', () => {
  const ps = [
    p({ id: 'DEC-004', kind: 'new-question', target: undefined, confidence: 'low', addressedTo: 'Data Lead' }),
    p({ id: 'DEC-002', kind: 'edit-requirement', target: { id: 'REQ-001', kind: 'requirement', text: 'within 2 hours' } }),
    p({ id: 'DEC-003', confidence: 'medium' }),
    p({ id: 'DEC-001' }),
    p({ id: 'DEC-005', status: 'dismissed' }),
    p({ id: 'DEC-006', status: 'accepted' }),
  ];
  it('groups by kind in a fixed order, most confident first, and only for the chosen status', () => {
    const g = groupProposals(ps, 'proposed');
    expect(g.map((x) => [x.label, x.items.map((i) => i.id)])).toEqual([
      ['Answers to open questions', ['DEC-001', 'DEC-003']],
      ['Changed requirement values', ['DEC-002']],
      ['Points left open', ['DEC-004']],
    ]);
    expect(groupProposals(ps, 'dismissed').map((x) => x.items.length)).toEqual([1]);
    expect(groupProposals([], 'accepted')).toEqual([]);
  });
  it('counts each status and shows the refresh link once anything was accepted', () => {
    expect(statusCounts(ps)).toEqual({ proposed: 4, accepted: 1, dismissed: 1 });
    expect(showRefreshLink(ps)).toBe(true);
    expect(showRefreshLink(ps.filter((x) => x.status !== 'accepted'))).toBe(false);
  });
});

describe('wording', () => {
  it('names speakers by placeholder and time only, never anything else', () => {
    expect(citeWho(cite)).toBe('[Speaker 1] at 00:14:32');
    expect(citeWho({ ...cite, speaker: '[Staff: Data Lead]', at: undefined })).toBe('[Staff: Data Lead]');
    expect(citeWho({ ...cite, speaker: 'Jordan Pike', at: undefined })).toBe('Speaker not recorded');
  });
  it('confidence reads as a badge, and how it was found in one line', () => {
    expect(confidenceBadge('high')).toEqual({ text: 'High confidence', tone: 'green' });
    expect(confidenceBadge('low').tone).toBe('amber');
    expect(foundByText({ foundBy: 'reader', why: 'Settled wording.' })).toBe('Found by the built-in reader. Settled wording.');
    expect(foundByText({ foundBy: 'model', why: 'The model: it says so.' })).toBe('Found by the model. it says so.');
  });
  it('meetings read as one plain line, with what happens to names', () => {
    const m: MeetingDoc = { docId: 'd', name: 'Sync.vtt', date: '2026-12-09', kind: 'transcript', sentences: 41, speakers: 1, names: 'removed', readAt: '2026-12-10T09:00:00Z' };
    expect(meetingLine(m)).toBe('9 December 2026 · transcript · 41 sentences · 1 speaker');
    expect(meetingLine({ ...m, kind: 'notes', date: undefined })).toBe('Date not stated · notes · 41 sentences');
    expect(readText(m)).toBe('Read 10 December 2026');
    expect(namesStatus(m)).toEqual({ text: 'Names removed', tone: 'green' });
    const refused = namesStatus({ ...m, names: 'not-removed' });
    expect(refused.help).toContain('Upload it again so staff names are removed first');
    expect(readText({ ...m, names: 'not-removed' })).toBe('Not read');
  });
  it('a decided proposal says who decided and when; the toast says what changed', () => {
    expect(decidedLine(p({ status: 'accepted', decidedBy: 'Ari Lead', decidedAt: '2026-12-10T10:00:00Z', acceptedText: 'x' }))).toBe('Accepted by Ari Lead on 10 December 2026, edited first.');
    expect(decidedLine(p({ status: 'dismissed', decidedBy: 'Ari Lead', dismissReason: 'Said in passing.' }))).toBe('Dismissed by Ari Lead: Said in passing.');
    expect(acceptedToast(p({}))).toBe('Q-01 is answered.');
    expect(acceptedToast(p({ kind: 'new-question', target: undefined, addressedTo: 'Data Lead' }))).toBe('The question was added for the Data Lead.');
    expect(longDate('2027-01-04')).toBe('4 January 2027');
    expect(acceptedToast(p({ kind: 'new-question', target: undefined, addressedTo: 'Business owner' }))).toBe('The question was added for the business owner.');
  });
  it('card headings stay short, and the label says what became of the text', () => {
    expect(cardTitle(p({}))).toBe('Answer Q-01');
    expect(cardTitle(p({ kind: 'new-question', target: undefined, addressedTo: 'Business owner', relatedId: 'REQ-012' }))).toBe('Ask the business owner a new question about REQ-012');
    expect(cardTitle(p({ kind: 'edit-requirement', target: { id: 'REQ-001', kind: 'requirement', text: 'x' } }))).toBe('Change the wording of REQ-001');
    expect(proposedLabel(p({}))).toBe('Proposed answer');
    expect(proposedLabel(p({ status: 'accepted' }))).toBe('Answer saved');
    expect(proposedLabel(p({ kind: 'new-question', addressedTo: 'Data Lead' }))).toBe('Question for the Data Lead');
  });
  it('no visible text says "node" or "graph"', async () => {
    const { readFileSync } = await import('node:fs');
    for (const f of ['decisions-logic.ts', 'DecisionTrail.tsx']) {
      const src = readFileSync(new URL(`../../web/src/screens/decisions/${f}`, import.meta.url), 'utf8');
      const strings = [...src.matchAll(/'([^'\n]*)'|`([^`\n]*)`|>([^<>{}\n]+)</g)].map((m) => m[1] ?? m[2] ?? m[3]).filter((s) => /[a-z] [a-z]/i.test(s));
      expect(strings.filter((s) => /\b(?:node|graph)s?\b/i.test(s)), f).toEqual([]);
    }
  });
});
