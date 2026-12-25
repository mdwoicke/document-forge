// What may be typed on the register, and which typed names are removed from later uploads. All names are invented.
import { describe, expect, it } from 'vitest';
import { asWritten, refuseTyped, removedFromUploads } from '../../../shared/stakeholder-edit.ts';
import { isPersonName } from './extract.ts';

describe('refuseTyped', () => {
  it('placeholders are not names', () => {
    for (const v of ['tbc', 'TBD', 'T.B.C.', 'To be confirmed', 'to be  decided', 'To be named', 'to be advised', 'N/A', 'n.a.', 'None', 'unknown', 'Nobody', 'VACANT', '(vacant)']) expect(refuseTyped('name', v), v).toBe('Leave the name empty, or mark the role as asked.');
    expect(refuseTyped('role', 'Vacant')).toBeUndefined();
  });
  it('addresses in any spelling, for every field', () => {
    for (const v of ['odile@fernhollow.example', 'odile\uFF20fernhollow', 'odile (at) fernhollow', 'odile at fernhollow.example', 'odile at fernhollow dot example', 'example.com', 'Odile Marsh fernhollow.example', 'fernhollow\uFF0Eexample', 'www.x.y', 'https://x'])
      for (const f of ['name', 'role', 'organisation'] as const) expect(refuseTyped(f, v), v).toMatch(/Email addresses and web addresses/);
  });
  it('digits in any width, and every kind of line break', () => {
    expect(refuseTyped('name', 'Odile \uFF15\uFF15\uFF15\uFF10\uFF11\uFF14\uFF12')).toMatch(/Phone numbers/);
    for (const c of ['\n', '\r', '\u0085', '\u2028', '\u2029']) expect(refuseTyped('name', `Odile${c}Marsh`)).toBe('The name must be on one line.');
  });
  it('says "an organisation"', () => {
    expect(refuseTyped('organisation', ' ')).toBe('Type an organisation.'); expect(refuseTyped('name', '')).toBe('Type a name.');
    expect(refuseTyped('organisation', 'a@b')).toMatch(/^Type an organisation only\./);
  });
  it('ordinary names pass', () => {
    for (const v of ['Odile Marsh', 'O. Marsh', 'J.Marsh', 'Dr. Odile Marsh', 'Dr.Marsh', 'Odile Marsh Jr.', "Siobhan O'Dell", '\u5C71\u7530 \u82B1\u5B50']) expect(refuseTyped('name', v), v).toBeUndefined();
    for (const v of ['Fernhollow Inc.', 'Quillmark Ltd. Co', 'Area 51 Group']) expect(refuseTyped('organisation', v), v).toBeUndefined();
  });
});

describe('removedFromUploads', () => {
  it('is what the reader of documents takes for a person, in the spelling documents use', () => {
    const yes = ['Odile Marsh', 'O. Marsh', 'Odile B. Marsh', 'odile marsh', 'ODILE MARSH', ' Odile Marsh '];
    // the first three of the list are people, but not in a form the reader of documents knows: the screen has to say so
    const no = ["Siobhan O'Dell", 'Odile McMarsh', 'Zo\u00EB Marsh', 'Core Systems', 'Claims File', 'core systems', 'To be confirmed', 'Odile', '\u5C71\u7530 \u82B1\u5B50', ''];
    for (const v of yes) expect(removedFromUploads(v), v).toBe(true);
    for (const v of no) expect(removedFromUploads(v), v).toBe(false);
    for (const v of [...yes, ...no]) expect(removedFromUploads(v)).toBe(isPersonName(asWritten(v.trim())));
  });
});
