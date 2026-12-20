import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { Sentence } from '../../../shared/types.ts';
import { parseFile } from '../intake/parse.ts';
import { segment } from '../intake/segment.ts';
import { scrubSentences, type ScrubMemory } from '../scrub/scrub.ts';
import { extractStakeholders, isPersonName, type ExtractDoc } from './extract.ts';

const root = fileURLToPath(new URL('../../../', import.meta.url));

/** Read files the way intake does (parse, segment, scrub); a later file with the same doc id is a new version. */
async function load(dir: string, files: { file: string; doc: string }[]) {
  const docs = new Map<string, ExtractDoc>();
  const memory: Record<string, ScrubMemory> = {};
  for (const { file, doc } of files) {
    const d = docs.get(doc) ?? docs.set(doc, { id: doc, name: file, versions: [] }).get(doc)!;
    const version = d.versions.length + 1;
    const parsed = await parseFile(readFileSync(`${root}${dir}/${file}`), file);
    const seg = segment(parsed, { docId: doc, docVersionId: `${doc}_v${version}` });
    const scrubbed = scrubSentences(seg.sentences, seg.outline, memory[doc]);
    memory[doc] = scrubbed.memory;
    d.versions.push({ version, sentences: scrubbed.sentences });
  }
  return { docs: [...docs.values()], memory };
}

describe('stakeholder extraction: test pack 01', async () => {
  const input = await load('test-docs/01-eligibility-enrollment-feed', [
    { file: 'BRD-eligibility-feed-modernization-v1.docx', doc: 'brd' }, { file: 'BRD-eligibility-feed-modernization-v2.docx', doc: 'brd' },
    { file: 'FRD-eligibility-feed-v1.docx', doc: 'frd' }, { file: 'current-gen-tech-spec-VEES-extract.docx', doc: 'spec' },
    { file: 'kickoff-notes.md', doc: 'kickoff' }, { file: 'requirements-tracker.xlsx', doc: 'tracker' },
  ]);
  const r = extractStakeholders({ ...input, questions: [{ id: 'Q-001', addressedTo: 'Records Manager', question: 'How long are files kept?' }] });
  const byName = (n: string) => r.stakeholders.find((s) => s.name === n);

  it('finds the people named in sign-off tables, revision history and kickoff notes, with their roles', () => {
    expect(byName('Jordan Pike')).toMatchObject({ role: 'Senior Business Analyst', nameStatus: 'named' });
    expect(byName('Owen Marchetti')).toMatchObject({ role: 'Program Director', organisation: 'VCDP Operations' });
    expect(byName('Lucia Brandt')?.role).toBe('Enrollment Operations Manager');
    expect(byName('Keiko Danvers')?.role).toBe('Integration Architect');
    expect(byName('Harlan Byrd')?.role).toBe('Systems Analyst');
  });

  it('restores names the scrubber replaced when the same name appears in clear elsewhere', () => {
    // the BRD approvals table stores "Name: [NAME-1]"; the kickoff notes name Theresa Calloway in clear
    const brd = input.docs.find((d) => d.id === 'brd')!;
    expect(brd.versions[0].sentences.some((s) => /Executive Sponsor.*\[NAME-\d+\]/.test(s.text))).toBe(true);
    const t = byName('Theresa Calloway')!;
    expect(t.role).toBe('Executive Sponsor');
    expect(t.ties.some((x) => x.kind === 'approval' && /^Approved/.test(x.text))).toBe(true);
    expect(r.restored).toBeGreaterThanOrEqual(8);
    expect(r.stakeholders.some((s) => /\[NAME-/.test(s.name ?? ''))).toBe(false);
  });

  it('counts a sentence repeated in the next version once, and links each mention to its sentence', () => {
    const t = byName('Theresa Calloway')!;
    const brdMentions = t.mentions.filter((m) => m.docId === 'brd');
    expect(new Set(brdMentions.map((m) => m.sentence.text)).size).toBe(brdMentions.length);
    expect(t.mentions.every((m) => m.sentenceId === m.sentence.id)).toBe(true);
    expect(t.places).toBe(t.mentions.length);
  });

  it('lists a role that has questions but no named person', () => {
    const rm = r.stakeholders.find((s) => s.role === 'Records Manager')!;
    expect(rm.nameStatus).toBe('none');
    expect(rm.ties).toEqual([{ kind: 'question', id: 'Q-001', text: 'How long are files kept?' }]);
  });
});

describe('stakeholder extraction: the shipped sample', async () => {
  const input = await load('samples/eligibility-intake/files', [
    { file: 'BRD-Eligibility-File-Intake-v1.docx', doc: 'brd' }, { file: 'BRD-Eligibility-File-Intake-v2.docx', doc: 'brd' },
    { file: 'TechSpec-Eligibility-Intake-PlanCore6-PriorGen.docx', doc: 'spec' }, { file: 'Kickoff-Meeting-Notes.md', doc: 'kickoff' },
    { file: 'Companion-Guide-Excerpt.md', doc: 'guide' },
  ]);
  const r = extractStakeholders(input);
  const role = (x: string) => r.stakeholders.find((s) => s.role === x);

  it('keeps the people whose names were scrubbed, with their roles', () => {
    expect(r.stakeholders.filter((s) => s.nameStatus === 'named')).toEqual([]);
    expect(role('Compliance Officer')?.nameStatus).toBe('withheld');
    expect(role('Business Sponsor')).toMatchObject({ nameStatus: 'withheld', organisation: 'Vice President of Member Services' });
  });

  it('lists the roles in the attendee list and action items that have no named person', () => {
    expect(role('Integration Lead')).toMatchObject({ nameStatus: 'none', organisation: 'Meridian Enrollment Hub' });
    expect(role('Tidewater Data Exchange Account Manager')?.ties.some((t) => t.kind === 'action')).toBe(true);
    expect(r.stakeholders.length).toBeGreaterThanOrEqual(8);
  });
});

describe('stakeholder extraction: merging', () => {
  const s = (idx: number, text: string, extra: Partial<Sentence> = {}): Sentence => ({ id: `d_v1:${idx}`, docId: 'd', docVersionId: 'd_v1', idx, sectionPath: ['Notes'], kind: 'prose', text, hash: String(idx), ...extra });
  it('joins "D. Whitfield" to "Dana Whitfield" when the role agrees, and keeps a different person apart', () => {
    const r = extractStakeholders({
      docs: [{ id: 'd', name: 'notes.md', versions: [{ version: 1, sentences: [
        s(0, 'Attendees: Dana Whitfield (Product Owner, Enrollment Operations), Raj Patel (QA Lead)'),
        s(1, 'Prepared by: D. Whitfield, Product Owner'),
        s(2, 'Approved by: D. Whitfield, Finance Controller'),
      ] }] }], memory: {},
    });
    const dana = r.stakeholders.find((x) => x.name === 'Dana Whitfield')!;
    expect(dana).toMatchObject({ role: 'Product Owner', organisation: 'Enrollment Operations', places: 2 });
    expect(r.stakeholders.find((x) => x.name === 'D. Whitfield')?.role).toBe('Finance Controller');
    expect(r.stakeholders.find((x) => x.name === 'Raj Patel')?.role).toBe('QA Lead');
  });

  it('tells names from roles', () => {
    expect(isPersonName('Dana Whitfield')).toBe(true);
    expect(isPersonName('Enrollment Operations Manager')).toBe(false);
    expect(isPersonName('Business Analyst')).toBe(false);
  });
});
