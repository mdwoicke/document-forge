// Register > Plan (design 13.2): the one read of the tab and its four writes. Settings and point ranges live in
// reqreg_setting under the names 'capacity' and 'sizing' and are stored as partial objects: a field is "saved" only when
// a person saved it, so a what-if confirmed on starting numbers writes its one field and the others stay labelled as
// starting numbers. Capability waves live in reqreg_capability_wave. A feature's own wave and day one are the columns
// reqreg_feature.wave and day_one, the same the Features tab edits, guarded by the feature's own rev in the same way.
//
// Every write is one transaction: it checks the revision on what is stored now, writes, raises the register's revision
// and leaves one audit entry with ids, counts, numbers and dates only. A read writes nothing.
import type { Ctx } from '../context.ts';
import {
  CAPACITY_FIELDS, CAPACITY_LABEL, capacityFieldProblem, capacityProblems, defaultCapacity, featureWave, mergeCapacity, mergeSizing, sizeRangeProblem,
  waveProblem, waveRows, type CapacityField, type PlanFeature, type PlanPage, type WaveRow,
} from '../../../shared/reqregister-plan.ts';
import { SIZED_SIZES, type RegisterCapacity, type RegisterSizing, type SizedSize } from '../../../shared/reqregister.ts';
import {
  bumpRev, getImport, getRev, loadCapabilities, loadCapabilityWaves, loadCapacity, loadFeatures, loadSizing, saveSetting,
} from './store.ts';
import { HOLIDAY_CALENDAR, planSprints } from './plan-calendar.ts';

export type PlanDeps = Pick<Ctx, 'db' | 'repo'>;
export interface PlanActor { userId: string; userName?: string; role: string }

export class PlanError extends Error {
  readonly code: 'invalid' | 'conflict' | 'not-found';
  constructor(code: 'invalid' | 'conflict' | 'not-found', message: string) { super(message); this.code = code; }
}

export const STALE_PLAN = 'The plan changed after you opened it (someone saved settings, sizes, waves or a feature). Nothing was changed. The page has been refreshed: look again and repeat the action.';
export const STALE_FEATURE_PLAN = 'This feature changed after you opened it (on this tab or on Features). Nothing was changed. The page has been refreshed: look again and repeat the action.';
export const AUDIT_PREFIX = 'register.plan';

const todayIso = (now = new Date()) => now.toISOString().slice(0, 10);

// ---------------------------------------------------------------------------------------------------------------------
// The read
// ---------------------------------------------------------------------------------------------------------------------

/** Everything the Plan tab shows, in one read. `today` fixes the starting dates. Writes nothing. */
export function planPage(db: Ctx['db'], projectId: string, today = todayIso()): PlanPage {
  const savedCap = loadCapacity(db, projectId);
  const savedSize = loadSizing(db, projectId);
  const cap = mergeCapacity(savedCap?.value ?? null, today);
  const size = mergeSizing(savedSize?.value ?? null);
  const caps = loadCapabilities(db, projectId);
  const waves = waveRows(caps, loadCapabilityWaves(db, projectId));
  const byNumber = new Map<string, WaveRow>(waves.map((w) => [w.number, w]));
  const titles: Record<string, string> = {};
  for (const c of caps) titles[c.number] = c.title;
  const features: PlanFeature[] = loadFeatures(db, projectId).map((f) => {
    const w = featureWave(f, byNumber);
    return {
      id: f.id, anchor: f.anchor, seq: f.seq, name: f.name, size: f.size, wave: w.wave, dayOne: f.dayOne, ownWave: f.wave,
      waveSource: w.source, waveFrom: w.from, rev: f.rev, rows: f.rowIds.length,
    };
  });
  return {
    today, rev: getRev(db, projectId),
    capacity: { value: cap.value, defaults: cap.defaults, updatedAt: savedCap?.updatedAt ?? null, updatedByRole: savedCap?.updatedByRole ?? null },
    sizing: { value: size.value, defaults: size.defaults, updatedAt: savedSize?.updatedAt ?? null, updatedByRole: savedSize?.updatedByRole ?? null },
    waves, titles, features, sprints: planSprints(cap.value), calendar: HOLIDAY_CALENDAR,
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// Writes
// ---------------------------------------------------------------------------------------------------------------------

interface Done { rev: number; changed: boolean }

/** The refusal every Plan write gives on a project with no register (the same words and code as Baseline's writes). */
export const PLAN_NO_REGISTER = 'This project has no register yet. Import the register on Register > Set up first.';
function needRegister(d: PlanDeps, projectId: string): void {
  if (!getImport(d.db, projectId, 'active')) throw new PlanError('not-found', PLAN_NO_REGISTER);
}

function guarded(d: PlanDeps, projectId: string, rev: number, fn: () => boolean): Done {
  return d.repo.transaction(() => {
    needRegister(d, projectId);
    const now = getRev(d.db, projectId);
    if (rev !== now) throw new PlanError('conflict', STALE_PLAN);
    if (!fn()) return { rev: now, changed: false };
    return { rev: bumpRev(d.db, projectId), changed: true };
  });
}

function audit(d: PlanDeps, actor: PlanActor, projectId: string, action: string, target: string, detail: string): void {
  d.repo.audit({ userId: actor.userId, userName: actor.userName, projectId, action: `${AUDIT_PREFIX}-${action}`, target, detail });
}

export type CapacityPatch = Partial<Pick<RegisterCapacity, CapacityField | 'deferNotDayOne'>>;

/**
 * Saves the capacity fields sent (only those) over what is saved; the rest stay as they were, saved or starting numbers.
 * The merged result must be valid as a whole (target after start, and so on).
 */
export function saveCapacity(d: PlanDeps, projectId: string, actor: PlanActor, patch: CapacityPatch, rev: number, today = todayIso()): Done & { fields: string[] } {
  const fields = Object.keys(patch).filter((k) => (patch as Record<string, unknown>)[k] !== undefined) as (keyof CapacityPatch)[];
  if (!fields.length) throw new PlanError('invalid', 'Send at least one setting to save.');
  for (const f of fields) {
    if (f === 'deferNotDayOne') { if (typeof patch.deferNotDayOne !== 'boolean') throw new PlanError('invalid', 'deferNotDayOne is true or false.'); continue; }
    const p = capacityFieldProblem(f, patch[f]);
    if (p) throw new PlanError('invalid', p);
  }
  let said: string[] = [];
  const done = guarded(d, projectId, rev, () => {
    const saved = (loadCapacity(d.db, projectId)?.value ?? {}) as Record<string, unknown>;
    const clean: Record<string, unknown> = {};
    for (const f of [...CAPACITY_FIELDS, 'deferNotDayOne'] as const) if (saved[f] !== undefined) clean[f] = saved[f];
    const next = { ...clean, ...patch } as CapacityPatch;
    // every field the person has saved, plus today's starting numbers where not, must make sense together
    const whole = { ...defaultCapacity(today) } as RegisterCapacity;
    for (const f of CAPACITY_FIELDS) if (next[f] !== undefined && !capacityFieldProblem(f, next[f])) (whole as unknown as Record<string, unknown>)[f] = next[f];
    const problems = capacityProblems(whole);
    if (problems.length) throw new PlanError('invalid', problems.join(' '));
    const changedFields = fields.filter((f) => clean[f] !== patch[f]);
    if (!changedFields.length) return false;
    saveSetting(d.db, projectId, 'capacity', next, actor.role);
    said = changedFields.map((f) => (f === 'deferNotDayOne' ? `defer features not needed on day one ${patch.deferNotDayOne ? 'on' : 'off'}` : `${CAPACITY_LABEL[f]} ${String(patch[f])}`));
    audit(d, actor, projectId, 'capacity', projectId, `Capacity settings saved: ${said.join(', ')}.`);
    return true;
  });
  return { ...done, fields: said };
}

/** Saves the point ranges of the sizes sent; the other sizes stay as they were. */
export function saveSizing(d: PlanDeps, projectId: string, actor: PlanActor, patch: Partial<RegisterSizing>, rev: number): Done & { sizes: SizedSize[] } {
  const sizes = SIZED_SIZES.filter((s) => patch[s] !== undefined);
  const unknown = Object.keys(patch).filter((k) => !(SIZED_SIZES as readonly string[]).includes(k));
  if (unknown.length) throw new PlanError('invalid', `The sizes are ${SIZED_SIZES.join(', ')}.`);
  if (!sizes.length) throw new PlanError('invalid', 'Send the point range of at least one size.');
  for (const s of sizes) { const p = sizeRangeProblem(s, patch[s]); if (p) throw new PlanError('invalid', p); }
  let changed: SizedSize[] = [];
  const done = guarded(d, projectId, rev, () => {
    const saved = (loadSizing(d.db, projectId)?.value ?? {}) as Partial<RegisterSizing>;
    const next: Partial<RegisterSizing> = {};
    for (const s of SIZED_SIZES) if (saved[s] && !sizeRangeProblem(s, saved[s])) next[s] = { low: saved[s]!.low, high: saved[s]!.high };
    changed = sizes.filter((s) => next[s]?.low !== patch[s]!.low || next[s]?.high !== patch[s]!.high);
    if (!changed.length) return false;
    for (const s of sizes) next[s] = { low: patch[s]!.low, high: patch[s]!.high };
    saveSetting(d.db, projectId, 'sizing', next, actor.role);
    audit(d, actor, projectId, 'sizing', projectId, `Point ranges saved: ${changed.map((s) => `${s} ${patch[s]!.low} to ${patch[s]!.high}`).join(', ')}.`);
    return true;
  });
  return { ...done, sizes: changed };
}

/** Saves waves of level 1 and level 2 capabilities in scope; a null wave removes the saved one (back to the starting wave). */
export function saveWaves(d: PlanDeps, projectId: string, actor: PlanActor, list: { number: string; wave: number | null }[], rev: number): Done & { count: number } {
  if (!list.length) throw new PlanError('invalid', 'Send at least one capability and its wave.');
  const seen = new Set<string>();
  for (const w of list) {
    if (seen.has(w.number)) throw new PlanError('invalid', `Capability ${w.number} is listed twice.`);
    seen.add(w.number);
    if (w.wave !== null) { const p = waveProblem(w.wave); if (p) throw new PlanError('invalid', `${w.number}: ${p}`); }
  }
  let count = 0;
  const done = guarded(d, projectId, rev, () => {
    const caps = new Map(loadCapabilities(d.db, projectId).map((c) => [c.number, c]));
    for (const w of list) {
      const c = caps.get(w.number);
      if (!c) throw new PlanError('not-found', `There is no capability ${w.number} on this register's capability map.`);
      if (c.level > 2) throw new PlanError('invalid', `A wave is set on level 1 and level 2 capabilities only; ${w.number} is level ${c.level} and takes the wave of the capability above it.`);
      if (c.descoped) throw new PlanError('invalid', `Capability ${w.number} is descoped, so it is not planned and takes no wave.`);
    }
    const saved = new Map(loadCapabilityWaves(d.db, projectId).map((w) => [w.number, w.wave]));
    const del = d.db.prepare('delete from reqreg_capability_wave where project_id = ? and number = ?');
    const put = d.db.prepare(`insert into reqreg_capability_wave (project_id, number, wave) values (?,?,?)
      on conflict(project_id, number) do update set wave = excluded.wave`);
    const said: string[] = [];
    for (const w of list) {
      const before = saved.get(w.number) ?? null;
      if (before === w.wave) continue;
      if (w.wave === null) del.run(projectId, w.number); else put.run(projectId, w.number, w.wave);
      said.push(`${w.number} ${w.wave === null ? 'back to the starting wave' : `wave ${w.wave}`}`);
    }
    count = said.length;
    if (!count) return false;
    audit(d, actor, projectId, 'waves', projectId, `Capability waves saved (${count}): ${said.slice(0, 40).join(', ')}${said.length > 40 ? ` and ${said.length - 40} more` : ''}.`);
    return true;
  });
  return { ...done, count };
}

/** Sets a feature's own wave and or day one. Guarded by the feature's own rev, like the Features tab. */
export function saveFeaturePlan(d: PlanDeps, projectId: string, actor: PlanActor, id: string, input: { wave?: number | null; dayOne?: boolean | null }, featureRev: number): Done & { featureRev: number } {
  if (input.wave === undefined && input.dayOne === undefined) throw new PlanError('invalid', 'Send a wave, day one, or both.');
  if (input.wave !== undefined && input.wave !== null) { const p = waveProblem(input.wave); if (p) throw new PlanError('invalid', p); }
  if (input.dayOne !== undefined && input.dayOne !== null && typeof input.dayOne !== 'boolean') throw new PlanError('invalid', 'Day one is yes (true), no (false) or not said (null).');
  return d.repo.transaction(() => {
    needRegister(d, projectId);
    const f = loadFeatures(d.db, projectId).find((x) => x.id === id);
    if (!f) throw new PlanError('not-found', `There is no feature ${id} in this register. It may have been deleted or merged.`);
    if (f.rev !== featureRev) throw new PlanError('conflict', STALE_FEATURE_PLAN);
    const sets: string[] = []; const args: (number | null | string)[] = []; const said: string[] = [];
    if (input.wave !== undefined && input.wave !== f.wave) { sets.push('wave = ?'); args.push(input.wave); said.push(`wave ${input.wave ?? 'cleared'}`); }
    if (input.dayOne !== undefined && input.dayOne !== f.dayOne) {
      sets.push('day_one = ?'); args.push(input.dayOne === null ? null : input.dayOne ? 1 : 0);
      said.push(`day one ${input.dayOne === null ? 'not said' : input.dayOne ? 'yes' : 'no'}`);
    }
    if (!sets.length) return { rev: getRev(d.db, projectId), changed: false, featureRev: f.rev };
    d.db.prepare(`update reqreg_feature set ${sets.join(', ')}, rev = rev + 1, updated_at = ? where project_id = ? and id = ?`)
      .run(...args, new Date().toISOString(), projectId, id);
    audit(d, actor, projectId, 'feature', id, `Feature ${id} changed on Plan: ${said.join(', ')}.`);
    return { rev: bumpRev(d.db, projectId), changed: true, featureRev: f.rev + 1 };
  });
}
