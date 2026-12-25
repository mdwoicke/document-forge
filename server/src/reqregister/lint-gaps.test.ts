// Property test for finding 4 of the review: no live row that is not left out may slip out of the Jira file while the
// gate passes. For the synthetic register, the hostile one and a register with gaps in its capability map, every live,
// not excluded row either has an open error (errors cannot be dismissed) or has an in-scope epic with its level 1
// capability on the map, and the Jira file plan places it.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { capabilityByNumber, defaultProfile, effectiveCapability, epicNumberOf, inScope, parentEpicNumberOf } from '../../../shared/reqregister.ts';
import { lint } from '../../../shared/reqregister-lint.ts';
import { registerFixture, rid, seedRegister, type RegisterFixture } from './fixture.ts';
import { loadRegister, type LoadedRegister } from './store.ts';
import { planJiraFile } from './jira-file.ts';

let fx: RegisterFixture;
beforeEach(() => { fx = registerFixture(); });
afterEach(() => { fx.close(); });

/** Rows that neither carry an error nor would sit under an in-scope epic: must be none. */
function slipping(reg: LoadedRegister): { noErrorNoEpic: string[]; leftOutWithoutError: string[] } {
  const findings = lint({ rows: reg.rows, capabilities: reg.capabilities, flows: reg.flows, featureByRow: reg.featureByRow, features: reg.features });
  const withError = new Set(findings.filter((f) => f.severity === 'error').flatMap((f) => f.rowIds));
  const live = reg.rows.filter((r) => !r.excluded);
  const noErrorNoEpic = live.filter((r) => {
    if (withError.has(r.id)) return false;
    const n = effectiveCapability(r);
    const epic = n ? epicNumberOf(n) : undefined;
    const top = n ? parentEpicNumberOf(n) : undefined;
    return !(epic && inScope(reg.capabilities, epic) && top && capabilityByNumber(reg.capabilities, top) && inScope(reg.capabilities, n));
  }).map((r) => r.id);
  const plan = planJiraFile(reg, defaultProfile('KEY', 'Name'), { teamLabel: 'team-key' });
  const leftOutWithoutError = Object.entries(plan.leftOut).filter(([why]) => why !== 'excluded').flatMap(([, ids]) => ids).filter((id) => !withError.has(id));
  return { noErrorNoEpic, leftOutWithoutError };
}

describe('every live row has an open error or an in-scope epic', () => {
  it('on the synthetic register', async () => {
    await seedRegister(fx.ctx, fx.pid);
    expect(slipping(loadRegister(fx.ctx.db, fx.pid))).toEqual({ noErrorNoEpic: [], leftOutWithoutError: [] });
  });

  it('on the hostile register', async () => {
    await seedRegister(fx.ctx, fx.pid, { hostile: true });
    expect(slipping(loadRegister(fx.ctx.db, fx.pid))).toEqual({ noErrorNoEpic: [], leftOutWithoutError: [] });
  });

  it('on a register with gaps in its map: a missing epic, a missing level 1, and a struck epic over unmarked nodes', async () => {
    await seedRegister(fx.ctx, fx.pid);
    const db = fx.ctx.db;
    // take nodes out of the map as a newer copy with gaps would: epic 1.1 (rows on 1.1.1 and 1.1.2 lose their epic),
    // level 1 node 3 (rows under 3.x lose their parent), and strike epic 2.2 while 2.2.1 under it stays unmarked
    db.prepare("delete from reqreg_capability where project_id = ? and number in ('1.1', '3')").run(fx.pid);
    db.prepare("update reqreg_capability set descoped = 1 where project_id = ? and number = '2.2'").run(fx.pid);
    const reg = loadRegister(db, fx.pid);
    expect(slipping(reg)).toEqual({ noErrorNoEpic: [], leftOutWithoutError: [] });
    const f = lint({ rows: reg.rows, capabilities: reg.capabilities, flows: reg.flows, featureByRow: reg.featureByRow });
    const gap = f.filter((x) => x.rule === 'capability-gap');
    expect(gap.some((x) => x.rowIds.includes(rid(1)) && /1\.1 \(its epic\)/.test(x.message))).toBe(true);
    expect(gap.some((x) => /3 \(its level 1 capability\)/.test(x.message))).toBe(true);
    // rows under the struck epic are under a descoped capability: an error until decided
    expect(f.some((x) => x.rule === 'descoped-undecided' && x.rowIds.includes(rid(29)))).toBe(true);
  });

  it('on a gap register where every error row a person may leave out is left out, nothing without an epic remains', async () => {
    await seedRegister(fx.ctx, fx.pid);
    const db = fx.ctx.db;
    db.prepare("delete from reqreg_capability where project_id = ? and number in ('2.1', '1')").run(fx.pid);
    db.prepare("update reqreg_row set excluded = 1 where project_id = ? and id in (?, ?)").run(fx.pid, rid(16), rid(18));
    expect(slipping(loadRegister(db, fx.pid))).toEqual({ noErrorNoEpic: [], leftOutWithoutError: [] });
  });
});
