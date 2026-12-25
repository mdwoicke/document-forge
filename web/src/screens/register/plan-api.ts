// API calls for Register > Plan (server/src/routes/reqplan.ts; contract in shared/reqregister-plan.ts), through the
// client's `request` so errors read the same as everywhere else. The offline preview (VITE_MOCK=1) shows a small
// invented register from here (an orchard cooperative), with simple sprints worked out in the browser, and says plainly
// that saving needs the server.
import {
  DEFAULT_SIZING, defaultCapacity, featureWave, mergeCapacity, mergeSizing, waveRows, type PlanFeature, type PlanPage, type PlanSprint,
  type PlanWriteResult,
} from '../../../../shared/reqregister-plan.ts';
import type { RegisterCapability, RegisterCapacity, RegisterSizing, Size } from '../../../../shared/reqregister.ts';
import { ApiError, MOCK, request } from '../../api/client.ts';

const path = (p: string, rest = '') => `/projects/${encodeURIComponent(p)}/register/plan${rest}`;

export type SettingsPatch = Partial<RegisterCapacity> & { rev: number };

export const planApi = {
  get: (p: string) => (MOCK ? Promise.resolve(preview()) : request<PlanPage>('GET', path(p))),
  settings: (p: string, body: SettingsPatch) => (MOCK ? offline() : request<PlanWriteResult>('PUT', path(p, '/settings'), body)),
  sizing: (p: string, sizing: Partial<RegisterSizing>, rev: number) => (MOCK ? offline() : request<PlanWriteResult>('PUT', path(p, '/sizing'), { sizing, rev })),
  waves: (p: string, waves: { number: string; wave: number | null }[], rev: number) => (MOCK ? offline() : request<PlanWriteResult>('PUT', path(p, '/waves'), { waves, rev })),
  feature: (p: string, id: string, body: { wave?: number | null; dayOne?: boolean | null; rev: number }) => (MOCK ? offline() : request<PlanWriteResult>('PUT', path(p, `/features/${encodeURIComponent(id)}`), body)),
};

function offline(): Promise<never> {
  return Promise.reject(new ApiError('invalid', 'The offline preview does not save anything. Run Document Forge with its server to save the plan.', 400));
}

// ---------- offline preview data (invented: an orchard cooperative) ----------
function preview(): PlanPage {
  const today = new Date().toISOString().slice(0, 10);
  const cap = mergeCapacity(null, today);
  const caps: RegisterCapability[] = [['4', 'Harvest'], ['4.1', 'Picking'], ['4.1.1', 'Crew scheduling'], ['4.2', 'Packing'], ['4.2.1', 'Grading line'], ['5', 'Grower reporting'], ['5.1', 'Grower statements']]
    .map(([number, title], i) => ({ number, title, level: number.split('.').length, parent: null, struck: false, descoped: false, descopedWith: null, partlyStruck: false, sheet: 'Blueprint', rowNo: i + 2, ord: i + 1 }));
  const waves = waveRows(caps, []);
  const by = new Map(waves.map((w) => [w.number, w]));
  const titles = Object.fromEntries(caps.map((c) => [c.number, c.title]));
  const f = (id: string, name: string, size: Size, wave: number | null, dayOne: boolean | null): PlanFeature => {
    const m = /^F-(.+)-(\d+)$/.exec(id)!;
    const w = featureWave({ wave, anchor: m[1] }, by);
    return { id, anchor: m[1], seq: Number(m[2]), name, size, wave: w.wave, dayOne, ownWave: wave, waveSource: w.source, waveFrom: w.from, rev: 1, rows: 3 };
  };
  const features = [
    f('F-4.1.1-01', 'Crew roster', 'L', null, true), f('F-4.1.1-02', 'Short crew warning', 'S', null, null),
    f('F-4.2.1-01', 'Packhouse labels', 'M', 2, true), f('F-4.2.1-02', 'Reject counts', 'XL', null, false),
    f('F-5.1-01', 'Grower statement', 'L', null, false), f('F-5.1-02', 'Statement archive', '', null, null),
  ];
  const sprints: PlanSprint[] = [];
  const start = defaultCapacity(today).firstSprintStart;
  for (let n = 1; n <= 38; n++) {
    const s = new Date(`${start}T00:00:00Z`); s.setUTCDate(s.getUTCDate() + (n - 1) * 14);
    const e = new Date(s); e.setUTCDate(e.getUTCDate() + 11);
    const off = n === 3 ? [{ date: new Date(s.getTime() + 7 * 86_400_000).toISOString().slice(0, 10), name: 'Invented holiday' }] : [];
    sprints.push({ n, start: s.toISOString().slice(0, 10), end: e.toISOString().slice(0, 10), workingDays: 10 - off.length, fullDays: 10, daysOff: off });
  }
  return {
    today, rev: 1, capacity: { value: cap.value, defaults: cap.defaults, updatedAt: null, updatedByRole: null },
    sizing: { ...mergeSizing(null), value: DEFAULT_SIZING, updatedAt: null, updatedByRole: null }, waves, titles, features, sprints,
    calendar: 'Offline preview: invented sprints with one invented day off',
  };
}
