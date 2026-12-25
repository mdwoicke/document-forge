// The pure contract of the register lane (shared/reqregister.ts): trimming, Solution, capability numbers, descoped
// inheritance and the defaults other builders rely on.
import { describe, expect, it } from 'vitest';
import {
  canonicalSolution, capabilityChain, capabilityLevel, capabilityParent, columnLetter, compareCapability, defaultProfile,
  defaultTeamLabel, descopedBy, effectiveCapability, epicNumberOf, featureId, fieldOfHeader, inScope, leadingCapabilityNumber,
  parentEpicNumberOf, parseCapabilityNumber, solutionOf, solutionState, trimCell, trimDescription, type RegisterCapability,
} from '../../../shared/reqregister.ts';

describe('trimCell, the only change made to requirement text', () => {
  it('leaves text that needs nothing exactly as it is', () => {
    for (const s of ['Plain text.', 'Inner  spaces\tand\ttabs', 'Quotes \u201ccurly\u201d and "straight" \u2013 dashes \u2014 kept', 'Line one\nLine two', '😀 emoji', '']) {
      expect(trimCell(s)).toEqual({ text: s, trim: null });
    }
  });
  it('turns CRLF and lone CR into new lines, and counts them', () => {
    expect(trimCell('a\r\nb\rc')).toEqual({ text: 'a\nb\nc', trim: { lineEndings: 2, controlChars: 0, leading: 0, trailing: 0 } });
  });
  it('keeps the seven characters _x000D_ a person typed (the reader has already decoded real escapes)', () => {
    expect(trimCell('a_x000D_\nb')).toEqual({ text: 'a_x000D_\nb', trim: null });
    expect(trimCell('Literal _x000D_ typed').text).toBe('Literal _x000D_ typed');
  });
  it('removes characters a Word or Excel file cannot hold, and nothing else', () => {
    const r = trimCell('a\u0001b\u000bc\u001fd\te\nf\uFFFEg\uD800h');
    expect(r.text).toBe('abcd\te\nfgh');
    expect(r.trim).toEqual({ lineEndings: 0, controlChars: 5, leading: 0, trailing: 0 });
    expect(trimCell('pair 😀 kept').text).toBe('pair 😀 kept');
  });
  it('removes white space only at the start and the end of the whole cell', () => {
    expect(trimCell('  \t keep  inner \n  ')).toEqual({ text: 'keep  inner', trim: { lineEndings: 0, controlChars: 0, leading: 4, trailing: 4 } });
    expect(trimCell('\u00a0nbsp\u00a0').text).toBe('nbsp');
  });
  it('never normalises Unicode', () => {
    const decomposed = 'Cafe\u0301';
    expect(trimCell(decomposed).text).toBe(decomposed);
  });
  it('says what was trimmed in words', () => {
    expect(trimDescription(null)).toBe('Nothing was trimmed.');
    expect(trimDescription({ lineEndings: 2, controlChars: 1, leading: 1, trailing: 3 })).toBe('2 Windows line endings made a plain new line; 1 control character removed (Word and Excel cannot hold it); 1 white space character removed at the start; 3 white space characters removed at the end.');
  });
});

describe('Solution', () => {
  it('knows the three values in any case or spacing, and nothing else', () => {
    expect(['Dev', 'dev', 'DEV', ' Dev ', 'dEv'].map(solutionOf)).toEqual(['dev', 'dev', 'dev', 'dev', 'dev']);
    expect(['Config', 'config', 'CONFIG'].map(solutionOf)).toEqual(['config', 'config', 'config']);
    expect(['Business Process', 'business process', 'Business  Process', ' business\tprocess '].map(solutionOf)).toEqual(Array(4).fill('business-process'));
    for (const s of ['', '  ', 'Development', 'Configuration', 'BP', 'Dev/Config', 'TBD', 'BusinessProcess', null, undefined]) expect(solutionOf(s)).toBeUndefined();
  });
  it('tells blank, canonical, misspelled and unknown apart', () => {
    expect(['', 'Dev', 'dev', 'Business  Process', 'Development'].map(solutionState)).toEqual(['blank', 'canonical', 'spelling', 'spelling', 'unknown']);
    expect(canonicalSolution('business-process')).toBe('Business Process');
  });
});

describe('capability numbers', () => {
  it('parses numbers and the number at the start of a cell', () => {
    expect(['2', '2.1', ' 2.1.1. ', '2.1.1.1'].map(parseCapabilityNumber)).toEqual(['2', '2.1', '2.1.1', '2.1.1.1']);
    for (const s of ['', 'A.1', '2..1', '2.1a', 'Credentialing']) expect(parseCapabilityNumber(s)).toBeUndefined();
    expect(leadingCapabilityNumber('2.1.1 Credentialing')).toBe('2.1.1');
    expect(leadingCapabilityNumber('2.1.1. Credentialing')).toBe('2.1.1');
    expect(leadingCapabilityNumber('2.1.1')).toBe('2.1.1');
    expect(leadingCapabilityNumber('Credentialing 2.1')).toBeUndefined();
    expect(leadingCapabilityNumber('837D claims')).toBeUndefined();
  });
  it('gives level, parent, chain, epic and parent epic', () => {
    expect(capabilityLevel('2.1.1')).toBe(3);
    expect(capabilityParent('2.1.1')).toBe('2.1');
    expect(capabilityParent('2')).toBeUndefined();
    expect(capabilityChain('2.1.1.1')).toEqual(['2', '2.1', '2.1.1', '2.1.1.1']);
    expect(epicNumberOf('2.1.1.1')).toBe('2.1');
    expect(epicNumberOf('2.1')).toBe('2.1');
    expect(epicNumberOf('2')).toBeUndefined();
    expect(parentEpicNumberOf('2.1.1')).toBe('2');
    expect(['2.10', '2.2', '10', '2', '2.1.1'].sort(compareCapability)).toEqual(['2', '2.1.1', '2.2', '2.10', '10']);
  });
  it('inherits descoped from a struck ancestor and knows partly struck nodes stay in scope', () => {
    const c = (number: string, struck = false, partlyStruck = false): RegisterCapability => ({ number, title: number, level: capabilityLevel(number), parent: capabilityParent(number) ?? null, struck, descoped: struck, descopedWith: null, partlyStruck, sheet: 'B', rowNo: 1, ord: 1 });
    const caps = [c('1'), c('1.3', true), c('1.3.1'), c('1.3.1.1', true), c('1.2'), c('1.2.2', true), c('2'), c('2.3.2', false, true)];
    expect(descopedBy(caps, '1.3.1.1')).toBe('1.3');
    expect(descopedBy(caps, '1.3.1')).toBe('1.3');
    expect(descopedBy(caps, '1.2.2')).toBe('1.2.2');
    expect(descopedBy(caps, '1.2')).toBeUndefined();
    expect(descopedBy(caps, '1.3.9')).toBe('1.3'); // not on the map, under a struck node
    expect(inScope(caps, '1.3.9')).toBe(false);
    expect(inScope(caps, '1.2')).toBe(true);
    expect(inScope(caps, '2.3.2')).toBe(true);
    expect(inScope(caps, '9')).toBe(false);
    expect(inScope(new Map(caps.map((x) => [x.number, x])), '1.3.1')).toBe(false);
  });
  it('lets a person\'s move win over the sheet', () => {
    expect(effectiveCapability({ capabilityNo: '1.3.1', capabilityOverride: '1.1.1' })).toBe('1.1.1');
    expect(effectiveCapability({ capabilityNo: '1.3.1', capabilityOverride: null })).toBe('1.3.1');
    expect(effectiveCapability({ capabilityNo: null, capabilityOverride: null })).toBeNull();
  });
});

describe('small helpers other builders use', () => {
  it('headers, column letters, ids and defaults', () => {
    expect(fieldOfHeader(' Final Requirement ')).toBe('requirement');
    expect(fieldOfHeader('Capability-Blueprint')).toBe('blueprint');
    expect(fieldOfHeader('NEW FOR NEW SYSTEM?')).toBe('newForNew');
    expect(fieldOfHeader('Issue Key')).toBe('jiraKey');
    expect(fieldOfHeader('Owner')).toBeUndefined();
    expect([1, 26, 27, 52, 703].map(columnLetter)).toEqual(['A', 'Z', 'AA', 'AZ', 'AAA']);
    expect(featureId('2.1.1', 1)).toBe('F-2.1.1-01');
    expect(defaultTeamLabel('VCDP')).toBe('team-vcdp');
    const p = defaultProfile('VCDP', 'Dental register');
    expect(p.initiative).toEqual({ name: 'Dental register', mode: 'issue', type: 'Initiative' });
    expect(p.subtasks).toEqual({ dev: ['Development', 'QA', 'UAT'], config: ['Configuration', 'QA', 'UAT'], 'business-process': ['UAT'] });
    expect(p.solution).toEqual({ as: 'label', fieldName: 'Solution' });
    p.subtasks.dev.push('x');
    expect(defaultProfile('VCDP', 'x').subtasks.dev).toHaveLength(3); // each call is a fresh copy
  });
});
