import { describe, expect, it } from 'vitest';
import { addChoice, choiceText, requirementIdsFor } from '../../web/src/lib/assumption.ts';

describe('stating what is assumed', () => {
  it('offers the requirements the question names first, then the other linked ones, once each', () => {
    const linked = [[{ id: 'S-1', kind: 'sentence' }], [{ id: 'REQ-157', kind: 'requirement' }, { id: 'REQ-106', kind: 'requirement' }, { id: 'REQ-011', kind: 'requirement' }]];
    expect(requirementIdsFor('Reject (REQ-011, REQ-105) or hold (REQ-106)?', linked)).toEqual(['REQ-011', 'REQ-105', 'REQ-106', 'REQ-157']);
    expect(requirementIdsFor('No ids here', [])).toEqual([]);
    expect(requirementIdsFor('REQ-1 REQ-2 REQ-3', [], 2)).toEqual(['REQ-1', 'REQ-2']);
  });
  it('puts a choice in the box as editable text, and only once', () => {
    const c = { id: 'REQ-106', statement: ' Hold the file for 4 hours. ' };
    expect(choiceText(c)).toBe('REQ-106 applies as written: Hold the file for 4 hours.');
    const one = addChoice('', c);
    expect(addChoice(one, c)).toBe(one);
    expect(addChoice('We hold.', c)).toBe(`We hold.\n${one}`);
  });
});
