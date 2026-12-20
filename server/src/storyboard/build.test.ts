// Storyboard frames from a seeded project: owners and gates from the agent cards, real example ids, "passed by" from
// the audit log (a reopen clears it), and a stage that has not run says so and draws from its card only.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AGENT_CARDS } from '../pipeline/cards.ts';
import { loadGraph } from '../docs/graph.ts';
import { seedStoryboard } from './fixture.ts';
import { buildStoryboard, cardRoles, plainWords, hasRun, oneLine, passedFor, readExtras, storyboard } from './build.ts';
import type { Storyboard } from '../../../shared/storyboard.ts';

let dir: string; let sb: Storyboard; let seed: ReturnType<typeof seedStoryboard>;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'forge-storyboard-build-'));
  seed = seedStoryboard(dir);
  sb = storyboard(seed.ctx, seed.project.id);
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const frame = (s: string) => sb.frames.find((f) => f.stage === s)!;

describe('frames', () => {
  it('has one frame per stage, in pipeline order, numbered 1 to 11, each linking to its stage', () => {
    expect(sb.frames.map((f) => f.number)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
    expect(sb.frames.map((f) => f.stage)).toEqual(AGENT_CARDS.map((c) => c.stage));
    expect(frame('design').link).toBe('#/p/ELIG/design');
    expect(sb.project).toEqual({ key: 'ELIG', name: 'Eligibility File Intake' });
  });
  it('takes owner, agent, purpose and gate from the agent cards', () => {
    for (const f of sb.frames) {
      const c = AGENT_CARDS.find((k) => k.stage === f.stage)!;
      expect([f.owner, f.agent, f.purpose, f.gate]).toEqual([c.supportsRole, c.agentName, plainWords(c.purpose), plainWords(c.humanGate)]);
    }
  });
  it('never says "node" or "graph" to a reader', () => {
    for (const f of sb.frames) {
      const shown = [f.title, f.owner, f.agent, f.purpose, f.gate, f.note ?? '', ...f.inputs, ...f.outputs, ...f.examples.map((e) => e.text)].join(' | ');
      expect(shown, f.stage).not.toMatch(/\b(node|nodes|graph)\b/i);
    }
    expect(sb.summary).not.toMatch(/\b(node|graph)\b/i);
    expect(plainWords('keeping one Jira issue per graph item')).toBe('keeping one Jira issue per project item');
    expect(plainWords('using only the project graph. All other documents are rendered directly from the graph.')).toBe('using only the project. All other documents are rendered directly from the project.');
  });
  it('says a stage has not run yet and draws only from its card', () => {
    const d = frame('documents');
    expect(d.state).toBe('locked');
    expect(d.note).toMatch(/^Not run yet/);
    expect(d.examples).toEqual([]);
    const c = AGENT_CARDS.find((k) => k.stage === 'documents')!;
    expect(d.inputs).toEqual(c.inputs.map(plainWords));
    expect(d.outputs).toEqual(c.deliverables.map(plainWords));
    // an ungated stage with nothing in it has not run either: Jira holds no links
    expect(frame('jira').note).toMatch(/^Not run yet/);
    expect(hasRun({ stage: 'jira', n: 9, label: 'Jira', state: 'ready', counts: { linked: 2 } })).toBe(true);
  });
  it('gives at most three examples, each a real item id of the project with one short line', () => {
    const g = loadGraph(seed.ctx, seed.project.id);
    let n = 0;
    for (const f of sb.frames) {
      expect(f.examples.length).toBeLessThanOrEqual(3);
      for (const e of f.examples) {
        n++;
        expect(g.get(e.id), `${f.stage}: ${e.id}`).toBeTruthy();
        expect(e.text.length).toBeLessThanOrEqual(110);
        expect(e.text).not.toMatch(/\n/);
      }
    }
    expect(n).toBeGreaterThan(8);
    expect(frame('understand').examples.map((e) => e.id)).toEqual(['REQ-001', 'REQ-002', 'REQ-004']);
    expect(frame('quality').examples[0].id).toBe('Q-01'); // open and blocking first
  });
  it('counts what came out from the project', () => {
    expect(frame('understand').outputs[0]).toBe('10 requirements');
    expect(frame('quality').outputs[0]).toBe('5 questions to 3 named roles');
    expect(frame('quality').note).toBe('3 questions still open.');
    expect(frame('plan').outputs[0]).toMatch(/^6 stories in \d+ sprints?$/);
  });
  it('takes "passed by" from the latest approval in the audit log, with the display name', () => {
    expect(frame('intake')).toMatchObject({ passedBy: 'Pat Reviewer', passedAt: '2026-11-01T09:00:00Z' });
    expect(frame('quality')).toMatchObject({ passedBy: 'Sam Lead', passedAt: '2026-11-05T09:00:00Z' });
    expect(frame('backlog').passedBy).toBe('Sam Lead');
  });
  it('shows no one as having passed a gate that was reopened and now waits for approval', () => {
    const t = frame('tests');
    expect(t.state).toBe('awaiting-approval');
    expect(t.passedBy).toBeUndefined();
    expect(t.note).toMatch(/^Waiting for approval/);
    expect(passedFor('tests', 'approved', readExtras(seed.ctx, seed.project.id).approvals)).toBeUndefined();
  });
  it('sums the project up for the title frame', () => {
    expect(sb.summary).toBe('11 stages: 5 of 7 gates passed, 1 waiting for approval, 4 not run yet; 3 questions still open for 2 roles.');
  });
  it('is pure: the same inputs give the same frames', () => {
    const g = loadGraph(seed.ctx, seed.project.id);
    expect(buildStoryboard(g, readExtras(seed.ctx, seed.project.id))).toEqual(sb);
  });
});

describe('helpers', () => {
  it('splits a card that supports two roles', () => {
    expect(cardRoles({ supportsRole: 'Product Owner and Scrum Master' })).toEqual(['Product Owner', 'Scrum Master']);
    expect(cardRoles({ supportsRole: 'Test Lead' })).toEqual(['Test Lead']);
  });
  it('keeps a line to one line and cuts it on a word', () => {
    expect(oneLine('a\nb\tc')).toBe('a b c');
    const long = oneLine('word '.repeat(60), 40);
    expect(long.length).toBeLessThanOrEqual(40);
    expect(long.endsWith('…')).toBe(true);
  });
});
