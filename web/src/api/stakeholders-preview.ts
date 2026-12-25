// Plan > Stakeholders in the offline preview (VITE_MOCK=1): an invented register and a small stand-in for the server's
// overlay (server/src/stakeholders/overlay.ts), enough to try every control. Loaded by mock.ts only, so it never ships.
// Every name here is invented. Nothing is stored: a reload starts again.
import type { Stakeholder, StakeholderRegister, StakeholderTie } from '@shared/types.ts';
import { refuseTyped, type StakeholderChange, type StakeholderHidden } from '../../../shared/stakeholder-edit.ts';
import { keyOf } from '../screens/plan/stakeholders/logic.ts';

interface Rec { id: string; kind: 'person' | 'link' | 'asked' | 'correct' | 'hide'; at: string; role?: string; name?: string; organisation?: string; toRole?: string; documentName?: string; newRole?: string; both?: boolean }

const DOCS = [{ id: 'pv-d1', name: 'Juniper Row requirements.docx' }, { id: 'pv-d2', name: 'Kickoff notes.md' }];
const person = (name: string, role: string, organisation: string, doc: number, idx: number, ties: StakeholderTie[] = []): Stakeholder => ({
  key: '', name, nameStatus: 'named', role, roles: [role], organisation, places: 1, documents: [DOCS[doc].name], ties,
  mentions: [{
    docId: DOCS[doc].id, docName: DOCS[doc].name, version: 1, sentenceId: `${DOCS[doc].id}-s${idx}`, idx, source: doc ? 'Attendees' : 'Sign-off table',
    sentence: { id: `${DOCS[doc].id}-s${idx}`, docVersionId: DOCS[doc].id, idx, text: `${name}, ${role}, ${organisation}` } as Stakeholder['mentions'][number]['sentence'],
  }],
});
const gap = (role: string, ties: StakeholderTie[]): Stakeholder => ({ key: '', nameStatus: 'none', role, roles: [role], mentions: [], places: 0, documents: [], ties });
const tie = (kind: StakeholderTie['kind'], id: string, text: string): StakeholderTie => ({ kind, id, text });
const ROWS: Stakeholder[] = [
  person('Odalys Trent', 'Executive Sponsor', 'Juniper Row Homes', 0, 4, [{ kind: 'approval', text: 'Pending: requirements sign-off' }]),
  person('Ravi Kestrel', 'Program Director', 'Juniper Row Homes', 1, 2),
  person('Imke Dahlgren', 'Security Lead', 'Lockerline', 1, 3, [tie('action', 'A-2', 'Confirm how long a code stays valid')]),
  gap('Site Operations Lead', [tie('question', 'Q-03', 'How long may a resident keep a parcel in a locker?'), tie('question', 'Q-08', 'Which languages does the locker screen need?'), tie('risk', 'RSK-02', 'A full locker bank delays couriers')]),
  gap('Business Sponsor', [tie('question', 'Q-11', 'Who signs off the pilot?')]),
  gap('Project manager', [tie('risk', 'RSK-04', 'The courier interface arrives late'), tie('risk', 'RSK-05', 'Testers are shared with another project')]),
  gap('Privacy Officer', [tie('question', 'Q-06', 'May the hub keep a phone number after a move?')]),
  gap('Test lead', [tie('risk', 'RSK-07', 'No test lockers before sprint 3')]),
  gap('Data architect', [tie('question', 'Q-14', 'How long are parcel records kept?')]),
  { ...person('', '', '', 1, 6), name: undefined, nameStatus: 'withheld', role: undefined, roles: [], organisation: undefined },
];

let records: Rec[] = [
  { id: 'SE-00000000a1', kind: 'person', at: '2026-12-15T10:00:00.000Z', role: 'Privacy Officer', name: 'Tobiah Wrenfield', organisation: 'Juniper Row Homes' },
  { id: 'SE-00000000a2', kind: 'link', at: '2026-12-15T10:00:00.000Z', role: 'Project manager', name: 'Ravi Kestrel', toRole: 'Program Director' },
  { id: 'SE-00000000a5', kind: 'link', at: '2026-12-15T10:00:00.000Z', role: 'Data architect', name: 'Merrin Oakhollow', toRole: 'Security Lead' },
  { id: 'SE-00000000a6', kind: 'correct', at: '2026-12-13T10:00:00.000Z', documentName: 'Corvin Ashdale', newRole: 'Locker Supplier Lead' },
  { id: 'SE-00000000a3', kind: 'person', at: '2026-12-14T10:00:00.000Z', role: 'Security Lead', name: 'Solvei Marrack' },
  { id: 'SE-00000000a4', kind: 'asked', at: '2026-12-16T10:00:00.000Z', role: 'Test lead' },
];
let made = 0;
const SUGGEST: Record<string, { role: string; why: string }> = {
  'business sponsor': { role: 'Executive Sponsor', why: 'Both are sponsor roles.' }, 'project manager': { role: 'Program Director', why: 'Both lead the delivery.' },
};
const same = (a?: string, b?: string) => !!a && !!b && keyOf(a) === keyOf(b);

export function previewRegister(): StakeholderRegister {
  const hidden: StakeholderHidden[] = []; const rows: Stakeholder[] = [];
  const docs = ROWS.map((r) => structuredClone(r)).filter((r) => {
    const h = records.find((x) => x.kind === 'hide' && (r.name ? same(x.documentName, r.name) : same(x.role, r.role)));
    if (h) hidden.push({ recordId: h.id, kind: r.name ? 'person' : 'role', label: r.name ?? r.role!, at: h.at });
    return !h;
  });
  for (const x of records) if (x.documentName && !ROWS.some((r) => same(r.name, x.documentName))) hidden.push({ recordId: x.id, kind: 'unmatched', label: x.documentName, at: x.at });
  for (const r of docs) {
    const c = r.name ? records.find((x) => x.kind === 'correct' && same(x.documentName, r.name)) : undefined;
    if (!c) continue;
    r.edit = { correction: { recordId: c.id, at: c.at, ...(c.name ? { nameWas: r.name } : {}), ...(c.newRole ? { roleWas: r.role } : {}), ...(c.organisation ? { organisationWas: r.organisation } : {}) } };
    Object.assign(r, c.name && { name: c.name }, c.newRole && { role: c.newRole, roles: [c.newRole, ...r.roles!] }, c.organisation && { organisation: c.organisation });
  }
  const holder = (role?: string) => docs.find((r) => r.name && r.roles!.some((t) => same(t, role)));
  for (const r of docs) {
    if (r.name) { rows.push(r); continue; }
    const mine = records.filter((x) => same(x.role, r.role));
    for (const x of mine) {
      // a link keeps the name with it: when that person no longer holds the other role, the name stays as typed
      const held = x.kind === 'link' && [...docs, ...records.filter((y) => y.kind === 'person')].some((y) => same(y.role, x.toRole) && same(y.name, x.name));
      const state = x.kind !== 'link' ? {} : held ? { linkedToRole: x.toRole } : { linkBroken: { recordId: x.id, toRole: x.toRole!, at: x.at } };
      if (x.name) rows.push({ ...r, name: x.name, nameStatus: 'named', nameSource: held ? 'linked' : 'typed', organisation: x.organisation, edit: { recordId: x.id, setAt: x.at, ...state } });
      else if (x.kind === 'asked') r.edit = { ...r.edit, asked: { recordId: x.id, at: x.at } };
    }
    if (rows.some((x) => x.nameSource && same(x.role, r.role))) continue;
    const s = SUGGEST[keyOf(r.role ?? '')]; const who = s && holder(s.role);
    if (who) r.edit = { ...r.edit, suggestions: [{ role: s.role, name: who.name!, why: s.why }] };
    rows.push(r);
  }
  // a name typed for a role a document names somebody for
  for (const x of records.filter((y) => y.kind === 'person')) {
    const h = holder(x.role);
    if (!h) continue;
    if (same(h.name, x.name)) { h.edit = { ...h.edit, agrees: { recordId: x.id, at: x.at } }; continue; }
    rows.push({ key: '', name: x.name, nameStatus: 'named', nameSource: 'typed', role: x.role, roles: [x.role!], organisation: x.organisation, mentions: [], places: 0, documents: [], ties: [],
      edit: { recordId: x.id, setAt: x.at, ...(x.both ? { bothHold: true } : { conflict: { documentNames: [h.name!], documents: h.documents } }) } });
  }
  rows.sort((a, b) => Number(!a.name) - Number(!b.name) || (a.name ? b.places - a.places : b.ties.length - a.ties.length));
  rows.forEach((r, i) => { r.key = `SH-${i + 1}`; });
  const open = rows.filter((r) => !r.name && r.role);
  return {
    stakeholders: rows, documents: DOCS.map((d) => ({ ...d, staffNames: 'removed' as const, staffNamesReplaced: 3 })), restored: 0, readDocs: DOCS.map((d) => d.id), hidden,
    gaps: { unnamed: open.length, asked: open.filter((r) => r.edit?.asked).length, waiting: new Set(open.flatMap((r) => r.ties.map((t) => t.id ?? t.text))).size, conflicts: rows.filter((r) => r.edit?.conflict).length },
  };
}

/** All or nothing, as the server does it. `refuse` makes the error; its message never repeats a typed value. */
export function previewSave(changes: StakeholderChange[], at: string, refuse: (message: string) => Error): StakeholderRegister {
  let next = [...records];
  const add = (r: Omit<Rec, 'id' | 'at'>) => { next.push({ ...r, id: `SE-${String(++made).padStart(10, '0')}`, at }); };
  changes.forEach((c, i) => {
    for (const f of ['name', 'role', 'organisation'] as const) {
      const v = (c as Partial<Record<typeof f, string>>)[f];
      const why = v === undefined || (f !== 'name' && !v.trim()) ? undefined : refuseTyped(f, v);
      if (why) throw refuse(`Change ${i + 1}: ${why}`);
    }
    if (c.op === 'remove') next = next.filter((x) => x.id !== c.recordId);
    else if (c.op === 'both') next = next.map((x) => (x.id === c.recordId ? { ...x, both: true } : x));
    else if (c.op === 'update') next = next.map((x) => (x.id === c.recordId ? { ...x, ...(c.name && !same(c.name, x.name) ? { kind: 'person' as const, toRole: undefined } : {}), ...(c.name ? { name: c.name } : {}), ...(c.organisation !== undefined ? { organisation: c.organisation || undefined } : {}), at } : x));
    else if (c.op === 'correct') {
      next = next.filter((x) => !(x.kind === 'correct' && same(x.documentName, c.documentName)));
      const was = ROWS.find((r) => same(r.name, c.documentName));
      const diff = { name: c.name === was?.name ? undefined : c.name, newRole: c.role === was?.role ? undefined : c.role || undefined, organisation: c.organisation === was?.organisation ? undefined : c.organisation || undefined };
      if (diff.name || diff.newRole || diff.organisation) add({ kind: 'correct', documentName: c.documentName, ...diff });
    } else if (c.op === 'hide') add({ kind: 'hide', ...('role' in c ? { role: c.role } : { documentName: c.documentName }) });
    else {
      next = next.filter((x) => !(same(x.role, c.role) && x.kind === 'asked'));
      if (c.op === 'asked') add({ kind: 'asked', role: c.role });
      else if (c.op === 'link') {
        const people = [...new Set(previewRegister().stakeholders.filter((r) => r.name && r.nameSource !== 'linked' && !r.edit?.linkBroken && r.roles!.some((t) => same(t, c.toRole))).map((r) => r.name!))];
        if (people.length !== 1) throw refuse(`Change ${i + 1}: ${people.length ? 'Several people hold that role. Type the name instead.' : 'Choose a person who is named.'}`);
        add({ kind: 'link', role: c.role, name: people[0], toRole: c.toRole });
      }
      else if (c.op === 'name') add({ kind: 'person', role: c.role, name: c.name, organisation: c.organisation });
    }
  });
  records = next;
  return previewRegister();
}
