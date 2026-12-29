// Presenter mode: text sizes, what a reload keeps, whose choice a panel change is, and which words are covered.
import { describe, expect, it } from 'vitest';
import { clampStep, DEFAULT_STEP, findPrivate, isPuttingBack, privatePattern, privateWords, readOn, readStep, STEPS, writeOn, writeStep } from '../../web/src/present/steps.ts';

function memory(): Storage {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v); }, removeItem: (k: string) => { m.delete(k); } } as Storage;
}
const hits = (text: string, words: string[] = []) => findPrivate(text, privatePattern(privateWords(words))).map(([a, b]) => text.slice(a, b));

describe('what is remembered', () => {
  it('starts at the middle text size and keeps a chosen one within the three', () => {
    const s = memory();
    expect(readStep(s)).toBe(DEFAULT_STEP);
    expect(STEPS[readStep(s)]).toBe(125);
    writeStep(s, 0); expect(readStep(s)).toBe(0);
    writeStep(s, 9); expect(readStep(s)).toBe(2);
    s.setItem('forge.presentStep', 'large'); expect(readStep(s)).toBe(DEFAULT_STEP);
    expect(clampStep(-3)).toBe(0);
  });
  it('is on only after it was turned on, and copes with no storage', () => {
    const s = memory();
    expect(readOn(s)).toBe(false);
    writeOn(s, true); expect(readOn(s)).toBe(true);
    writeOn(s, false); expect(readOn(s)).toBe(false);
    expect(readOn(undefined)).toBe(false);
  });
});

describe('a panel opened while presenting', () => {
  it('belongs to the saved choice only when Automation or Change puts it back on closing', () => {
    expect(isPuttingBack(true, 'automation', '#/p/HEFI/backlog')).toBe(true);
    expect(isPuttingBack(true, 'change', '#/projects')).toBe(true);
    expect(isPuttingBack(true, 'automation', '#/p/HEFI/automation')).toBe(false);
    expect(isPuttingBack(false, 'automation', '#/p/HEFI/backlog')).toBe(false);
    expect(isPuttingBack(true, 'quality', '#/p/HEFI/backlog')).toBe(false);
    expect(isPuttingBack(true, undefined, '#/p/HEFI/backlog')).toBe(false);
  });
});

describe('words that are covered', () => {
  it('covers the person, as a whole word, and not a role name', () => {
    expect(hits('Saved by Dana Whitfield (you)', ['Dana Whitfield', 'dana'])).toEqual(['Dana Whitfield']);
    expect(hits('dana signed in; danake did not', ['dana'])).toEqual(['dana']);
    expect(hits('Only an admin can change this.', ['Admin', 'admin'])).toEqual([]);
  });
  it('covers the Jira site with or without its scheme, and the email', () => {
    const w = ['https://acme.atlassian.net/', 'dana@acme.example'];
    expect(hits('Connected to acme.atlassian.net', w)).toEqual(['acme.atlassian.net']);
    expect(hits('https://acme.atlassian.net as dana@acme.example', w)).toEqual(['https://acme.atlassian.net', 'dana@acme.example']);
  });
  it('covers private addresses, home folders and upload tokens, and leaves ordinary text alone', () => {
    expect(hits("$env:FORGE_URL = 'http://192.168.1.20:4850'")).toEqual(['http://192.168.1.20:4850']);
    expect(hits('http://172.20.0.4:4850/api')).toEqual(['http://172.20.0.4:4850']);
    expect(hits("$env:FORGE_TOKEN = 'abcDEF0123456789_-abcDEF01234567'")).toEqual(['abcDEF0123456789_-abcDEF01234567']);
    expect(hits('x-forge-token: abcDEF0123456789_-abcDEF01234567')).toEqual(['abcDEF0123456789_-abcDEF01234567']);
    expect(hits('C:\\Users\\dana\\forge\\inbox')).toEqual(['C:\\Users\\dana']);
    expect(hits('Version 10.2.1 of REQ-014, 172 tests, token: <your token>, 8.8.8.8, 10.1.2.3.4')).toEqual([]);
  });
});
