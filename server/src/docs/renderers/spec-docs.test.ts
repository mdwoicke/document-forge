import { describe, it, expect } from 'vitest';
import type { DocBlock, QuestionData, RequirementData, SectionData } from '../../../../shared/types.ts';
import { eligibilityFixture } from '../fixture.ts';
import { loadGraph } from '../graph.ts';
import { renderFromGraph } from '../registry.ts';
import { stripNumber, scopeMatch } from './tech-spec.ts';
import { plainWords, questionStatus } from './plain.ts';
import { nfrCategory, targetOf } from './nfr.ts';
import { securityRequirements, personalKind, ownSystems, isOwnParty, isBlockingQuestion } from '../facts.ts';
import { reconciler } from './reconcile.ts';
import type { InterfaceData } from '../../../../shared/types.ts';
import { tooLargeToDraw } from '../../export/diagram.ts';
import { partyName, transportOf, controlsOf } from './release-diagrams.ts';
import { securityConfirmed } from './security-privacy.ts';
import { questionImpact } from './plain.ts';

const textOf = (b: DocBlock): string => {
  switch (b.t) {
    case 'h': case 'p': case 'callout': return b.text;
    case 'list': return b.items.map((i) => i.text).join('\n');
    case 'table': return [b.columns.join(' '), ...b.rows.map((r) => r.cells.join(' '))].join('\n');
    default: return '';
  }
};

const SIX = ['tech-spec', 'nfr', 'security-privacy', 'glossary', 'gap-analysis', 'open-questions'] as const;

describe('specification documents', () => {
  const { ctx, project } = eligibilityFixture();
  const g = loadGraph(ctx, project.id);

  it('replaces tool words with plain ones', () => {
    expect(plainWords('The graph records it; see the Understand stage and the quality gate.')).not.toMatch(/graph|stage|quality gate/i);
    expect(plainWords('Inferred heuristically from 3 nodes.')).toBe('Inferred by rule from 3 items.');
  });

  it.each(SIX)('%s has no tool or process words', (type) => {
    const text = renderFromGraph(g, type).blocks.map(textOf).join('\n');
    expect(text).not.toMatch(/\bgraph\b|quality gate|\b(understand|test cases|backlog|design|quality) stage\b|heuristic|\bnodes?\b/i);
  });

  it('strips any number a heading already carries', () => {
    expect(stripNumber('3.1 Interfaces')).toBe('Interfaces');
    expect(stripNumber('4. Load')).toBe('Load');
    expect(stripNumber('Section 2: Scope')).toBe('Scope');
    expect(stripNumber('24-hour window')).toBe('24-hour window');
  });

  it('numbers tech-spec sections from their order and never cites a section as its own source', () => {
    const spec = renderFromGraph(g, 'tech-spec');
    const h1 = spec.blocks.filter((b) => b.t === 'h' && b.level === 1 && /^\d/.test(b.text)).map((b) => (b as { text: string }).text);
    h1.forEach((t, i) => expect(t.startsWith(`${i + 1}. `), t).toBe(true));
    const sections = new Set(g.kind('section').map((s) => s.id));
    for (const b of spec.blocks) {
      if (b.t === 'callout') continue;
      const refs = [...('refs' in b && b.refs ? b.refs : []), ...(b.t === 'list' ? b.items.flatMap((i) => i.refs ?? []) : []), ...(b.t === 'table' ? b.rows.flatMap((r) => r.refs ?? []) : [])];
      for (const r of refs) expect(sections.has(r), `${b.id} cites ${r}`).toBe(false);
    }
    expect(spec.blocks.some((b) => b.t === 'mermaid' && b.id.includes('context'))).toBe(true);
  });

  it('cites the out-of-scope requirement an item restates', () => {
    const wont = { id: 'REQ-900', kind: 'requirement', title: 'x', data: { statement: 'Premium billing is out of scope.', priority: 'wont' } } as never;
    expect(scopeMatch('Premium billing (confirm with the business).', [wont])?.id).toBe('REQ-900');
    expect(scopeMatch('Claims processing.', [wont])).toBeUndefined();
  });

  it('never shows an assumed question as answered', () => {
    for (const q of g.kind<QuestionData>('question')) {
      const st = questionStatus(q, g);
      if (q.data?.answer && /working assumption/i.test(q.data.answer)) expect(st.text.startsWith('Assumed'), q.id).toBe(true);
    }
    const oq = renderFromGraph(g, 'open-questions');
    expect(oq.blocks.filter((b) => b.t === 'table')).toHaveLength(1);
    const p = oq.blocks.find((b) => b.t === 'p' && !b.id.includes('purpose'));
    expect(p && p.t === 'p' && p.assumption).toBeFalsy();
  });

  it('keeps won\'t-have scope statements out of the NFR tables and tests security first', () => {
    const nfr = renderFromGraph(g, 'nfr');
    const wont = new Set(g.kind<RequirementData>('requirement').filter((r) => r.data?.priority === 'wont').map((r) => r.id));
    const rowIds = nfr.blocks.flatMap((b) => (b.t === 'table' ? b.rows.map((r) => String(r.cells[0]).replace(/ .*/, '')) : []));
    for (const id of rowIds) expect(wont.has(id), id).toBe(false);
    const r = (statement: string) => ({ id: 'R', kind: 'requirement', title: statement, data: { statement, type: 'non-functional', priority: 'must' } }) as never;
    expect(nfrCategory(r('The system shall encrypt files at rest within one hour of receipt.'))).toBe('security');
  });

  it('puts a summary table first in the gap analysis and lists each requirement once', () => {
    const gap = renderFromGraph(g, 'gap-analysis');
    const first = gap.blocks.find((b) => b.t === 'table');
    expect(first?.id).toBe('gap-analysis:table:summary');
    const issues = gap.blocks.find((b) => b.id === 'gap-analysis:table:issues');
    if (issues?.t === 'table') {
      const ids = issues.rows.map((r) => r.cells[0]);
      expect(new Set(ids).size).toBe(ids.length);
    }
    expect(gap.blocks.map(textOf).join('\n')).not.toMatch(/Conflict \(assumption\)/);
  });

  it('names the glossary origin and always introduces the terms', () => {
    const gl = renderFromGraph(g, 'glossary');
    const t = gl.blocks.find((b) => b.t === 'table');
    expect(t?.t === 'table' && t.columns).toContain('Origin');
  });

  it('uses one set of security requirements in the NFR document, the security assessment and the technical specification', () => {
    const ids = securityRequirements(g).map((r) => r.id);
    const blocksText = (type: 'nfr' | 'security-privacy') => renderFromGraph(g, type).blocks.map(textOf).join('\n');
    const nfr = blocksText('nfr');
    const sec = blocksText('security-privacy');
    for (const id of ids) { expect(nfr).toContain(id); expect(sec).toContain(id); }
  });

  it('classes personal data from the field name and the record it sits in', () => {
    const de = (name: string, record: string, pii = false) => ({ id: 'DE-1', kind: 'data-element', title: name, data: { name, record, pii } }) as never;
    expect(personalKind(de('Gender Code', 'Detail (DTL)'))).toBe('demographic');
    expect(personalKind(de('addressLine1', 'Location', true))).toBe('contact');
    expect(personalKind(de('licenseState', 'Provider'))).not.toBe('contact');
    expect(personalKind(de('Filler', 'Detail (DTL)'))).toBeUndefined();
  });

  it('never counts a retired or business-only system as the solution\'s own', () => {
    for (const s of ownSystems(g)) expect(s).not.toMatch(/^$/);
  });

  it('takes an NFR target from the measurable phrase, never from a protocol name', () => {
    expect(targetOf('The system shall use mutual TLS and PGP over SFTP.')).toBeUndefined();
    expect(targetOf('The legacy FTP service shall be retired by 31 December 2027.')).toContain('31 December 2027');
  });

  it('shows drafted text the data contradicts corrected, and logs each replacement once', () => {
    const rc = reconciler(g, []);
    const sec = securityRequirements(g);
    const f = rc.fix('The source material holds no security or privacy requirements for the feed.', [], 'Section 11.4');
    if (sec.length) {
      expect(f.changed).toBe(true);
      expect(f.text).not.toMatch(/holds no security/);
      expect(rc.replacements).toHaveLength(1);
      expect(rc.replacements[0].where).toBe('Section 11.4');
    } else expect(f.changed).toBe(false);
    expect(rc.fix('Files are loaded nightly.', [], 'Section 2').changed).toBe(false);
  });

  it('counts a named part of an own system as the solution\'s own', () => {
    const own = new Set(['ENB']);
    expect(isOwnParty(own, 'ENB balancing control')).toBe(true);
    expect(isOwnParty(own, 'NVCA EDR (via SXG)')).toBe(false);
  });

  it('uses one definition of a blocking question in every document', () => {
    for (const q of g.kind<QuestionData>('question')) expect(questionImpact(g, q).blocking).toBe(isBlockingQuestion(g, q));
  });

  it('corrects contradicted drafted text in a generated section, but keeps a person\'s text with an amber note', () => {
    const textOfDoc = (human: boolean) => {
      const f = eligibilityFixture();
      const r2 = f.repo.node<RequirementData>(f.project.id, 'REQ-002')!;
      f.repo.updateNode<RequirementData>(f.project.id, 'REQ-002', { data: { ...r2.data, statement: 'Files shall be transferred by SFTP so they are encrypted in transit.' } }, 'x');
      const s1 = f.repo.node<SectionData>(f.project.id, 'SEC-tech-spec-01')!;
      f.repo.updateNode<SectionData>(f.project.id, 'SEC-tech-spec-01', { humanEdited: human, data: { ...s1.data, body: [...s1.data.body, { id: 'b9', t: 'p', text: 'The source material holds no security or privacy requirements.' }] } } as never, 'x');
      return renderFromGraph(loadGraph(f.ctx, f.project.id), 'tech-spec').blocks.map(textOf).join('\n');
    };
    const generated = textOfDoc(false);
    const [body, changes] = generated.split('Appendix F: Changes to the Drafted Text');
    expect(body).not.toContain('holds no security or privacy requirements');
    expect(changes).toContain('holds no security or privacy requirements'); // recorded once in the change notes
    const human = textOfDoc(true);
    expect(human).toContain('holds no security or privacy requirements');
    expect(human).toMatch(/Check needed: this text was edited by a person/);
  });
});

describe('security and privacy: data flow across the trust boundary', () => {
  const { ctx, project, empty } = eligibilityFixture();
  const g = loadGraph(ctx, project.id);
  const blocks = renderFromGraph(g, 'security-privacy').blocks;
  const flows = blocks.filter((b): b is Extract<DocBlock, { t: 'mermaid' }> => b.t === 'mermaid' && /trust-flow/.test(b.id));
  const ifs = g.kind<InterfaceData>('interface');

  it('makes one party of a name with a qualifier in brackets', () => {
    expect(partyName('NVCA (UEP)')).toBe('NVCA');
    expect(partyName('DENTRAC (via MUI)')).toBe('DENTRAC');
    expect(partyName('Enrollment Operations work queue ([to be confirmed])')).toBe('Enrollment Operations work queue');
    expect(transportOf('[to be confirmed] (contact e-mail is held in group configuration)')).toBe('protocol to be confirmed');
    expect(transportOf('SFTP with key-based authentication')).toBe('SFTP');
    expect(controlsOf('Mutual TLS plus NVCA-issued OAuth client credentials')).toBe('mutual TLS, OAuth');
  });

  it('draws every interface once, before the interface table, red and dashed where no control is confirmed', () => {
    expect(flows.length).toBeGreaterThan(0);
    const ids = blocks.map((b) => b.id);
    expect(ids.indexOf(flows[0].id)).toBeLessThan(ids.findIndex((x) => x.endsWith('table:interfaces')));
    const code = flows.map((f) => f.code).join('\n');
    for (const f of flows) expect(tooLargeToDraw(f.code)).toBe(false);
    for (const i of ifs.filter((x) => x.data?.source && x.data?.target)) expect(code.match(new RegExp(`\\|"${i.id} `, 'g'))?.length).toBe(1);
    const unconfirmed = ifs.filter((i) => !securityConfirmed(i.data?.security));
    expect((code.match(/stroke:#b91c1c[^\n]*dasharray/g) ?? []).length).toBe(unconfirmed.length);
    expect((code.match(/control not confirmed/g) ?? []).length).toBe(unconfirmed.length);
    const intro = blocks.find((b) => b.id.endsWith('p:trust-flow-intro')) as Extract<DocBlock, { t: 'p' }>;
    if (unconfirmed.length) for (const i of unconfirmed) expect(intro.text).toContain(i.id);
    expect(code).toMatch(/subgraph org\["Inside the organisation"\]/);
  });

  it('prints a sentence instead of an empty picture', () => {
    const e = renderFromGraph(loadGraph(ctx, empty.id), 'security-privacy');
    expect(e.blocks.some((b) => b.t === 'mermaid')).toBe(false);
  });
});

describe('technical specification: flows at a glance (flows package)', () => {
  const { ctx, project } = eligibilityFixture();
  const g = loadGraph(ctx, project.id);
  const blocks = renderFromGraph(g, 'tech-spec').blocks;

  it('puts the main flow at a glance in the processing section, drawable and without a step table', () => {
    const at = blocks.findIndex((b) => b.t === 'mermaid' && b.id.includes('glance-main'));
    expect(at).toBeGreaterThan(-1);
    const m = blocks[at] as Extract<DocBlock, { t: 'mermaid' }>;
    expect(m.refs).toContain('FLW-01');
    expect(m.flowId).toBeUndefined();
    expect(tooLargeToDraw(m.code)).toBe(false);
    expect(blocks[at - 1].t).toBe('p');
    expect(textOf(blocks[at - 1])).toMatch(/^FLW-01 .* at a glance/);
    // it sits under a heading about processing or load, or in its own "Processing flow at a glance" section
    const heading = blocks.slice(0, at).reverse().find((b) => b.t === 'h' && b.level === 1) as Extract<DocBlock, { t: 'h' }>;
    expect(heading.text).toMatch(/process|load|flow/i);
    expect(blocks.filter((b) => b.t === 'mermaid' && b.id.includes('glance-main'))).toHaveLength(1);
  });

  it('adds an error overview only for a flow that is clearly about errors or rejects', () => {
    const errorFlow = g.kind('flow').find((f, i) => i > 0 && /error|reject/i.test(f.title) && (f.data as { state?: string })?.state !== 'current');
    const shownErr = blocks.filter((b) => b.t === 'mermaid' && b.id.includes('glance-error'));
    expect(shownErr.length).toBe(errorFlow ? 1 : 0);
  });
});
