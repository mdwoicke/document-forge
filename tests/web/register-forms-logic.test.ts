// Pure helpers behind Register > Feature forms: the outline's source and what each heading gets, pages, the sign-off
// state in words, who may do what, the template file check and the zip line. Also that the screen's words for the
// blocks are the server's.
import { describe, expect, it } from 'vitest';
import { DEFAULT_OUTLINE, OUTLINE_ASSUMED_NOTE } from '../../shared/reqregister.ts';
import { BLOCK_LABEL, fillOutline } from '../../server/src/reqregister/form-outline.ts';
import {
  BLOCK_WORDS, aRole, canSetSignoff, canWriteTemplate, dayText, openItemsText, outlineSourceText, pageOf, signoffText, signoffWhyNot,
  sizeText, slotCounts, slotText, templateFileProblem, templateWhyNot, zipText,
} from '../../web/src/screens/register/forms-logic.ts';

const DEFAULT_SRC = { source: 'default' as const, fileName: null, headings: DEFAULT_OUTLINE, assumed: true, uploadedAt: null, uploadedByRole: null };

describe('the outline in words', () => {
  it('says the outline is assumed until a template arrives', () => {
    expect(outlineSourceText(DEFAULT_SRC)).toContain(OUTLINE_ASSUMED_NOTE);
  });
  it("names the team's template, who uploaded it (a role) and when", () => {
    expect(outlineSourceText({ source: 'template', fileName: 'form.docx', headings: [], assumed: false, uploadedAt: '2026-12-20T23:30:00Z', uploadedByRole: 'author' }))
      .toBe("The outline comes from the team's template form.docx, uploaded by an author on 20 December 2026. Its headings are used in its order and wording.");
  });
  it('says what each heading gets', () => {
    const slots = fillOutline([{ level: 1, text: 'Requirements' }, { level: 1, text: 'Vendor notes' }]);
    expect(slotText(slots[0])).toBe('Filled by Document Forge: Requirements, word for word.');
    expect(slotText(slots[1])).toMatch(/^To be completed by the team/);
    expect(slotText(slots[2])).toMatch(/Document Forge adds the parts below/);
    expect(slotCounts(slots)).toEqual({ filled: 1, team: 1, added: 7 });
    expect(slotCounts(fillOutline(DEFAULT_OUTLINE))).toEqual({ filled: 8, team: 0, added: 0 });
  });
  it("uses the server's words for every block", () => {
    expect(BLOCK_WORDS).toEqual(BLOCK_LABEL);
  });
});

describe('features in words', () => {
  it('size and sign-off', () => {
    expect(sizeText('')).toBe('Not sized yet');
    expect(sizeText('L')).toBe('L');
    expect(signoffText({ signoff: 'not-sent', signoffSetByRole: null, signoffSetAt: null })).toEqual({ word: 'Not sent', by: 'No one has set a state yet' });
    expect(signoffText({ signoff: 'signed-off', signoffSetByRole: 'reviewer', signoffSetAt: '2026-12-18T10:00:00Z' })).toEqual({ word: 'Signed off', by: 'Set by a reviewer on 18 December 2026' });
    expect(aRole('admin')).toBe('an admin');
    expect(dayText('not a date')).toBe('not a date');
  });
  it('open items, honest when the check could not be read', () => {
    expect(openItemsText(null)).toMatch(/Not known/);
    expect(openItemsText(0)).toBe('None found');
    expect(openItemsText(3)).toBe('3 highlighted');
  });
});

describe('pages', () => {
  const items = Array.from({ length: 60 }, (_, i) => i);
  it('cuts a list into pages and keeps the page in range', () => {
    expect(pageOf(items, 0, 25)).toMatchObject({ page: 0, pages: 3, from: 1, to: 25 });
    expect(pageOf(items, 2, 25)).toMatchObject({ page: 2, from: 51, to: 60 });
    expect(pageOf(items, 9, 25).page).toBe(2);
    expect(pageOf([], 0, 25)).toMatchObject({ items: [], pages: 1, from: 0, to: 0 });
  });
});

describe('who may do what', () => {
  it('template: author and admin; sign-off: reviewer, author and admin', () => {
    expect(['admin', 'author', 'reviewer', 'viewer'].map(canWriteTemplate)).toEqual([true, true, false, false]);
    expect(['admin', 'author', 'reviewer', 'viewer'].map(canSetSignoff)).toEqual([true, true, true, false]);
    expect(templateWhyNot('reviewer')).toBe('Your role is reviewer. Only an author or an admin can upload or remove the feature form template.');
    expect(signoffWhyNot('viewer')).toBe('Your role is viewer. Only a reviewer, author or admin can record a sign-off state.');
  });
});

describe('the template file and the zip', () => {
  it('only a .docx of at most 20 MB is sent', () => {
    expect(templateFileProblem('form.docx', 1000)).toBeUndefined();
    expect(templateFileProblem('form.DOCX ', 1000)).toBeUndefined();
    expect(templateFileProblem('form.doc', 1000)).toMatch(/\.docx/);
    expect(templateFileProblem('form.docx', 20 * 1024 * 1024 + 1)).toMatch(/20 MB/);
  });
  it('says the zip limit and what happens above it', () => {
    const f = (n: number) => ({ features: Array.from({ length: n }) as never[], zipLimit: 200 });
    expect(zipText(f(0)).ok).toBe(false);
    expect(zipText(f(3))).toEqual({ ok: true, text: 'One zip with all 3 forms (at most 200 per zip).' });
    expect(zipText(f(201))).toEqual({ ok: false, text: 'This register has 201 features and one zip holds at most 200 forms. Download the forms one by one.' });
  });
});
