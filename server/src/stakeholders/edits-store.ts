// What people record on Plan > Stakeholders: a name for a role, a link to another role's holder, "asked, no name yet",
// corrections and entries left out (shared/stakeholder-edit.ts). Every role, name and organisation is inside one sealed
// payload per record, with the same key and method as the names read from documents (store.ts). The plain columns hold
// an id, a kind, times and user ids. Nothing here is logged, no message repeats a value, and nothing that builds a
// model request may read it (store.test.ts checks that). Clearing a record deletes it.
import { randomBytes } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { Stakeholder, StakeholderRegister } from '../../../shared/types.ts';
import { asWritten, refuseTyped, removedFromUploads, type StakeholderChange } from '../../../shared/stakeholder-edit.ts';
import type { Ctx } from '../context.ts';
import { open, seal } from '../auth/crypto.ts';
import { applyEdits, documentRows, holds, isFromLink, isNamed, markOf, matchKey, readName, readRowOf, titlesOf, unnamedRowOf, type EditKind, type EditPayload, type EditRecord } from './overlay.ts';
import { keyFor, loadCaptured } from './store.ts';

type Db = Pick<Ctx, 'db'>;
type Sealing = Pick<Ctx, 'db' | 'dataDir'>;
const aad = (projectId: string, id: string) => `stakeholder-edit:${projectId}:${id}`;

export function ensureEditsTable(db: DatabaseSync): void {
  db.exec(`create table if not exists stakeholder_edits (
    id text primary key, project_id text not null, kind text not null,
    iv text not null, tag text not null, ct text not null,
    created_at text not null, created_by text not null, updated_at text not null, updated_by text not null
  )`);
  db.exec('create index if not exists stakeholder_edits_project on stakeholder_edits (project_id)');
}

/** Changes whenever a record does: the seal's tag is new each time one is saved, even within the same millisecond. */
export function editsStamp(db: DatabaseSync, projectId: string): string {
  ensureEditsTable(db);
  return JSON.stringify(db.prepare("select count(*) n, max(updated_at) u, coalesce(sum(rowid), 0) r, group_concat(tag, '|') t from stakeholder_edits where project_id = ?").get(projectId));
}

/** A project's records, opened, oldest first. One that does not open with this key is skipped. */
export function loadEdits(ctx: Sealing, projectId: string): EditRecord[] {
  ensureEditsTable(ctx.db);
  const rows = ctx.db.prepare('select id, kind, iv, tag, ct, created_at, updated_at from stakeholder_edits where project_id = ? order by created_at, rowid').all(projectId) as Record<string, string>[];
  if (!rows.length) return [];
  const key = keyFor(ctx.dataDir);
  const out: EditRecord[] = [];
  for (const r of rows) {
    try {
      const payload = JSON.parse(open(key, { iv: r.iv, tag: r.tag, ciphertext: r.ct }, aad(projectId, r.id))) as EditPayload;
      out.push({ ...payload, id: r.id, kind: r.kind as EditKind, createdAt: r.created_at, updatedAt: r.updated_at });
    } catch { /* unreadable with this key */ }
  }
  return out;
}

/**
 * Names for the scrubber to remove from later uploads: typed, linked and corrected names, never organisations, and only
 * what reads as a person's full name, so that "Core Systems" typed as a name never rewrites the words of a document. The
 * role becomes the placeholder in the stored text ("[Staff: Business Sponsor]"), which models are sent, so it is given
 * only when the title came from the project or its documents, not when a person typed it.
 */
export function typedStaff(ctx: Sealing, projectId: string): { name: string; role?: string }[] {
  const out: { name: string; role?: string }[] = [];
  let read: ReturnType<typeof loadCaptured> | undefined;
  const roleRead = (name: string) => (read ??= loadCaptured(ctx, projectId)).find((c) => c.role && matchKey(c.name) === matchKey(name))?.role;
  for (const e of loadEdits(ctx, projectId)) {
    if (!e.name || !removedFromUploads(e.name)) continue;
    const own = e.role && !e.roleTyped ? e.role : undefined;
    // a person the documents name keeps the role they give, also when linked or corrected here
    const role = e.kind === 'person' ? own : e.kind === 'link' ? roleRead(e.name) ?? own : roleRead(e.documentName ?? '');
    out.push({ name: asWritten(e.name), ...(role ? { role } : {}) });
  }
  return out;
}

/** Every record of one project. Deleting a project also does this by itself (db/repo.ts clears every table with a project_id). */
export function deleteProjectEdits(ctx: Db, projectId: string): void {
  ensureEditsTable(ctx.db);
  ctx.db.prepare('delete from stakeholder_edits where project_id = ?').run(projectId);
}

// ---------------------------------------------------------------- saving

export interface SavedChange { id: string; kind: EditKind; op: StakeholderChange['op'] }
export interface SavedChanges {
  saved: SavedChange[];
  /** Records a change made pointless (an asked mark of a role that now has a name) and that were deleted with it. */
  cleared: string[];
}

/** A refused change. The code is the API's, and the message names the change and the field, never a value. */
export class EditRefused extends Error {
  readonly code: 'invalid' | 'not-found';
  readonly detail: { change: number };
  constructor(code: 'invalid' | 'not-found', change: number, message: string) {
    super(`Change ${change}: ${message}`);
    this.code = code;
    this.detail = { change };
  }
}

const NOT_IN_REGISTER = 'This role is not in the register now. Load the page again.';
const tidy = (v: string) => v.normalize('NFC').replace(/\p{Cf}/gu, '').replace(/ +/g, ' ').trim();

/**
 * Save several changes, all or nothing. `register` is the register without any record applied (load.ts
 * documentRegister). Each change sees the ones before it.
 */
export function applyChanges(ctx: Sealing & Pick<Ctx, 'repo'>, projectId: string, userId: string, changes: StakeholderChange[], register: StakeholderRegister, now: string = new Date().toISOString()): SavedChanges {
  return ctx.repo.transaction(() => {
    let records = loadEdits(ctx, projectId);
    const before = new Set(records.map((r) => r.id));
    const touched = new Set<string>();
    const cleared: string[] = [];
    const saved: SavedChange[] = [];

    changes.forEach((change, i) => {
      const refuse = (message: string, code: 'invalid' | 'not-found' = 'invalid'): never => { throw new EditRefused(code, i + 1, message); };
      const value = (field: 'name' | 'role' | 'organisation', raw: string): string => {
        const v = tidy(raw);
        const why = refuseTyped(field, raw) ?? refuseTyped(field, v) ?? (/\p{L}/u.test(v) ? undefined : refuseTyped(field, ''));
        return why ? refuse(why) : v;
      };
      /** An optional field: left blank means none. */
      const optional = (field: 'role' | 'organisation', raw: string | undefined) => (raw?.trim() ? value(field, raw) : undefined);
      const done = (r: EditRecord) => { saved.push({ id: r.id, kind: r.kind, op: change.op }); };
      const put = (r: EditRecord) => { records = [...records.filter((x) => x.id !== r.id), r]; touched.add(r.id); done(r); };
      const create = (kind: EditKind, p: EditPayload) => put({ ...p, kind, id: `SE-${randomBytes(5).toString('hex')}`, createdAt: now, updatedAt: now });
      const drop = (rs: EditRecord[]) => { records = records.filter((x) => !rs.includes(x)); };
      const clear = (rs: EditRecord[]) => { drop(rs); for (const r of rs) if (before.has(r.id)) cleared.push(r.id); };

      const { rows: docs } = documentRows(register, records);
      const current = applyEdits(register, records).stakeholders;
      /** The register's own spelling of a role, or a refusal. */
      const titleOf = (raw: string): string => {
        const k = matchKey(raw);
        return docs.flatMap(titlesOf).find((t) => matchKey(t) === k) ?? records.find((r) => (r.kind === 'person' || r.kind === 'link') && r.role && matchKey(r.role) === k)?.role ?? refuse(NOT_IN_REGISTER);
      };
      /** Where a role stands: two titles on one unnamed row are one place. */
      const place = (title: string) => unnamedRowOf(docs, matchKey(title)) ?? matchKey(title);
      const at = (title: string) => { const p = place(title); return records.filter((r) => r.role && r.kind !== 'correct' && place(r.role) === p); };
      const roleTyped = (title: string) => (register.stakeholders.some((s) => holds(s, matchKey(title))) ? {} : { roleTyped: true });
      /** People who can be linked to: read from a document or typed for the role, never shown through another link. */
      const holdersOf = (title: string) => current.filter((s) => isNamed(s) && !isFromLink(s) && holds(s, matchKey(title)));
      const hasName = (r: EditRecord) => r.kind === 'person' || r.kind === 'link';
      const isFor = (name: string) => (r: EditRecord) => hasName(r) && matchKey(r.name ?? '') === matchKey(name);
      /** A name for the role makes its asked and left-out marks pointless. Names are never cleared by another change. */
      const settle = (title: string) => clear(at(title).filter((r) => r.kind === 'asked' || r.kind === 'hide'));
      const notInDocuments = (title: string, name: string) => {
        if (typeof place(title) === 'string' && docs.some((s) => isNamed(s) && holds(s, matchKey(title)) && matchKey(s.name!) === matchKey(name))) refuse('The documents already name this person for this role.');
      };
      /** The record already about a document's person: the same name first, else its short form (overlay.ts readRowOf). */
      const recordAbout = (kind: 'correct' | 'hide', row: Stakeholder) => {
        const mine = records.filter((r) => r.kind === kind && r.documentName && readRowOf(register.stakeholders, r.documentName) === row);
        return mine.find((r) => matchKey(r.documentName!) === matchKey(row.name!)) ?? mine[0];
      };
      const byId = (id: string) => records.find((r) => r.id === id) ?? refuse('This entry was changed or removed in the meantime. Load the page again.', 'not-found');

      switch (change.op) {
        case 'name': {
          const title = titleOf(change.role);
          const name = value('name', change.name); const organisation = optional('organisation', change.organisation);
          notInDocuments(title, name);
          settle(title);
          const twice = at(title).find(isFor(name));
          if (!twice) create('person', { role: title, name, ...(organisation ? { organisation } : {}), ...roleTyped(title) });
          else if (organisation && organisation !== twice.organisation) put({ ...twice, organisation, updatedAt: now });
          else done(twice);
          break;
        }
        case 'link': {
          const title = titleOf(change.role); const toRole = titleOf(change.toRole);
          if (place(toRole) === place(title)) refuse('Choose a person who holds another role.');
          const people = holdersOf(toRole);
          if (!people.length) refuse('Choose a person who is named.');
          if (new Set(people.map((s) => matchKey(s.name!))).size > 1) refuse('Several people hold that role. Type the name instead.');
          const name = people[0].name!;
          notInDocuments(title, name);
          settle(title);
          const twice = at(title).find(isFor(name));
          if (!twice) create('link', { role: title, toRole, name, ...roleTyped(title) });
          else if (twice.kind === 'link' && matchKey(twice.toRole!) === matchKey(toRole)) done(twice);
          else put({ ...twice, kind: 'link', toRole, name, updatedAt: now });
          break;
        }
        case 'asked': {
          const title = titleOf(change.role);
          const here = at(title);
          if (here.some(hasName)) refuse('This role has a name. Clear the name first.');
          if (typeof place(title) === 'string') refuse('This role already has a named person.');
          clear(here.filter((r) => r.kind === 'hide'));
          const was = here.find((r) => r.kind === 'asked');
          if (was) put({ ...was, updatedAt: now }); else create('asked', { role: title });
          break;
        }
        case 'update': {
          const r = byId(change.recordId);
          if (!hasName(r)) refuse('Only a name typed here can be changed this way.');
          if (change.name === undefined && change.organisation === undefined) refuse('Type a name.');
          const organisation = change.organisation === undefined ? r.organisation : optional('organisation', change.organisation);
          if (change.name === undefined) { put({ ...r, organisation, updatedAt: now }); break; }
          const name = value('name', change.name);
          if (at(r.role!).some((x) => x.id !== r.id && isFor(name)(x))) refuse('This person is already named for this role.');
          if (matchKey(name) === matchKey(r.name ?? '')) { put({ ...r, name, organisation, updatedAt: now }); break; }
          notInDocuments(r.role!, name);
          // another person: the link, and "both hold this role", were about the one before
          put({ id: r.id, kind: 'person', role: r.role, name, organisation, ...(r.roleTyped ? { roleTyped: true } : {}), createdAt: r.createdAt, updatedAt: now });
          break;
        }
        case 'remove': { const r = byId(change.recordId); drop([r]); done(r); break; }
        case 'both': {
          const r = byId(change.recordId);
          const names = current.filter((s) => s.edit?.recordId === r.id).flatMap((s) => s.edit?.conflict?.documentNames ?? []);
          if (!names.length) refuse('No document names a different person for this role now. Load the page again.');
          const holders = current.filter((s) => isNamed(s) && !s.nameSource && names.includes(s.name!));
          put({ ...r, both: [...new Set([...(r.both ?? []), ...holders.map((h) => markOf(r.id, readName(h)))])], updatedAt: now });
          break;
        }
        case 'correct': {
          const row = register.stakeholders.find((s) => isNamed(s) && matchKey(s.name!) === matchKey(change.documentName)) ?? refuse('This person is not read from a document now. Load the page again.');
          const was = recordAbout('correct', row);
          // a field that is not sent keeps its correction; one that is blank, or as the document reads, has none
          const keep = (sent: string | undefined, old: string | undefined, next: () => string | undefined, reads: string | undefined) => { if (sent === undefined) return old; if (sent.trim() === reads) return undefined; const v = next(); return v === reads ? undefined : v; };
          const p: EditPayload = {
            name: keep(change.name, was?.name, () => value('name', change.name!), row.name),
            newRole: keep(change.role, was?.newRole, () => optional('role', change.role), row.role),
            organisation: keep(change.organisation, was?.organisation, () => optional('organisation', change.organisation), row.organisation),
          };
          if (!p.name && !p.newRole && !p.organisation) { if (!was) refuse('Nothing was changed. Type what is right, or cancel.'); else { drop([was]); done(was); } break; }
          if (was) put({ ...p, documentName: row.name, id: was.id, kind: 'correct', createdAt: was.createdAt, updatedAt: now });
          else create('correct', { ...p, documentName: row.name });
          break;
        }
        case 'hide': {
          if ('documentName' in change) {
            const row = register.stakeholders.find((s) => isNamed(s) && matchKey(s.name!) === matchKey(change.documentName)) ?? refuse('This person is not read from a document now. Load the page again.');
            const was = recordAbout('hide', row);
            if (was) done(was); else create('hide', { documentName: row.name });
            break;
          }
          const title = titleOf(change.role);
          const here = at(title);
          if (here.some(hasName)) refuse('Clear the name or the link of this role first.');
          if (typeof place(title) === 'string') refuse('This role has a named person. Leave that person out instead.');
          const was = here.find((r) => r.kind === 'hide');
          if (was) done(was); else create('hide', { role: title });
          break;
        }
      }
    });

    ensureEditsTable(ctx.db);
    const key = keyFor(ctx.dataDir);
    const left = new Map(records.map((r) => [r.id, r]));
    for (const id of before) if (!left.has(id)) ctx.db.prepare('delete from stakeholder_edits where project_id = ? and id = ?').run(projectId, id);
    for (const id of touched) {
      const r = left.get(id);
      if (!r) continue; // made and cleared in the same call
      const { id: _id, kind, createdAt, updatedAt: _u, ...payload } = r;
      const s = seal(key, JSON.stringify(payload), aad(projectId, id));
      if (before.has(id)) ctx.db.prepare('update stakeholder_edits set kind = ?, iv = ?, tag = ?, ct = ?, updated_at = ?, updated_by = ? where project_id = ? and id = ?').run(kind, s.iv, s.tag, s.ciphertext, now, userId, projectId, id);
      else ctx.db.prepare('insert into stakeholder_edits (id, project_id, kind, iv, tag, ct, created_at, created_by, updated_at, updated_by) values (?,?,?,?,?,?,?,?,?,?)').run(id, projectId, kind, s.iv, s.tag, s.ciphertext, createdAt, userId, now, userId);
    }
    return { saved, cleared };
  });
}
