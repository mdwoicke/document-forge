import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { parseJUnit, parsePlaywrightJson, parseCucumberJson, detectFormat, parseReport, findTcId, ReportError } from './parsers.ts';

const fx = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const pick = <T extends { name: string }>(list: T[], part: string) => list.find((r) => r.name.includes(part))!;

describe('findTcId', () => {
  it('finds TC ids with 3 to 5 digits in title, tags, classname or file, in that order', () => {
    expect(findTcId('TC-0004 Missing last name')).toBe('TC-0004');
    expect(findTcId('no id here', ['@smoke', '@TC-123'])).toBe('TC-123');
    expect(findTcId('no id', [], 'suite.TC-55555.case')).toBe('TC-55555');
    expect(findTcId('no id', undefined, undefined, 'tests/file/TC-0011.spec.ts')).toBe('TC-0011');
    expect(findTcId('TC-0001 first', ['@TC-0002'])).toBe('TC-0001');
  });
  it('ignores ids that are too short, too long or glued to other words', () => {
    expect(findTcId('TC-12 too short')).toBeUndefined();
    expect(findTcId('TC-123456 too long')).toBeUndefined();
    expect(findTcId('XTC-0001 glued')).toBeUndefined();
    expect(findTcId(undefined, undefined)).toBeUndefined();
  });
});

describe('detectFormat', () => {
  it('detects each format from content', () => {
    expect(detectFormat(fx('junit-nested.xml'))).toBe('junit');
    expect(detectFormat(fx('playwright-mixed.json'))).toBe('playwright-json');
    expect(detectFormat(fx('cucumber-background-outline.json'))).toBe('cucumber-json');
    expect(detectFormat('﻿  <testsuite name="x"><testcase name="a"/></testsuite>')).toBe('junit');
    expect(detectFormat('[]')).toBe('cucumber-json');
    expect(detectFormat(fx('generated-junit.xml'))).toBe('junit');
    expect(detectFormat(fx('generated-playwright.json'))).toBe('playwright-json');
    expect(detectFormat(fx('generated-cucumber.json'))).toBe('cucumber-json');
  });
  it('explains what is wrong with content it cannot read', () => {
    expect(() => detectFormat('')).toThrow(/empty/);
    expect(() => detectFormat('<html><body>hi</body></html>')).toThrow(/not a JUnit report/);
    expect(() => detectFormat('{"foo": 1}')).toThrow(/not a Playwright or Cucumber report/);
    expect(() => detectFormat('[{"foo": 1}]')).toThrow(/not a Cucumber report/);
    expect(() => detectFormat('this is not a report')).toThrow(ReportError);
  });
});

describe('parseJUnit', () => {
  const r = parseJUnit(fx('junit-nested.xml'));
  it('reads every testcase including nested suites', () => {
    expect(r.format).toBe('junit');
    expect(r.results).toHaveLength(8);
    expect(r.ranAt).toBe('2026-12-01T09:15:00.000Z');
  });
  it('maps failure and error to failed, skipped to skipped, the rest to passed, with time in ms', () => {
    expect(pick(r.results, 'TC-0001')).toMatchObject({ status: 'passed', durationMs: 412, tcId: 'TC-0001' });
    const fail = pick(r.results, 'TC-0004');
    expect(fail.status).toBe('failed');
    expect(fail.message).toContain("expected [] to contain 'E-REQUIRED'");
    expect(pick(r.results, 'Effective date')).toMatchObject({ status: 'failed', durationMs: 1250, tcId: 'TC-0008' });
    expect(pick(r.results, 'Effective date').message).toContain('Timeout of 1000ms exceeded');
    expect(pick(r.results, 'TC-0014')).toMatchObject({ status: 'skipped', message: 'Needs a sample file' });
  });
  it('takes the TC id from classname or the suite file when the name has none', () => {
    expect(pick(r.results, 'Trailer count').tcId).toBe('TC-0011');
    expect(pick(r.results, 'Health check').tcId).toBeUndefined();
    expect(pick(r.results, 'TC-0015').tags).toEqual(['@smoke']);
  });
  it('reads a single testsuite root and the generated report', () => {
    const one = parseJUnit('<testsuite name="s"><testcase name="TC-0101 a" time="1.5"/></testsuite>');
    expect(one.results).toEqual([expect.objectContaining({ name: 'TC-0101 a', status: 'passed', durationMs: 1500, tcId: 'TC-0101' })]);
    const gen = parseJUnit(fx('generated-junit.xml'));
    expect(gen.results.filter((x) => x.status === 'passed')).toHaveLength(13);
    expect(gen.results.filter((x) => x.status === 'skipped')).toHaveLength(1);
    expect(gen.results.every((x) => x.tcId)).toBe(true);
  });
  it('rejects XML without suites', () => {
    expect(() => parseJUnit('<report/>')).toThrow(ReportError);
  });
});

describe('parsePlaywrightJson', () => {
  const r = parsePlaywrightJson(fx('playwright-mixed.json'));
  it('walks nested suites and names tests by their describe path', () => {
    expect(r.results).toHaveLength(6);
    expect(r.ranAt).toBe('2026-12-02T10:00:00.000Z');
    expect(r.results.map((x) => x.name)).toContain('[file] validation rules › dates › TC-0008 Effective Date in the wrong format is rejected @REQ-005');
  });
  it('marks a test with both failed and passed attempts as flaky', () => {
    const flaky = pick(r.results, 'TC-0007');
    expect(flaky).toMatchObject({ status: 'flaky', durationMs: 200, tcId: 'TC-0007' });
    expect(flaky.message).toBe('Expected: "E-DATE"\nReceived: []'); // ANSI colour codes removed
  });
  it('marks unexpected results failed with the first error and summed duration', () => {
    expect(pick(r.results, 'TC-0008')).toMatchObject({ status: 'failed', durationMs: 30050, message: 'expect(received).toContain(expected)' });
  });
  it('marks fixme, skip annotations and expectedStatus skipped as skipped', () => {
    expect(pick(r.results, 'Production extract')).toMatchObject({ status: 'skipped', tcId: 'TC-0014', message: 'Needs a sample file' });
    expect(pick(r.results, 'Acknowledgement')).toMatchObject({ status: 'skipped', tcId: 'TC-0015' });
    expect(pick(r.results, 'Health endpoint')).toMatchObject({ status: 'passed', tcId: undefined });
  });
  it('reads the report produced by the generated project', () => {
    const gen = parsePlaywrightJson(fx('generated-playwright.json'));
    expect(gen.results).toHaveLength(14);
    expect(gen.results.filter((x) => x.status === 'passed')).toHaveLength(13);
    expect(pick(gen.results, 'TC-0014')).toMatchObject({ status: 'skipped', tcId: 'TC-0014' });
    expect(gen.results.every((x) => x.tcId)).toBe(true);
  });
});

describe('parseCucumberJson', () => {
  const r = parseCucumberJson(fx('cucumber-background-outline.json'));
  it('folds background steps into the following scenario', () => {
    expect(r.results).toHaveLength(6);
    expect(pick(r.results, 'TC-0004')).toMatchObject({ status: 'passed', durationMs: 5, tcId: 'TC-0004' });
    const bgFail = pick(r.results, 'TC-0009');
    expect(bgFail.status).toBe('failed');
    expect(bgFail.message).toBe('Error: the layout file could not be read');
  });
  it('names outline examples apart and takes the TC id from tags', () => {
    const outline = r.results.filter((x) => x.name.includes('Bad dates'));
    expect(outline.map((x) => x.name)).toEqual([
      'Validate Eligibility Records › Bad dates are rejected (example 1)',
      'Validate Eligibility Records › Bad dates are rejected (example 2)',
    ]);
    expect(outline.map((x) => x.status)).toEqual(['passed', 'failed']);
    expect(outline.every((x) => x.tcId === 'TC-0007')).toBe(true);
    expect(outline[0].tags).toEqual(['@intake', '@TC-0007']);
  });
  it('treats undefined steps as skipped and failed hooks as failures', () => {
    expect(pick(r.results, 'TC-0019')).toMatchObject({ status: 'skipped', message: 'Step "Given the intake screen is open" is undefined.' });
    expect(pick(r.results, 'Unlabelled')).toMatchObject({ status: 'failed', message: 'Error: cleanup failed', tcId: undefined });
  });
  it('reads the report produced by the generated project', () => {
    const gen = parseReport(fx('generated-cucumber.json'));
    expect(gen.format).toBe('cucumber-json');
    expect(gen.results).toHaveLength(13);
    expect(gen.results.every((x) => x.status === 'passed' && x.tcId)).toBe(true);
  });
});
