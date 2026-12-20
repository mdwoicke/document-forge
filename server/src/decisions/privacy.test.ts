// Privacy first (shared/decisions.ts, PRIVACY AND NAMES): speaker labels are captured as staff names before scrubbing,
// replaced everywhere by a role placeholder or a stable "[Speaker N]", and never stored, logged, audited, proposed or
// sent to a model. A transcript scrubbed with profile 1 is refused. All names are invented.
import { test, expect, beforeAll, afterAll, describe, vi } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ingestDocument } from '../routes/intake.ts';
import { loadCaptured } from '../stakeholders/store.ts';
import { loadTurns, parseVtt, speakerLabel, turnsFromLines } from '../intake/transcript.ts';
import { NOTES_MD, NAMES, TXT, VTT, VTT_WITH_ROLE, dumpDatabase, leaks, seedProject, startHarness, type Harness } from './test-fixtures.ts';

let h: Harness;
let key = '';
let projectId = '';
const logged: string[] = [];
const spies: ReturnType<typeof vi.spyOn>[] = [];

beforeAll(async () => {
  for (const m of ['log', 'info', 'warn', 'error', 'debug'] as const) {
    spies.push(vi.spyOn(console, m).mockImplementation((...a: unknown[]) => { logged.push(a.map(String).join(' ')); }));
  }
  const write = process.stdout.write.bind(process.stdout);
  spies.push(vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: unknown, ...rest: unknown[]) => { logged.push(String(chunk)); return (write as (...x: unknown[]) => boolean)(chunk, ...rest); }) as typeof process.stdout.write));
  h = await startHarness('decisions-privacy');
  ({ key, id: projectId } = await seedProject(h));
});
afterAll(async () => {
  for (const s of spies) s.mockRestore();
  await h.close();
});

const sentencesOf = (docId: string, version = 1) => h.ctx.repo.sentences(`${docId}_v${version}`);
const speakersOf = (docId: string, version = 1) => [...loadTurns(h.ctx.db, `${docId}_v${version}`).values()].map((t) => t.speaker);

describe('speaker labels', () => {
  test('a .vtt <v Name> tag, Zoom "Name:" and recorder labels are read as speakers apart from the words', () => {
    const doc = parseVtt(VTT);
    expect(doc.transcript).toBe(true);
    const turns = doc.blocks.filter((b) => b.type === 'paragraph' && b.speaker);
    expect(turns.map((b) => (b as { speaker: string }).speaker)).toEqual(['Jordan Pike', 'Sam Ortiz', 'Jordan Pike', 'Sam Ortiz', 'Riley Chen', 'Sam Ortiz']);
    expect(turns[2]).toMatchObject({ at: '00:14:32', text: 'We agreed the acknowledgement file goes back within 30 minutes of receipt, not 2 hours.' });
    // the words never carry the label
    for (const b of turns) expect((b as { text: string }).text).not.toMatch(/Jordan Pike|Sam Ortiz|Riley Chen|<v/);
    const zoom = parseVtt('WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nJordan Pike: We agreed it.\n');
    expect(zoom.blocks[0]).toMatchObject({ speaker: 'Jordan Pike', text: 'We agreed it.' });
    expect(speakerLabel('Speaker 3')).toEqual({ generic: 'Speaker 3' });
    expect(speakerLabel('JORDAN PIKE')).toEqual({ name: 'Jordan Pike' });
    expect(speakerLabel('Date')).toBeUndefined();
    expect(speakerLabel('Data Lead')).toBeUndefined();
  });

  test('notes with "Owner:" and "Date:" lines are not taken for a transcript', () => {
    expect(turnsFromLines(['Date: 9 December 2026', 'Owner: Data Lead', 'Action: send the file', 'Decision: reject duplicates', 'Note: none'])).toBeUndefined();
    expect(turnsFromLines(TXT.split('\n'))?.turns.map((t) => t.speaker)).toEqual(['Sam Ortiz', 'Riley', 'Avery Quinlan', 'Riley', 'Sam Ortiz']);
  });
});

describe('names never stored, proposed, audited, logged or sent', () => {
  let vttId = '';
  let txtId = '';
  test('uploading a .vtt captures every speaker as a staff name before scrubbing', async () => {
    const r = await h.upload(key, 'Weekly sync.vtt', VTT);
    expect(r.status).toBe(201);
    vttId = r.json.doc.id;
    expect(r.json.doc).toMatchObject({ docType: 'meeting-notes', format: 'vtt' });
    expect(r.json.version.scrub.profile).toBe(2);
    const captured = loadCaptured(h.ctx, projectId).filter((c) => c.docId === vttId);
    expect([...new Set(captured.map((c) => c.name))].sort()).toEqual(['Jordan Pike', 'Riley Chen', 'Sam Ortiz']);
    expect(captured.every((c) => c.source === 'Speaker label')).toBe(true);
  });

  test('stored sentences hold placeholders only, and each sentence keeps its speaker placeholder and time', () => {
    const s = sentencesOf(vttId);
    expect(leaks(s.map((x) => `${x.text} ${x.sectionPath.join(' ')}`).join('\n'))).toEqual([]);
    // "Thanks Jordan" in another speaker's turn is replaced too
    expect(s.some((x) => /^Thanks \[Speaker 1\]\./.test(x.text))).toBe(true);
    expect(speakersOf(vttId).filter(Boolean)).toEqual(expect.arrayContaining(['[Speaker 1]', '[Speaker 2]', '[Speaker 3]']));
    const t = loadTurns(h.ctx.db, `${vttId}_v1`);
    const agreed = s.find((x) => x.text.startsWith('We agreed the acknowledgement'))!;
    expect(t.get(agreed.idx)).toMatchObject({ speaker: '[Speaker 1]', at: '00:14:32' });
  });

  test('"[Speaker N]" is stable for the project: the same person keeps the same number in another document', async () => {
    const r = await h.upload(key, 'Follow-up call.txt', TXT);
    expect(r.status).toBe(201);
    txtId = r.json.doc.id;
    const turns = speakersOf(txtId);
    // Sam Ortiz spoke second in the first meeting and first here: still [Speaker 2]
    expect(turns[0]).toBe('[Speaker 2]');
    const s = sentencesOf(txtId);
    const text = s.map((x) => x.text).join('\n');
    expect(leaks(text)).toEqual([]);
    // capitals with a time ("SAM ORTIZ  10:02"), a one-word label ("Riley:") and a name in running text are all replaced
    expect(new Set(turns.filter(Boolean))).toEqual(new Set(['[Speaker 2]', '[Speaker 4]', '[Speaker 5]']));
    expect(text).toContain('[Speaker 1] asked for the acknowledgement numbers');
    expect(text).toMatch(/^\[Speaker 4\], did the employer group team/m);
  });

  test('a speaker the register knows by role is shown as "[Staff: <role>]"', async () => {
    await h.upload(key, 'Kickoff notes.md', NOTES_MD);
    const r = await h.upload(key, 'Short call.vtt', VTT_WITH_ROLE);
    const turns = speakersOf(r.json.doc.id);
    expect(turns[0]).toBe('[Staff: Data Lead]');
    expect(turns[1]).toBe('[Speaker 2]');
    expect(sentencesOf(r.json.doc.id).map((x) => x.text).join(' ')).toContain('Thanks [Staff: Data Lead]');
  });

  test('reading meetings with a live model sends placeholders only, never a name', async () => {
    h.setProvider('claude', { proposals: [{ kind: 'answer-question', targetId: 'Q-01', sentenceIds: ['S-3'], proposed: 'Within 30 minutes of receipt.', addressedTo: null, confidence: 'high', reason: 'The meeting agreed it.' }] });
    const r = await h.call('POST', `/api/projects/${key}/decisions/read`, { as: 'author', body: {} });
    expect(r.status).toBe(200);
    expect(r.json.reader).toBe('model');
    expect(h.seen.length).toBeGreaterThan(0);
    for (const req of h.seen) {
      expect(req.task).toBe('decisions');
      expect(req.promptVersion).toBe('decisions@1');
      expect(leaks(`${req.system}\n${req.user}`)).toEqual([]);
    }
    const all = h.seen.map((x) => x.user).join('\n');
    expect(all).toContain('[Speaker 1] 00:14:32 We agreed the acknowledgement file');
    expect(all).toContain('Q-01 (open; addressed to Integration Platform Lead)');
    h.setProvider(undefined);
  });

  test('the built-in reader runs without any model call when the provider is the offline mock', async () => {
    const before = h.seen.length;
    h.setProvider('mock');
    const r = await h.call('POST', `/api/projects/${key}/decisions/read`, { as: 'author', body: {} });
    expect(r.status).toBe(200);
    expect(r.json.reader).toBe('built-in');
    expect(h.seen.length).toBe(before);
    h.setProvider(undefined);
  });

  test('proposals, cites, audit entries, the whole database and the log hold no name', async () => {
    const t = await h.call('GET', `/api/projects/${key}/decisions`, { as: 'viewer' });
    expect(t.json.proposals.length).toBeGreaterThan(0);
    expect(leaks(JSON.stringify(t.json))).toEqual([]);
    for (const p of t.json.proposals) for (const c of p.cites) if (c.speaker) expect(c.speaker).toMatch(/^\[(?:Staff: [^\]]+|Speaker \d+)\]$/);
    const audit = h.ctx.db.prepare('select action, target, detail from audit').all();
    expect(leaks(JSON.stringify(audit))).toEqual([]);
    expect(leaks(dumpDatabase(h.ctx))).toEqual([]);
    expect(leaks(logged.join('\n'))).toEqual([]);
    // nor in any file the app wrote to its data folder (the unscrubbed upload is not kept)
    const files = readdirSync(h.dir, { recursive: true, withFileTypes: true }).filter((f) => f.isFile() && !/\.(?:db|db-wal|db-shm|key)$/.test(f.name));
    for (const f of files) expect(leaks(readFileSync(join(f.parentPath, f.name), 'utf8'))).toEqual([]);
    expect(NAMES.length).toBe(5);
  });
});

describe('profile 1', () => {
  test('a transcript scrubbed with profile 1 is refused with a plain reason, and never read', async () => {
    const user = h.ctx.users.byUsername('admin')!;
    const project = h.ctx.repo.getProject(key)!;
    const out = await ingestDocument(h.ctx, project, { buffer: Buffer.from(VTT), fileName: 'Old sync.vtt', scrubProfile: 1 }, user);
    // profile 1 keeps no speaker at all beside the sentences
    expect(speakersOf(out.doc.id).every((s) => s === undefined)).toBe(true);
    const r = await h.call('POST', `/api/projects/${key}/decisions/read`, { as: 'author', body: { docId: out.doc.id } });
    expect(r.status).toBe(400);
    expect(r.json.error.message).toContain('Upload it again so staff names are removed first');
    const t = await h.call('GET', `/api/projects/${key}/decisions`, { as: 'viewer' });
    const m = t.json.meetings.find((x: { docId: string }) => x.docId === out.doc.id);
    expect(m).toMatchObject({ names: 'not-removed', kind: 'transcript' });
    expect(m.readAt).toBeUndefined();
    // reading everything skips it: no proposal cites it
    await h.call('POST', `/api/projects/${key}/decisions/read`, { as: 'author', body: {} });
    const after = await h.call('GET', `/api/projects/${key}/decisions`, { as: 'viewer' });
    expect(after.json.proposals.some((p: { cites: { docId: string }[] }) => p.cites.some((c) => c.docId === out.doc.id))).toBe(false);
  });
});

test('the decision trail code reads no stakeholder name store', () => {
  const dir = new URL('./', import.meta.url);
  for (const f of readdirSync(dir).filter((x) => x.endsWith('.ts') && !x.includes('test'))) {
    const src = readFileSync(new URL(f, dir), 'utf8');
    expect(src, f).not.toMatch(/stakeholders\/(?:store|load)\.ts/);
    expect(src, f).not.toMatch(/console\.(?:log|info|warn|error|debug)/);
  }
});
