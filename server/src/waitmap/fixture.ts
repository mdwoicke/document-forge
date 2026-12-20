// Test support for Who waits on whom: the questions project ("Juniper Row Lockers", all invented; see ../holds/fixture.ts)
// plus everything that project lacks. Pure functions: waitMapFixture(). Over HTTP: seedWaitMapProject(h.ctx).
//
//   DEP-14  dated delivery   "supply the new locker controllers from 15 February 2027", owner Locker Maker.
//                            REQ-020 -> STO-020, and STO-021 waits on STO-020
//   DEP-15  no date          "Trip feed layout not agreed", owner Courier Partner. REQ-021 -> STO-022
//   REQ-022 an obligation on the Courier Partner, with STO-023
//   REQ-023 "... after BR-020 is in use", with STO-024: a suggestion that STO-024 waits on STO-020
//   CMP-01 (Locker Hub) depends on CMP-02 (Gate Cloud): STO-004 and STO-006, a suggestion
//   IF-01   Locker Hub -> Courier Partner, from REQ-005: a suggestion for STO-003
//   a named person in the sources (SOURCE_PERSON), also in the sentence REQ-021 and DEP-15 cite
import type { Ctx } from '../context.ts';
import type { ComponentData, InterfaceData, RiskData } from '../../../shared/types.ts';
import { holdsFixture, seedHoldsProject } from '../holds/fixture.ts';
import { addRequirement, addSourceDoc, addStory, type LinksFixture, type SeededProject } from '../tracelinks/fixture.ts';

const BY = 'u-fixture';
export const SOURCE_PERSON = 'Thessaly Wrenfield';
export const CONTROLLERS = (date: string) => `The Locker Maker will supply the new locker controllers from ${date}.`;

export function addRisk(fx: SeededProject, id: string, title: string, d: Partial<RiskData>, o: { reqs?: string[]; cites?: string[] } = {}): void {
  fx.ctx.repo.createNode<RiskData>(fx.pid, {
    id, kind: 'risk', stage: 'quality', title, status: 'approved', citations: (o.cites ?? []).map((sentenceId) => ({ sentenceId })),
    data: { raidType: 'dependency', description: '', probability: 'medium', impact: 'high', mitigation: '', owner: '', ...d },
  }, BY);
  for (const r of o.reqs ?? []) fx.ctx.repo.addEdge(fx.pid, r, id, 'raises');
}
export function addComponent(fx: SeededProject, id: string, title: string, system: string, o: { stories?: string[]; deps?: string[]; changeType?: ComponentData['changeType'] } = {}): void {
  fx.ctx.repo.createNode<ComponentData>(fx.pid, {
    id, kind: 'component', stage: 'design', title, status: 'approved', data: { type: 'code', description: title, system, changeType: o.changeType ?? 'new' },
  }, BY);
  for (const s of o.stories ?? []) fx.ctx.repo.addEdge(fx.pid, s, id, 'implements');
  for (const c of o.deps ?? []) fx.ctx.repo.addEdge(fx.pid, id, c, 'depends-on');
}
const supplies = (fx: SeededProject, date: string, version: number) =>
  addSourceDoc(fx, { docId: 'doc-plan', name: 'Locker rollout notes.docx', docType: 'other', version, lines: [{ path: ['Supplies'], text: CONTROLLERS(date) }] })[0];

/** Change the date of the delivery: a new version of its source document, and the RAID item and requirement that cite it. */
export function moveDelivery(fx: SeededProject, date: string, version = 2): void {
  const r = fx.ctx.repo.node<RiskData>(fx.pid, 'RSK-14')!;
  const citations = [{ sentenceId: supplies(fx, date, version) }];
  fx.ctx.repo.updateNode<RiskData>(fx.pid, 'RSK-14', { data: { ...r.data, description: CONTROLLERS(date) }, citations }, BY);
  fx.ctx.repo.updateNode(fx.pid, 'REQ-020', { citations }, BY);
}

function add<T extends SeededProject>(fx: T): T {
  const sup = supplies(fx, '15 February 2027', 1);
  const talk = addSourceDoc(fx, {
    docId: 'doc-kick', name: 'Kickoff notes.docx', docType: 'other', lines: [
      { path: ['Kickoff'], text: `Attendees: ${SOURCE_PERSON} (Courier Liaison)` },
      { path: ['Kickoff'], text: `The Courier Partner, through ${SOURCE_PERSON}, still has to agree the layout of the trip feed.` },
    ],
  });
  addRequirement(fx, 'REQ-020', 'The locker hub shall connect to the new locker controllers.', { cap: '1', sourceRef: 'BR-020', cites: [sup] });
  addRequirement(fx, 'REQ-021', 'The locker hub shall read the trip feed.', { cap: '2', sourceRef: 'BR-021', cites: [talk[1]] });
  addRequirement(fx, 'REQ-022', 'The Courier Partner must test the trip feed with the locker hub.', { type: 'constraint', actor: 'Courier Partner' });
  addRequirement(fx, 'REQ-023', 'The locker hub shall show the state of each controller after BR-020 is in use.', { cap: '1', sourceRef: 'BR-023' });
  addStory(fx, 'STO-020', 'Connect the controllers', { points: 5, parent: 'FEA-01', reqs: ['REQ-020'] });
  addStory(fx, 'STO-021', 'Open a locker through a controller', { points: 3, parent: 'FEA-01', deps: ['STO-020'] });
  addStory(fx, 'STO-022', 'Read the trip feed', { points: 3, parent: 'FEA-03', reqs: ['REQ-021'] });
  addStory(fx, 'STO-023', 'Trip feed test', { points: 2, parent: 'FEA-03', reqs: ['REQ-022'] });
  addStory(fx, 'STO-024', 'Show controller state', { points: 2, parent: 'FEA-01', reqs: ['REQ-023'] });
  addRisk(fx, 'RSK-14', 'New locker controllers', { description: CONTROLLERS('15 February 2027'), owner: 'Locker Maker' }, { reqs: ['REQ-020'], cites: [sup] });
  addRisk(fx, 'RSK-15', 'Trip feed layout not agreed', { description: 'The layout is still open.', owner: 'Courier Partner' }, { reqs: ['REQ-021'], cites: [talk[1]] });
  addComponent(fx, 'CMP-02', 'Opening hours store', 'Gate Cloud', { stories: ['STO-006'] });
  addComponent(fx, 'CMP-03', 'Settings store', 'Locker Hub', { stories: ['STO-024'] });
  addComponent(fx, 'CMP-01', 'Settings page', 'Locker Hub', { stories: ['STO-004'], deps: ['CMP-02', 'CMP-03'] });
  fx.ctx.repo.createNode<InterfaceData>(fx.pid, {
    id: 'IF-01', kind: 'interface', stage: 'design', title: 'Full site notice', status: 'approved',
    data: { direction: 'outbound', source: 'Locker Hub', target: 'Courier Partner', protocol: 'HTTPS', format: 'JSON', frequency: 'on change', errorHandling: 'Retry', security: 'TLS' },
  }, BY);
  fx.ctx.repo.addEdge(fx.pid, 'REQ-005', 'IF-01', 'derives');
  return fx;
}

export const waitMapFixture = (): LinksFixture => add(holdsFixture());
export const seedWaitMapProject = (ctx: Ctx): SeededProject => add(seedHoldsProject(ctx));
