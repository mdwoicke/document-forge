import { describe, it, expect } from 'vitest';
import { Scrubber, scrubSentences, detect } from './scrub.ts';
import { segment, sentenceHash } from '../intake/segment.ts';
import type { ParsedDoc } from '../intake/parse.ts';

const one = (text: string) => new Scrubber().scrubText(text, 0);
const cats = (text: string) => detect(text).map((h) => h.category);

describe('detectors', () => {
  it.each([
    ['SSN with dashes', 'The subscriber SSN is 123-45-6789 on file.', 'ssn', 'The subscriber SSN is [SSN-1] on file.'],
    ['SSN without dashes, labelled', 'SSN: 123456789', 'ssn', 'SSN: [SSN-1]'],
    ['SSN with dashes, unlabelled', 'Record 234-56-7890 failed.', 'ssn', 'Record [SSN-1] failed.'],
    ['US phone', 'Call (555) 234-5678 or 555.234.9999.', 'phone', 'Call [PHONE-1] or [PHONE-2].'],
    ['email', 'Write to jordan.pike@example.org today.', 'email', 'Write to [EMAIL-1] today.'],
    ['date of birth', 'Date of birth: 03/14/1982.', 'dob', 'Date of birth: [DOB-1].'],
    ['DOB a few words away', 'DOB for the member is 1982-03-14.', 'dob', 'DOB for the member is [DOB-1].'],
    ['born on', 'She was born on March 14, 1982 in town.', 'dob', 'She was born on [DOB-1] in town.'],
    ['member id', 'Member ID: BVH123456789 was rejected.', 'member-id', 'Member ID: [MEMBER-ID-1] was rejected.'],
    ['subscriber id', 'Subscriber ID is 987654321.', 'member-id', 'Subscriber ID is [MEMBER-ID-1].'],
    ['enrollee number', 'Enrollee # E-4455667', 'member-id', 'Enrollee # [MEMBER-ID-1]'],
    ['MRN', 'MRN: 00456789', 'mrn', 'MRN: [MRN-1]'],
    ['NPI', 'Provider NPI 1234500009 is listed.', 'npi', 'Provider NPI [NPI-1] is listed.'],
    ['street address', 'Mail to 42 Willow Creek Road, Fenmore, OR 97001 today.', 'address', 'Mail to [ADDRESS-1] today.'],
    ['patient name', 'Patient: Jordan Pike', 'name', 'Patient: [NAME-1]'],
    ['member name', 'Member: Avery Q. Lindqvist', 'name', 'Member: [NAME-1]'],
    ['labelled Name after a person word', 'Member Name: Casey Holloway', 'name', 'Member Name: [NAME-1]'],
    ['veteran', 'Veteran: Morgan Ellery', 'name', 'Veteran: [NAME-1]'],
    ['bank account', 'Bank account number: 0012345678 for refunds.', 'account', 'Bank account number: [ACCOUNT-1] for refunds.'],
    ['routing number', 'Routing number 111222334', 'account', 'Routing number [ACCOUNT-1]'],
    ['IPv4', 'The SFTP server is 10.20.30.40.', 'ip', 'The SFTP server is [IP-1].'],
  ])('%s', (_label, input, category, expected) => {
    expect(cats(input)).toContain(category);
    expect(one(input)).toBe(expected);
  });
});

describe('must not flag', () => {
  it.each([
    'Member ID: 9 characters, required',
    'Member ID: positions 10-18, alphanumeric',
    'Subscriber ID: 12 characters, left justified',
    'SSN: 9 digits, numeric, required',
    'Date of Birth: CCYYMMDD, 8 characters',
    'Date of Birth: positions 11-18',
    'The effective date is 01/01/2027 and the termination date is 2027-12-31.',
    'The file must arrive by 03/15/2027.',
    'Field Name: Member ID',
    'Field Name: Date Of Birth',
    'File Name: ELIG YYYYMMDD',
    'Account Number: 17 digits, numeric',
    'NPI: 10 digits',
    'See section 2.1.3.4 for the trailer rules.',
    'Positions 101-110 hold the plan code.',
    'Process 50,000 records in under 10 minutes.',
    'Subscriber: Primary Subscriber',
    'Member: Self',
    'The record has a 10 digit 1234567890 control number.',
    '4.2 Audit Trail',
    '3 Shared Drive',
    '2 Intake Lane',
    'Step 5 Exception Way is the escalation path.',
  ])('%s', (input) => {
    expect(one(input)).toBe(input);
  });
});

describe('reviewer sentences: names, bare phones and labelled addresses', () => {
  it.each([
    ['Patient: John Smith, MRN A12345, phone 5551234567.', 'Patient: [NAME-1], MRN [MRN-1], phone [PHONE-1].'],
    ['Member Jane Doe, ID 9981234, lives at 12 Harbor View, Springfield.', 'Member [NAME-1], ID [MEMBER-ID-1], lives at [ADDRESS-1].'],
    ['Patient: Smith, John', 'Patient: [NAME-1]'],
    ['Member Name: Holloway, Casey Q.', 'Member Name: [NAME-1]'],
    ['Subscriber Robin Ashdown called on Monday.', 'Subscriber [NAME-1] called on Monday.'],
    ['Dependent Casey Holloway is covered.', 'Dependent [NAME-1] is covered.'],
    ['Dr. Ana Ruiz and Ms Lee signed off.', 'Dr. [NAME-1] and Ms [NAME-2] signed off.'],
    ['Name: Jordan Pike', 'Name: [NAME-1]'],
    ['Mobile: 2025550143', 'Mobile: [PHONE-1]'],
    ['Home address: 7 Quarry Hill, Fenmore, OR 97001', 'Home address: [ADDRESS-1]'],
  ])('%s', (input, expected) => {
    expect(one(input)).toBe(expected);
  });
  it('an unlabelled name stays (the intake report says so); the birth date and phone are caught', () => {
    expect(one('Call Maria Gonzalez at 555 234 5678, born 03/14/1961.')).toBe('Call Maria Gonzalez at [PHONE-1], born [DOB-1].');
  });
  it.each([
    'Member Services Team will review the file.',
    'Subscriber Record Layout.',
    'Member Eligibility File, version 2.',
    'Patient Portal, Member Portal.',
    'Address: 120 characters, required',
    'The phone number field is 10 digits.',
    'Phone: 10 digits, numeric',
    'Patient: Smith, MRN pending',
  ])('not flagged: %s', (input) => {
    expect(one(input)).toBe(input);
  });
});

describe('date of birth stops at another kind of date', () => {
  it.each([
    'DOB and effective date 01/01/2027',
    'Date of Birth, Effective Date: 01/01/2027',
    'Date of birth is required; termination date 2027-12-31 is optional.',
  ])('%s', (input) => {
    expect(one(input)).toBe(input);
  });
  it('a weak street suffix still counts with a city and state', () => {
    expect(one('Send to 18 Heron Way, Fenmore, OR 97001.')).toBe('Send to [ADDRESS-1].');
  });
});

describe('placeholders', () => {
  it('stay stable across document versions through the scrub memory', () => {
    const v1 = new Scrubber();
    v1.scrubText('Patient: Jordan Pike and Patient: Casey Holloway', 0);
    const v2 = new Scrubber(v1.memory());
    // a new name inserted first does not shift the existing placeholders
    expect(v2.scrubText('Patient: Robin Ashdown, Patient: Casey Holloway, Patient: Jordan Pike', 0))
      .toBe('Patient: [NAME-3], Patient: [NAME-2], Patient: [NAME-1]');
    expect(JSON.stringify(v2.memory())).not.toMatch(/jordan|casey|robin/i);
  });

  it('the same value gets the same placeholder within a document, normalised', () => {
    const s = new Scrubber();
    expect(s.scrubText('SSN 123-45-6789', 0)).toBe('SSN [SSN-1]');
    expect(s.scrubText('SSN: 123456789', 1)).toBe('SSN: [SSN-1]');
    expect(s.scrubText('SSN: 987-65-4321', 2)).toBe('SSN: [SSN-2]');
    expect(s.scrubText('Email JORDAN.PIKE@example.org or jordan.pike@example.org', 3)).toBe('Email [EMAIL-1] or [EMAIL-1]');
    expect(s.findings).toHaveLength(5);
  });

  it('previews are masked and never contain the raw value', () => {
    const s = new Scrubber();
    s.scrubText('SSN 123-45-6789, Member ID: BVH123456789, phone 555-234-5678, Patient: Jordan Pike, jordan.pike@example.org, DOB 03/14/1982', 0);
    const previews = Object.fromEntries(s.findings.map((f) => [f.category, f.preview]));
    expect(previews.ssn).toBe('***-**-6789');
    expect(previews['member-id']).toBe('********6789');
    expect(previews.phone).toBe('(***) ***-5678');
    expect(previews.email).toBe('j***@example.org');
    expect(previews.dob).toBe('**/**/****');
    expect(previews.name).not.toContain('Jordan');
    for (const f of s.findings) expect(f.preview).not.toMatch(/123-45-6789|BVH123456789|555-234-5678|Jordan Pike|03\/14\/1982/);
  });
});

describe('scrubSentences', () => {
  it('scrubs table cells using the header as label, re-renders text, recomputes hashes and scrubs heading trails', () => {
    const parsed: ParsedDoc = {
      format: 'md', warnings: [], blocks: [
        { type: 'heading', level: 1, text: 'Sample for Patient: Jordan Pike' },
        { type: 'paragraph', text: 'Patient: Jordan Pike called from 555-234-5678.' },
        { type: 'table', headers: ['Member Name', 'SSN', 'Date of Birth', 'Effective Date'], rows: [['Casey Holloway', '123456789', '03/14/1982', '01/01/2027']] },
        { type: 'table', headers: ['Field Name', 'Start', 'End', 'Length'], rows: [['Member ID', '2', '10', '9'], ['Date of Birth', '11', '18', '8']] },
      ],
    };
    const seg = segment(parsed, { docId: 'd', docVersionId: 'd_v1' });
    const { sentences, report, outline } = scrubSentences(seg.sentences, seg.outline);
    expect(sentences[0].text).toBe('Sample for Patient: [NAME-1]');
    expect(sentences[1].text).toBe('Patient: [NAME-1] called from [PHONE-1].');
    expect(sentences[1].sectionPath).toEqual(['Sample for Patient: [NAME-1]']);
    expect(outline![0].title).toBe('Sample for Patient: [NAME-1]');
    const row = sentences[2];
    expect(row.text).toBe('Member Name: [NAME-2]; SSN: [SSN-1]; Date of Birth: [DOB-1]; Effective Date: 01/01/2027');
    expect(row.table!.cells).toEqual(['[NAME-2]', '[SSN-1]', '[DOB-1]', '01/01/2027']);
    expect(row.hash).toBe(sentenceHash(row.text));
    // layout rows are field definitions, not data
    expect(sentences[3].text).toBe('Field Name: Member ID; Start: 2; End: 10; Length: 9');
    expect(sentences[4].text).toBe('Field Name: Date of Birth; Start: 11; End: 18; Length: 8');
    expect(report.counts).toEqual({ name: 3, phone: 1, ssn: 1, dob: 1 });
    expect(report.findings.every((f) => typeof f.sentenceIdx === 'number')).toBe(true);
    expect(JSON.stringify(sentences)).not.toMatch(/Jordan|Casey|123456789|03\/14\/1982|555-234-5678/);
  });

  it('single-word names under First Name / Last Name columns are scrubbed; other columns are not', () => {
    const parsed: ParsedDoc = {
      format: 'csv', warnings: [], blocks: [
        { type: 'table', headers: ['First Name', 'Member Last Name', 'Gender', 'Name'], rows: [['Casey', 'Holloway', 'Female', 'Plan Code']] },
        { type: 'table', headers: ['Member Name', 'Gender'], rows: [['Holloway, Casey', 'Female']] },
      ],
    };
    const seg = segment(parsed, { docId: 'd', docVersionId: 'd_v1' });
    const { sentences } = scrubSentences(seg.sentences);
    expect(sentences[0].table!.cells).toEqual(['[NAME-1]', '[NAME-2]', 'Female', 'Plan Code']);
    expect(sentences[0].text).toBe('First Name: [NAME-1]; Member Last Name: [NAME-2]; Gender: Female; Name: Plan Code');
    expect(sentences[1].table!.cells).toEqual(['[NAME-3]', 'Female']); // "Last, First" in a name column
  });
});
