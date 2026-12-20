// Review gates: which words raise a flag, what is quoted, and the hash that ties a decision to the words it was made on.
import { describe, expect, it } from 'vitest';
import { detect, findPhrases, MAX_QUOTE, sentences, textHash, type Piece } from './detect.ts';
import { GATE_RULES } from './rules.ts';
import { GATE_TYPE_IDS, type GateTypeId } from '../../../shared/gates.ts';
import { sourceTexts } from './report.ts';

const words = (t: GateTypeId, text: string) => findPhrases(text, GATE_RULES[t]).map((f) => text.slice(f.at, f.at + f.length));
const piece = (text: string, itemId = 'STO-1'): Piece => ({ itemId, field: 'description', text });

describe('phrases', () => {
  it('matches the start of a word for a stem, and whole words otherwise', () => {
    expect(words('security', 'Files are Encrypted; encryption keys rotate.')).toEqual(['Encrypted', 'encryption']);
    expect(words('database', 'Add an index, two indexes and the indices.')).toEqual(['index', 'indexes', 'indices']);
    expect(words('database', 'Reindexing and indexing run at night. A reindex too.')).toEqual([]);
    expect(words('security', 'The unencrypted copy is removed.')).toEqual([]);
    expect(words('legal', 'The contractor contracts the muscle.')).toEqual(['contracts']);
    expect(words('legal', 'Disagreement is fine.')).toEqual([]);
  });
  it('matches short acronyms as whole words in capitals only', () => {
    expect(words('privacy', 'PHI and PII are masked; phi is a letter; PHILADELPHIA is a city.')).toEqual(['PHI', 'PII']);
    expect(words('compliance', 'SOX and CMS apply, but cms and socks do not.')).toEqual(['SOX', 'CMS']);
    expect(words('legal', 'An SLA of one day. A sla. SLAB.')).toEqual(['SLA']);
    expect(words('security', 'TLS, PGP, tls, pgp')).toEqual(['TLS', 'PGP']);
  });
  it('takes a space, a hyphen or an underscore in a phrase, and the longer of two overlapping phrases', () => {
    expect(words('vendor', 'A third-party tool from a third party.')).toEqual(['third-party', 'third party']);
    expect(words('privacy', 'The member_id and the member ID')).toEqual(['member_id', 'member ID']);
    expect(words('privacy', 'De-identified data')).toEqual(['De-identified']);
    expect(findPhrases('audit log', [{ text: 'audit', how: 'word' }, { text: 'audit log', how: 'word' }]).map((f) => f.phrase)).toEqual(['audit log']);
  });
  it('skips a job title and a word that is too common on its own', () => {
    expect(words('compliance', 'As a Compliance Officer, I want a report.')).toEqual([]);
    expect(words('compliance', 'Compliance and the owner approve it.')).toEqual(['Compliance']);
    expect(words('database', 'The database administrators decide.')).toEqual([]);
    expect(words('vendor', 'Translate the clearinghouse code.')).toEqual([]);
    expect(words('vendor', 'Agree the folder with the clearinghouse.')).toEqual(['clearinghouse']);
  });
  it('skips the name of a team or a role, also for the start of a word', () => {
    for (const x of ['The Regulatory Affairs Manager signs.', 'Ask the Compliance team.', 'The Head of Compliance decides.', 'The HIPAA Officer reads it.',
      'Compliance is alerted.', 'Compliance and the data steward are notified.', 'The steward and Compliance will be promptly informed.', 'Compliance receives the list.',
      'The hub notifies Compliance when a file is late.', 'An alert is sent to Compliance.']) expect(words('compliance', x), x).toEqual([]);
  });
  it('still reads what a team has to judge, and people described by their access', () => {
    expect(words('compliance', 'Regulatory reporting is due.')).toEqual(['Regulatory']);
    expect(words('compliance', 'Regulators are notified within a day.')).toEqual(['Regulators']);
    expect(words('compliance', 'Compliance reviews are needed.')).toEqual(['Compliance']);
    expect(words('compliance', 'Compliance is proven each year.')).toEqual(['Compliance']);
    expect(words('compliance', 'This informs compliance reporting.')).toEqual(['compliance']);
    expect(words('security', 'Only authorized staff open the hub.')).toEqual(['authorized']);
    expect(words('vendor', 'The vendor lead time is long. The vendor is notified.')).toEqual(['vendor', 'vendor']);
  });
  it('has no hit in plain text, for any type', () => {
    for (const t of GATE_TYPE_IDS) expect(detect([piece('The screen shows the opening hours.'), piece('')], GATE_RULES[t])).toEqual([]);
  });
});

describe('quotes', () => {
  it('quotes the sentence, with every phrase marked where it is', () => {
    const [h, ...rest] = detect([piece('Open the door. Resident data is encrypted in transit and at rest. Close it.')], GATE_RULES.security);
    expect(rest).toEqual([]);
    expect(h.quote).toBe('Resident data is encrypted in transit and at rest.');
    expect(h.marks.map((m) => h.quote.slice(m.at, m.at + m.length))).toEqual(['encrypted', 'in transit', 'at rest']);
  });
  it('never quotes more than 200 characters, says where it cut, and misses no phrase in a long sentence', () => {
    const filler = 'the parcel waits in the locker while the courier drives to the next site and back again, ';
    const text = `First ${filler.repeat(4)}the password is checked, then ${filler.repeat(4)}a certificate is issued.`;
    const hits = detect([piece(text)], GATE_RULES.security);
    expect(hits.flatMap((h) => h.marks.map((m) => h.quote.slice(m.at, m.at + m.length)))).toEqual(['password', 'certificate']);
    for (const h of hits) {
      expect(h.quote.length).toBeLessThanOrEqual(MAX_QUOTE);
      expect(text).toContain(h.quote.replace(/^…|…$/g, ''));
    }
    expect(hits[0].quote.startsWith('…')).toBe(true);
    expect(hits[0].quote.endsWith('…')).toBe(true);
    const solid = detect([piece(`${'x'.repeat(300)} password ${'y'.repeat(300)}`)], GATE_RULES.security);
    expect(solid[0].quote.length).toBeLessThanOrEqual(MAX_QUOTE);
    expect(solid[0].quote).toContain('password');
  });
  it('keeps the same words once, under the first place they were found', () => {
    const hits = detect([piece('Data is encrypted.', 'REQ-1'), piece('Data is  encrypted.', 'REQ-2')], GATE_RULES.security);
    expect(hits.map((h) => h.itemId)).toEqual(['REQ-1']);
  });
  it('splits sentences, lines and table cells, and reads only the text cells of a table row', () => {
    expect(sentences('One. Two!\nthree | Four')).toEqual(['One.', 'Two!', 'three', 'Four']);
    const row = { text: 'joined', table: { cells: ['NFR-1', 'Retention', 'Files shall be kept for ten years.', 'Compliance Officer'] } };
    expect(sourceTexts(row, 'joined')).toEqual(['Files shall be kept for ten years.']);
    expect(sourceTexts({ text: 'x', table: { cells: ['A', 'Short one'] } }, 'x')).toEqual(['Short one']);
    expect(sourceTexts({ text: 'prose' }, 'prose')).toEqual(['prose']);
  });
});

it('the hash follows the words, not the spacing and not the ids', () => {
  const a = textHash([piece('Data is encrypted.')]);
  expect(textHash([piece('  Data is\n encrypted. ', 'STO-9')])).toBe(a);
  expect(textHash([piece('Data is not encrypted.')])).not.toBe(a);
});
