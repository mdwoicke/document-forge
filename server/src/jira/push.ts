// Connection test, dry run, push and rollback against Jira Cloud. Nothing is written to Jira except
// in push() and rollback(), and each needs the confirmation token of a preview a person has seen;
// testConnection(), dryRun() and rollbackPreview() only read.
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import type { JiraDryRun, JiraPlanItem, JiraPushResult } from '../../../shared/types.ts';
import type { Ctx } from '../context.ts';
import { adfToText, blocksToAdf, normaliseText } from './adf.ts';
import { type ClientOverrides, type CreatePayload, type IssueFields, type JiraClient, JiraError, type JiraIssue, clientFromCtx } from './client.ts';
import { type FullMapping, forgeLabel, getMapping, getSite, insecureSiteMessage } from './mapping.ts';
import { buildPlan, isForgeGeneratedLabel, type Plan, type PlannedRow, sha } from './plan.ts';
import { claimDryRun, ensureTables, getDryRun, getLinks, type LinkRow, listPushes, removeLink, saveDryRun, saveLink, savePush } from './store.ts';
import { type XrayApi, XrayCloud, type ZephyrApi, ZephyrCloud } from './testmgmt.ts';

export const DRY_RUN_TTL_MS = 30 * 60 * 1000;
/** A rollback preview's confirmation token is short-lived: the preview must still be what the person saw. */
export const ROLLBACK_TTL_MS = 10 * 60 * 1000;
const ROLLBACK_MARK = 'rollback:';

function listWords(xs: string[]): string { return xs.length <= 1 ? (xs[0] ?? '') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`; }
export const FORGE_PROPERTY = 'forge';

/** Injection points for tests (fake fetch, fast sleep, fake Xray/Zephyr). */
export interface JiraDeps extends ClientOverrides {
  client?: JiraClient;
  xray?: XrayApi;
  zephyr?: ZephyrApi;
  now?: () => Date;
}

export class ForgeJiraError extends Error {
  code: 'invalid' | 'conflict' | 'not-found' | 'forbidden';
  constructor(code: 'invalid' | 'conflict' | 'not-found' | 'forbidden', message: string) { super(message); this.code = code; }
}

function client(ctx: Ctx, deps: JiraDeps): JiraClient { return deps.client ?? clientFromCtx(ctx, deps); }
const nowIso = (deps: JiraDeps) => (deps.now ? deps.now() : new Date()).toISOString();

// ---------------------------------------------------------------- site metadata
interface SiteMeta {
  typeIds: Record<string, string>;        // lower-case name -> id
  typeLevels: Record<string, number>;     // lower-case name -> hierarchy level
  spField?: string;                       // story points field id
  fieldKinds: Record<string, 'adf' | 'string' | 'number'>;
  /** lower-case type name -> field ids on that type's create screen (undefined: unknown, allow all). */
  typeFields: Record<string, Set<string> | undefined>;
  linkType?: string;
}

/** Only send a custom field when the type's create screen has it (Jira rejects fields not on the screen). */
function allowed(meta: SiteMeta, issueType: string, fieldId: string): boolean {
  if (!(fieldId in meta.fieldKinds)) return false;
  const set = meta.typeFields[issueType.toLowerCase()];
  return !set || set.has(fieldId);
}

async function siteMeta(c: JiraClient, m: FullMapping, needLinks: boolean): Promise<SiteMeta> {
  const types = await c.issueTypes(m.projectKey);
  const typeIds: Record<string, string> = {};
  const typeLevels: Record<string, number> = {};
  for (const t of types) {
    const k = t.name.trim().toLowerCase();
    typeIds[k] = t.id;
    typeLevels[k] = typeof t.hierarchyLevel === 'number' ? t.hierarchyLevel : t.subtask ? -1 : k === 'epic' ? 1 : 0;
  }
  const fields = await c.fields().catch(() => [] as { id: string; name: string; custom: boolean; schema?: { custom?: string; type?: string } }[]);
  const fieldKinds: SiteMeta['fieldKinds'] = {};
  for (const f of fields as { id: string; name: string; schema?: { custom?: string; type?: string } }[]) {
    const custom = f.schema?.custom ?? '';
    fieldKinds[f.id] = /textarea/.test(custom) ? 'adf' : f.schema?.type === 'number' ? 'number' : 'string';
  }
  let spField = m.fields.storyPoints;
  if (spField && !(spField in fieldKinds) && fields.length) spField = undefined;
  if (!spField) spField = fields.find((f) => /^story points?$/i.test(f.name))?.id ?? fields.find((f) => /^story point estimate$/i.test(f.name))?.id;
  let linkType: string | undefined;
  if (needLinks) {
    const lts = await c.linkTypes().catch(() => []);
    linkType = lts.find((l) => l.name.toLowerCase() === m.testLinkType.toLowerCase())?.name ?? lts.find((l) => l.name.toLowerCase() === 'relates')?.name;
  }
  const typeFields: SiteMeta['typeFields'] = {};
  const wanted = new Set(Object.values(m.issueTypes).filter(Boolean).map((t) => t.toLowerCase()));
  for (const name of wanted) {
    const id = typeIds[name];
    if (!id) continue;
    try { typeFields[name] = new Set((await c.issueTypeFields(m.projectKey, id)).map((f) => f.fieldId ?? f.key)); }
    catch (e) { if (e instanceof JiraError && (e.code === 'jira-unreachable' || e.code === 'jira-auth')) throw e; typeFields[name] = undefined; }
  }
  return { typeIds, typeLevels, spField, fieldKinds, typeFields, linkType };
}

// ---------------------------------------------------------------- test connection
export interface ConnectionReport {
  ok: boolean;
  site: string;
  /** Display name of the signed-in Jira user (the web's JiraConnectionResult.user). */
  user?: string;
  accountId?: string;
  /** One sentence summary (the web's JiraConnectionResult.message). */
  message: string;
  project?: { key: string; name: string };
  issueTypes: { name: string; hierarchyLevel?: number; subtask: boolean }[];
  mappedTypes: { level: string; name: string; found: boolean }[];
  missingTypes: string[];
  customFields: { role: string; id: string; found: boolean }[];
  missingFields: string[];
  storyPointsField?: string;
  messages: string[];
}

export async function testConnection(ctx: Ctx, projectId: string, deps: JiraDeps = {}): Promise<ConnectionReport> {
  const project = ctx.repo.getProject(projectId);
  if (!project) throw new ForgeJiraError('not-found', 'The project was not found.');
  const m = getMapping(project);
  const c = client(ctx, deps);
  const rep: ConnectionReport = { ok: false, site: c.baseUrl, message: '', issueTypes: [], mappedTypes: [], missingTypes: [], customFields: [], missingFields: [], messages: [] };
  // A site stored before plain http was refused: warn and do not send the token over it.
  const insecure = insecureSiteMessage(c.baseUrl);
  if (insecure) { rep.messages.push(`${insecure} Nothing was sent. An admin can change the site in Settings, Jira.`); rep.message = rep.messages.join(' '); return rep; }
  const me = await c.myself();
  rep.user = me.displayName;
  rep.accountId = me.accountId;
  try {
    const p = await c.project(m.projectKey);
    rep.project = { key: p.key, name: p.name };
  } catch (e) {
    if (e instanceof JiraError && e.code === 'jira-not-found') {
      rep.messages.push(`Signed in as ${me.displayName}, but the Jira project ${m.projectKey} does not exist or this account cannot see it.`);
      rep.message = rep.messages.join(' ');
      return rep;
    }
    throw e;
  }
  const types = await c.issueTypes(m.projectKey);
  rep.issueTypes = types.map((t) => ({ name: t.name, hierarchyLevel: t.hierarchyLevel, subtask: t.subtask }));
  const have = new Set(types.map((t) => t.name.toLowerCase()));
  const used: [string, string][] = [['l1', m.issueTypes.l1], ['l2', m.issueTypes.l2], ['l3', m.issueTypes.l3], ['l4', m.issueTypes.l4]];
  if (!m.flattenParentEpic && m.issueTypes.l0) used.unshift(['l0', m.issueTypes.l0]);
  if (m.includeTests && m.testTarget !== 'zephyr') used.push(['test', m.issueTypes.test]);
  for (const [level, name] of used) {
    if (!name) continue;
    const found = have.has(name.toLowerCase());
    rep.mappedTypes.push({ level, name, found });
    if (!found) rep.missingTypes.push(name);
  }
  const fields = await c.fields();
  const ids = new Set(fields.map((f) => f.id));
  for (const [role, id] of Object.entries(m.fields)) {
    if (!id) continue;
    const found = ids.has(id);
    rep.customFields.push({ role, id, found });
    if (!found) rep.missingFields.push(`${role} (${id})`);
  }
  rep.storyPointsField = m.fields.storyPoints && ids.has(m.fields.storyPoints) ? m.fields.storyPoints
    : fields.find((f) => /^story points?$/i.test(f.name) || /^story point estimate$/i.test(f.name))?.id;
  if (rep.missingTypes.length) rep.messages.push(`These mapped work types are not available in ${m.projectKey}: ${rep.missingTypes.join(', ')}. Change the mapping or add the types in Jira.`);
  if (rep.missingFields.length) rep.messages.push(`These mapped custom fields were not found: ${rep.missingFields.join(', ')}.`);
  if (!rep.storyPointsField) rep.messages.push('No story points field was found; estimates will only appear in the description.');
  rep.ok = rep.missingTypes.length === 0 && rep.missingFields.length === 0;
  if (rep.ok) rep.messages.unshift(`Connected to ${m.projectKey} (${rep.project.name}) as ${me.displayName}. All mapped work types are available.`);
  rep.message = rep.messages.join(' ');
  return rep;
}

// ---------------------------------------------------------------- dry run
interface StoredDryRun {
  items: JiraPlanItem[];
  totals: JiraDryRun['totals'];
  warnings: string[];
  site: string;
  recovered: LinkRow[];
  testTarget: FullMapping['testTarget'];
  /** For each planned update: the Jira values the dry run saw. The push skips an issue whose values changed since. */
  snapshots?: Record<string, Values>;
}
export type DryRunOut = JiraDryRun & { expiresAt: string };

function fieldsToRead(meta: SiteMeta): string[] {
  return ['summary', 'description', 'labels', 'parent', 'issuetype', ...(meta.spField ? [meta.spField] : [])];
}

interface Current { key: string; id: string; fields: IssueFields; nodeId?: string; /** Labels Forge wrote last time (from the forge property). */ forgeLabels?: string[] }

function propLabels(i: JiraIssue): string[] | undefined {
  const l = (i.properties?.[FORGE_PROPERTY] as { labels?: unknown } | undefined)?.labels;
  return Array.isArray(l) ? l.filter((x): x is string => typeof x === 'string') : undefined;
}

/** Field values compared between dry run and push, and stored after a push to detect later edits in Jira. */
export type Values = Record<string, string>;

/**
 * Labels: Forge adds its own and removes only labels it owns (ones it wrote, or of a shape it
 * generates). Labels people added in Jira are never removed and do not count as a difference.
 */
function labelPlan(r: PlannedRow, cur: Current): { add: string[]; remove: string[]; relevant: string[]; after: string[] } {
  const current = [...((cur.fields.labels as string[] | undefined) ?? [])];
  const planned = new Set(r.labels);
  const owned = (l: string) => isForgeGeneratedLabel(l) || !!cur.forgeLabels?.includes(l);
  const add = r.labels.filter((l) => !current.includes(l));
  const remove = current.filter((l) => owned(l) && !planned.has(l));
  const relevant = current.filter((l) => owned(l) || planned.has(l)).sort();
  const after = [...current.filter((l) => !remove.includes(l)), ...add].sort();
  return { add, remove, relevant, after };
}

function spApplies(r: PlannedRow, meta: SiteMeta): boolean { return !!meta.spField && r.level === 3 && allowed(meta, r.issueType, meta.spField); }
const str = (v: unknown) => (v === null || v === undefined ? '' : String(v));

/** The current values of the fields a push may change, in the form the dry run shows them. */
function currentValues(r: PlannedRow, cur: Current, meta: SiteMeta): Values {
  const f = cur.fields;
  const v: Values = { summary: String(f.summary ?? ''), description: adfToText(f.description ?? ''), labels: labelPlan(r, cur).relevant.join(', ') };
  if (spApplies(r, meta)) v['story points'] = str(f[meta.spField!]);
  if (r.kind === 'backlog') v.parent = (f.parent as { key?: string } | undefined)?.key ?? '';
  return v;
}

/** Values of an issue as a whole, for rollback: did anyone change it after the push? */
function issueValues(fields: IssueFields, spField: string | undefined, keys: string[]): Values {
  const v: Values = {};
  for (const k of keys) {
    if (k === 'summary') v.summary = String(fields.summary ?? '');
    else if (k === 'description') v.description = adfToText(fields.description ?? '');
    else if (k === 'labels') v.labels = [...((fields.labels as string[] | undefined) ?? [])].sort().join(', ');
    else if (k === 'parent') v.parent = (fields.parent as { key?: string } | undefined)?.key ?? '';
    else if (k === 'story points') v['story points'] = spField ? str(fields[spField]) : '';
  }
  return v;
}

function changedKeys(a: Values, b: Values): string[] {
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => (a[k] ?? '') !== (b[k] ?? ''));
}

async function readCurrent(c: JiraClient, ctx: Ctx, plan: Plan, meta: SiteMeta, links: Map<string, LinkRow>, warnings: string[]): Promise<{ current: Map<string, Current>; recovered: LinkRow[]; byKey: Map<string, Current> }> {
  const m = plan.mapping;
  const issues = await c.searchAll(`project = "${m.projectKey}" AND labels = "${forgeLabel(m)}" ORDER BY key ASC`, fieldsToRead(meta), [FORGE_PROPERTY]);
  const byKey = new Map<string, Current>();
  const byNode = new Map<string, Current>();
  for (const i of issues) {
    const prop = (i.properties?.[FORGE_PROPERTY] ?? undefined) as { forgeProjectId?: string; nodeId?: string } | undefined;
    const cur: Current = { key: i.key, id: i.id, fields: i.fields ?? {}, nodeId: prop?.forgeProjectId === plan.project.id ? prop?.nodeId : undefined, forgeLabels: propLabels(i) };
    byKey.set(i.key, cur);
    if (cur.nodeId && !byNode.has(cur.nodeId)) byNode.set(cur.nodeId, cur);
    else if (cur.nodeId) warnings.push(`Jira has more than one issue for ${cur.nodeId} (${byNode.get(cur.nodeId)!.key} and ${i.key}); ${byNode.get(cur.nodeId)!.key} is used.`);
  }
  const current = new Map<string, Current>();
  const recovered: LinkRow[] = [];
  for (const r of plan.rows) {
    const l = links.get(r.nodeId);
    if (r.kind === 'test' && m.testTarget === 'zephyr') continue; // Zephyr cases are not Jira issues
    if (l) {
      let cur = byKey.get(l.jiraKey);
      if (!cur) {
        try {
          const i: JiraIssue = await c.getIssue(l.jiraKey, fieldsToRead(meta), [FORGE_PROPERTY]);
          cur = { key: i.key, id: i.id, fields: i.fields ?? {}, forgeLabels: propLabels(i) };
        } catch (e) {
          if (e instanceof JiraError && e.code === 'jira-not-found') {
            warnings.push(`${r.nodeId} was linked to ${l.jiraKey}, which no longer exists in Jira; it will be created again.`);
            links.delete(r.nodeId);
            continue;
          }
          throw e;
        }
      }
      current.set(r.nodeId, cur);
    } else {
      const cur = byNode.get(r.nodeId);
      if (cur) {
        recovered.push({ nodeId: r.nodeId, jiraKey: cur.key, jiraId: cur.id });
        links.set(r.nodeId, { nodeId: r.nodeId, jiraKey: cur.key, jiraId: cur.id });
        current.set(r.nodeId, cur);
      }
    }
  }
  if (recovered.length) warnings.push(`${recovered.length} link${recovered.length > 1 ? 's were' : ' was'} missing locally and ${recovered.length > 1 ? 'were' : 'was'} recovered from Jira by the ${forgeLabel(m)} label: ${recovered.map((r) => `${r.nodeId} = ${r.jiraKey}`).join(', ')}.`);
  return { current, recovered, byKey };
}

function diffRow(r: PlannedRow, cur: Current, meta: SiteMeta, plannedParentKey: string | undefined): { field: string; from: string; to: string }[] {
  const now = currentValues(r, cur, meta);
  const changes: { field: string; from: string; to: string }[] = [];
  if (now.summary !== r.summary) changes.push({ field: 'summary', from: now.summary, to: r.summary });
  const planned = normaliseText(r.descriptionText);
  if (now.description !== planned) changes.push({ field: 'description', from: now.description, to: planned });
  if ('story points' in now) {
    const to = r.storyPoints === undefined ? '' : String(r.storyPoints);
    if (now['story points'] !== to) changes.push({ field: 'story points', from: now['story points'], to });
  }
  const to = plannedParentKey ?? '';
  if (r.kind === 'backlog' && now.parent !== to) changes.push({ field: 'parent', from: now.parent, to });
  const lp = labelPlan(r, cur);
  if (lp.add.length || lp.remove.length) changes.push({ field: 'labels', from: lp.relevant.join(', '), to: [...r.labels].sort().join(', ') });
  return changes;
}

export async function dryRun(ctx: Ctx, projectId: string, by: string, deps: JiraDeps = {}): Promise<DryRunOut> {
  ensureTables(ctx.db);
  const project = ctx.repo.getProject(projectId);
  if (!project) throw new ForgeJiraError('not-found', 'The project was not found.');
  const m = getMapping(project);
  const c = client(ctx, deps);
  const meta = await siteMeta(c, m, false);
  const plan = buildPlan(ctx, project.id, { typeLevels: meta.typeLevels, testsParented: false });
  const warnings = [...plan.warnings];
  const missing = [...new Set(plan.rows.filter((r) => !(r.kind === 'test' && m.testTarget === 'zephyr')).map((r) => r.issueType))].filter((t) => !(t.toLowerCase() in meta.typeIds));
  if (missing.length) warnings.push(`These work types are not available in ${m.projectKey}, so issues of these types will fail: ${missing.join(', ')}.`);
  if (m.includeTests && m.testTarget === 'xray' && !(ctx.repo.hasSecret('xray_client_id') && ctx.repo.hasSecret('xray_client_secret'))) warnings.push('Tests go to Xray, but the Xray client id and secret are not stored; test steps cannot be written.');
  if (m.includeTests && m.testTarget === 'zephyr' && !ctx.repo.hasSecret('zephyr_token')) warnings.push('Tests go to Zephyr Scale, but no Zephyr Scale token is stored; test cases cannot be created.');

  const links = getLinks(ctx.db, project.id);
  const { current, recovered } = await readCurrent(c, ctx, plan, meta, links, warnings);
  const items: JiraPlanItem[] = [];
  const snapshots: Record<string, Values> = {};
  for (const r of plan.rows) {
    const l = links.get(r.nodeId);
    const parentKey = r.parentNodeId ? links.get(r.parentNodeId)?.jiraKey : undefined;
    const base = { nodeId: r.nodeId, issueType: r.kind === 'test' && m.testTarget === 'zephyr' ? 'Zephyr test case' : r.issueType, summary: r.summary, parentNodeId: r.parentNodeId ?? r.storyNodeId };
    if (!l) { items.push({ ...base, action: 'create', reason: r.parentNodeId && !parentKey ? `Created after its parent ${r.parentNodeId}.` : undefined }); continue; }
    if (r.kind === 'test' && m.testTarget === 'zephyr') {
      items.push({ ...base, action: 'skip', jiraKey: l.jiraKey, reason: l.pushedHash === r.hash ? 'Unchanged since the last push.' : 'Zephyr Scale test cases are not updated by Forge; edit this one in Zephyr Scale.' });
      continue;
    }
    if (l.pushedHash && l.pushedHash === r.hash) { items.push({ ...base, action: 'skip', jiraKey: l.jiraKey, reason: 'Unchanged since the last push.' }); continue; }
    const cur = current.get(r.nodeId);
    if (!cur) { items.push({ ...base, action: 'create', reason: 'The linked issue could not be read.' }); continue; }
    const plannedParent = r.parentNodeId ? (parentKey ?? '(created in this push)') : undefined;
    const changes = diffRow(r, cur, meta, plannedParent);
    const curType = String((cur.fields.issuetype as { name?: string } | undefined)?.name ?? '');
    if (curType && curType.toLowerCase() !== r.issueType.toLowerCase()) warnings.push(`${cur.key} is a ${curType} in Jira but is mapped to ${r.issueType}; Forge does not change work types.`);
    if (!changes.length) items.push({ ...base, action: 'skip', jiraKey: cur.key, reason: 'Jira already matches the backlog.' });
    else { items.push({ ...base, action: 'update', jiraKey: cur.key, changes }); snapshots[r.nodeId] = currentValues(r, cur, meta); }
  }
  const totals = { create: items.filter((i) => i.action === 'create').length, update: items.filter((i) => i.action === 'update').length, skip: items.filter((i) => i.action === 'skip').length };
  const createdAt = nowIso(deps);
  const rec = {
    id: randomUUID(), projectId: project.id, createdAt, createdBy: by,
    expiresAt: new Date(Date.parse(createdAt) + DRY_RUN_TTL_MS).toISOString(),
    planHash: plan.planHash, confirmToken: randomBytes(18).toString('base64url'),
    data: { items, totals, warnings, site: c.baseUrl, recovered, testTarget: m.testTarget, snapshots } satisfies StoredDryRun,
  };
  saveDryRun(ctx.db, rec);
  return { id: rec.id, projectId: project.id, createdAt, site: c.baseUrl, items, totals, warnings, confirmToken: rec.confirmToken, expiresAt: rec.expiresAt };
}

// ---------------------------------------------------------------- push
export interface UndoRecord {
  /** `after`: the values this push left in Jira, so a rollback can tell whether anyone edited the issue since. */
  created: { nodeId: string; key: string; id?: string; target: 'jira' | 'zephyr'; summary?: string; after?: Values; spField?: string }[];
  updated: { nodeId: string; key: string; previous: IssueFields; previousParentKey: string | null; previousHash?: string; previousJiraId?: string; wasLinked: boolean; summary?: string; after?: Values; spField?: string }[];
  /** Issue links this push made between a test and its story, so a rollback removes them too. */
  links?: UndoLink[];
}
export interface UndoLink { type: string; testNodeId: string; testKey: string; storyKey: string }
/** An update the push skipped because the issue changed in Jira after the dry run. */
export interface PushConflict { nodeId: string; jiraKey: string; fields: string[]; message: string }
export type PushOut = JiraPushResult & { skipped: number; notes: string[]; conflicts: PushConflict[] };

/** What a created issue looks like in Jira right after the push. */
function createdValues(r: PlannedRow, meta: SiteMeta, parentKey: string | undefined): Values {
  const v: Values = { summary: r.summary, description: normaliseText(r.descriptionText), labels: [...r.labels].sort().join(', '), parent: parentKey ?? '' };
  if (spApplies(r, meta)) v['story points'] = r.storyPoints === undefined ? '' : String(r.storyPoints);
  return v;
}

function sameToken(a: string, b: string): boolean {
  const x = Buffer.from(a ?? ''), y = Buffer.from(b ?? '');
  return x.length === y.length && timingSafeEqual(x, y);
}

function payloadFor(r: PlannedRow, plan: Plan, meta: SiteMeta, parentKey: string | undefined): CreatePayload {
  const m = plan.mapping;
  const typeId = meta.typeIds[r.issueType.toLowerCase()];
  const fields: IssueFields = {
    project: { key: m.projectKey },
    issuetype: typeId ? { id: typeId } : { name: r.issueType },
    summary: r.summary,
    description: blocksToAdf(r.blocks),
    labels: r.labels,
  };
  if (parentKey) fields.parent = { key: parentKey };
  Object.assign(fields, extraFields(r, plan, meta));
  return { fields, properties: [{ key: FORGE_PROPERTY, value: forgeProp(plan, r) }] };
}

function forgeProp(plan: Plan, r: PlannedRow) {
  return { forgeProjectId: plan.project.id, projectKey: plan.project.key, nodeId: r.nodeId, hash: r.hash, labels: r.labels };
}

function extraFields(r: PlannedRow, plan: Plan, meta: SiteMeta): IssueFields {
  const m = plan.mapping;
  const f: IssueFields = {};
  if (meta.spField && r.level === 3 && r.storyPoints !== undefined && allowed(meta, r.issueType, meta.spField)) f[meta.spField] = r.storyPoints;
  const ac = m.fields.acceptanceCriteria;
  if (ac && r.acceptanceText && allowed(meta, r.issueType, ac)) f[ac] = meta.fieldKinds[ac] === 'adf' ? blocksToAdf([{ t: 'p', text: r.acceptanceText }]) : r.acceptanceText;
  const fid = m.fields.forgeId;
  if (fid && allowed(meta, r.issueType, fid)) f[fid] = r.nodeId;
  return f;
}

/** Only the fields the dry run showed as changing; labels go as add/remove operations (see labelPlan). */
function updateFields(r: PlannedRow, plan: Plan, meta: SiteMeta, parentKey: string | undefined, changed: Set<string>): IssueFields {
  const f: IssueFields = { ...extraFields(r, plan, meta) };
  if (!changed.has('story points') && meta.spField) delete f[meta.spField];
  // Acceptance criteria are also in the description: only rewrite the field when the description changes.
  const ac = plan.mapping.fields.acceptanceCriteria;
  if (ac && !changed.has('description')) delete f[ac];
  if (changed.has('summary')) f.summary = r.summary;
  if (changed.has('description')) f.description = blocksToAdf(r.blocks);
  if (r.kind === 'backlog' && parentKey && changed.has('parent')) f.parent = { key: parentKey };
  return f;
}

export async function push(ctx: Ctx, projectId: string, body: { dryRunId?: string; confirmToken?: string }, by: string, deps: JiraDeps = {}): Promise<PushOut> {
  ensureTables(ctx.db);
  const project = ctx.repo.getProject(projectId);
  if (!project) throw new ForgeJiraError('not-found', 'The project was not found.');
  if (!body?.dryRunId || !body?.confirmToken) throw new ForgeJiraError('invalid', 'A push needs the dry run id and its confirmation token. Run a dry run first.');
  const dr = getDryRun<StoredDryRun>(ctx.db, body.dryRunId);
  if (!dr || dr.projectId !== project.id || dr.planHash.startsWith(ROLLBACK_MARK)) throw new ForgeJiraError('not-found', 'That dry run was not found for this project. Run a new dry run.');
  if (!sameToken(body.confirmToken, dr.confirmToken)) throw new ForgeJiraError('forbidden', 'The confirmation token does not match this dry run. Nothing was sent to Jira.');
  const now = nowIso(deps);
  if (Date.parse(now) > Date.parse(dr.expiresAt)) throw new ForgeJiraError('conflict', 'This dry run is more than 30 minutes old and has expired. Run a new dry run, check it, then push.');
  if (dr.usedAt) throw new ForgeJiraError('conflict', 'This dry run has already been pushed. Run a new dry run to push further changes.');

  const m = getMapping(project);
  const c = client(ctx, deps);
  const testsToJira = m.includeTests && m.testTarget !== 'zephyr';
  const meta = await siteMeta(c, m, testsToJira);
  const plan = buildPlan(ctx, project.id, { typeLevels: meta.typeLevels, testsParented: false });
  if (plan.planHash !== dr.planHash || m.testTarget !== dr.data.testTarget) {
    throw new ForgeJiraError('conflict', 'The backlog or the Jira mapping changed after this dry run, so it no longer shows what would be sent. Run a new dry run and check it before pushing.');
  }
  if (!claimDryRun(ctx.db, dr.id, now)) throw new ForgeJiraError('conflict', 'This dry run has already been pushed. Run a new dry run to push further changes.');

  const links = getLinks(ctx.db, project.id);
  for (const l of dr.data.recovered) if (!links.has(l.nodeId)) { links.set(l.nodeId, l); saveLink(ctx.db, project.id, l); }
  const itemBy = new Map(dr.data.items.map((i) => [i.nodeId, i]));
  // A create planned for a node that still has a link means the linked issue was gone at dry-run time.
  for (const it of dr.data.items) {
    if (it.action === 'create' && links.has(it.nodeId)) { links.delete(it.nodeId); removeLink(ctx.db, project.id, it.nodeId); }
  }
  const rowBy = new Map(plan.rows.map((r) => [r.nodeId, r]));
  const failed: { nodeId: string; error: string }[] = [];
  const failedSet = new Set<string>();
  const notes: string[] = [];
  const conflicts: PushConflict[] = [];
  const undo: UndoRecord = { created: [], updated: [] };
  let created = 0, updated = 0, skipped = 0;
  const pushId = randomUUID();
  const fail = (nodeId: string, error: string) => { failed.push({ nodeId, error: c.scrub(error) }); failedSet.add(nodeId); };
  const persist = () => savePush(ctx.db, { id: pushId, projectId: project.id, dryRunId: dr.id, pushedAt: now, pushedBy: by, data: { created, updated, failed, skipped, notes, conflicts }, undo, rolledBack: false });
  const createdUndo = (r: PlannedRow, key: string, id: string | undefined, parentKey: string | undefined) =>
    undo.created.push({ nodeId: r.nodeId, key, id, target: 'jira', summary: r.summary, after: createdValues(r, meta, parentKey), spField: meta.spField });

  // ---- creates, level by level (parents exist before children) ----
  const creates = plan.rows.filter((r) => itemBy.get(r.nodeId)?.action === 'create' && !links.has(r.nodeId));
  const backlogCreates = creates.filter((r) => r.kind === 'backlog');
  const testCreates = creates.filter((r) => r.kind === 'test');
  const levels = [...new Set(backlogCreates.map((r) => r.jiraLevel))].sort((a, b) => b - a);
  const createBatch = async (rows: PlannedRow[], withParent: boolean) => {
    const ready: { r: PlannedRow; p: CreatePayload; parentKey?: string }[] = [];
    for (const r of rows) {
      let parentKey: string | undefined;
      if (withParent && r.parentNodeId) {
        parentKey = links.get(r.parentNodeId)?.jiraKey;
        if (!parentKey) { fail(r.nodeId, failedSet.has(r.parentNodeId) || isBlocked(r.parentNodeId) ? `Skipped because its parent ${r.parentNodeId} was not created.` : `Skipped because its parent ${r.parentNodeId} has no Jira issue.`); continue; }
      }
      ready.push({ r, p: payloadFor(r, plan, meta, parentKey), parentKey });
    }
    for (let i = 0; i < ready.length; i += 50) {
      const chunk = ready.slice(i, i + 50);
      try {
        const res = await c.bulkCreate(chunk.map((x) => x.p));
        const bad = new Map(res.errors.map((e) => [e.failedElementNumber, e]));
        const okRows = chunk.filter((_, j) => !bad.has(j));
        const byNode = await readBack(c, res.issues);
        okRows.forEach((x, j) => {
          // Map by the forge property read back from Jira; fall back to position only if the read-back failed.
          const iss = byNode ? byNode.get(x.r.nodeId) : res.issues[j];
          if (!iss) { fail(x.r.nodeId, 'Jira did not return a key for this issue; run a new dry run to recover it by label.'); return; }
          links.set(x.r.nodeId, { nodeId: x.r.nodeId, jiraKey: iss.key, jiraId: iss.id, pushedHash: x.r.hash });
          saveLink(ctx.db, project.id, links.get(x.r.nodeId)!);
          createdUndo(x.r, iss.key, iss.id, x.parentKey);
          created++;
        });
        for (const [n, e] of bad) {
          const x = chunk[n];
          if (x) fail(x.r.nodeId, `Jira refused this issue: ${[...(e.elementErrors?.errorMessages ?? []), ...Object.entries(e.elementErrors?.errors ?? {}).map(([k, v]) => `${k}: ${v}`)].join('; ') || `HTTP ${e.status ?? 400}`}`);
        }
      } catch (e) {
        if (e instanceof JiraError && (e.code === 'jira-unreachable' || e.code === 'jira-auth')) {
          for (const x of chunk) fail(x.r.nodeId, e.message);
          if (e.code === 'jira-auth') throw e;
        } else {
          // A validation error on the whole batch: retry one by one so one bad issue does not block the rest.
          for (const x of chunk) {
            try {
              const iss = await c.createIssue(x.p);
              links.set(x.r.nodeId, { nodeId: x.r.nodeId, jiraKey: iss.key, jiraId: iss.id, pushedHash: x.r.hash });
              saveLink(ctx.db, project.id, links.get(x.r.nodeId)!);
              createdUndo(x.r, iss.key, iss.id, x.parentKey);
              created++;
            } catch (e2) { fail(x.r.nodeId, (e2 as Error).message); }
          }
        }
      }
      persist();
    }
  };
  const isBlocked = (id: string) => failedSet.has(id);
  try {
    for (const lv of levels) await createBatch(backlogCreates.filter((r) => r.jiraLevel === lv), true);

    // ---- updates ----
    for (const it of dr.data.items.filter((i) => i.action === 'update')) {
      const r = rowBy.get(it.nodeId);
      const l = links.get(it.nodeId);
      if (!r || !l) continue;
      const parentKey = r.parentNodeId ? links.get(r.parentNodeId)?.jiraKey : undefined;
      if (r.parentNodeId && !parentKey) { fail(r.nodeId, `Not updated because its parent ${r.parentNodeId} was not created.`); continue; }
      try {
        const readFields = fieldsToRead(meta).filter((f) => f !== 'issuetype');
        if (m.fields.acceptanceCriteria && m.fields.acceptanceCriteria in meta.fieldKinds) readFields.push(m.fields.acceptanceCriteria);
        if (m.fields.forgeId && m.fields.forgeId in meta.fieldKinds) readFields.push(m.fields.forgeId);
        const before = await c.getIssue(l.jiraKey, readFields, [FORGE_PROPERTY]);
        const nowCur: Current = { key: l.jiraKey, id: before.id, fields: before.fields ?? {}, forgeLabels: propLabels(before) };
        // Someone may have edited the issue in Jira since the dry run: never overwrite that silently.
        const snap = dr.data.snapshots?.[r.nodeId];
        const moved = snap
          ? changedKeys(snap, currentValues(r, nowCur, meta))
          : (it.changes ?? []).filter((ch) => (currentValues(r, nowCur, meta)[ch.field] ?? '') !== ch.from).map((ch) => ch.field);
        if (moved.length) {
          conflicts.push({ nodeId: r.nodeId, jiraKey: l.jiraKey, fields: moved, message: `${l.jiraKey} was not updated: its ${listWords(moved)} changed in Jira after the dry run. Run a new dry run to see the current values, then decide.` });
          persist();
          continue;
        }
        const prev: IssueFields = {};
        for (const k of readFields) if (k !== 'parent') prev[k] = before.fields?.[k] ?? null;
        const prevParent = (before.fields?.parent as { key?: string } | undefined)?.key ?? null;
        const changed = new Set((it.changes ?? []).map((ch) => ch.field));
        const lp = labelPlan(r, nowCur);
        const ops = [...lp.add.map((x) => ({ add: x })), ...lp.remove.map((x) => ({ remove: x }))];
        const fields = updateFields(r, plan, meta, parentKey, changed);
        await c.editIssue(l.jiraKey, fields, ops.length ? { labels: ops } : undefined);
        await c.setProperty(l.jiraKey, FORGE_PROPERTY, forgeProp(plan, r));
        const after: Values = { ...issueValues(nowCur.fields, meta.spField, ['summary', 'description', 'labels', 'parent', ...(spApplies(r, meta) ? ['story points'] : [])]) };
        if ('summary' in fields) after.summary = r.summary;
        if ('description' in fields) after.description = normaliseText(r.descriptionText);
        if ('parent' in fields) after.parent = parentKey ?? '';
        if (meta.spField && meta.spField in fields) after['story points'] = str(fields[meta.spField]);
        after.labels = lp.after.join(', ');
        undo.updated.push({ nodeId: r.nodeId, key: l.jiraKey, previous: prev, previousParentKey: prevParent, previousHash: l.pushedHash, previousJiraId: l.jiraId, wasLinked: true, summary: r.summary, after, spField: meta.spField });
        links.set(r.nodeId, { ...l, jiraId: l.jiraId ?? before.id, pushedHash: r.hash });
        saveLink(ctx.db, project.id, links.get(r.nodeId)!);
        updated++;
      } catch (e) {
        if (e instanceof JiraError && e.code === 'jira-auth') { fail(r.nodeId, e.message); throw e; }
        fail(r.nodeId, (e as Error).message);
      }
      persist();
    }

    // ---- skips: record recovered links that already match ----
    for (const it of dr.data.items.filter((i) => i.action === 'skip')) {
      skipped++;
      const r = rowBy.get(it.nodeId), l = links.get(it.nodeId);
      if (r && l && l.pushedHash !== r.hash && it.reason === 'Jira already matches the backlog.') {
        links.set(r.nodeId, { ...l, pushedHash: r.hash });
        saveLink(ctx.db, project.id, links.get(r.nodeId)!);
      }
    }

    // ---- tests ----
    if (testCreates.length) await pushTests(ctx, plan, testCreates, { c, meta, links, undo, fail, deps, notes, project: project.id, onCreated: () => { created++; persist(); } });
  } finally {
    persist();
  }
  return { id: pushId, dryRunId: dr.id, pushedAt: now, pushedBy: by, created, updated, failed, skipped, notes, conflicts };
}

/** Reads freshly created issues back with their forge property, so keys are matched by node, not by position. */
async function readBack(c: JiraClient, created: { id: string; key: string }[]): Promise<Map<string, { id: string; key: string }> | undefined> {
  if (!created.length) return new Map();
  try {
    const keys = created.map((i) => `"${i.key}"`).join(', ');
    const found = await c.searchAll(`key in (${keys})`, ['summary'], [FORGE_PROPERTY], 100, created.map((i) => Number(i.id)).filter((n) => Number.isFinite(n)));
    const out = new Map<string, { id: string; key: string }>();
    for (const i of found) {
      const nodeId = (i.properties?.[FORGE_PROPERTY] as { nodeId?: string } | undefined)?.nodeId;
      if (nodeId) out.set(nodeId, { id: i.id, key: i.key });
    }
    return out.size === created.length ? out : undefined;
  } catch (e) {
    if (e instanceof JiraError && e.code === 'jira-auth') throw e;
    return undefined;
  }
}

interface TestCtx {
  c: JiraClient; meta: SiteMeta; links: Map<string, LinkRow>; undo: UndoRecord; deps: JiraDeps; notes: string[]; project: string;
  fail: (nodeId: string, error: string) => void; onCreated: () => void;
}

async function pushTests(ctx: Ctx, plan: Plan, rows: PlannedRow[], t: TestCtx): Promise<void> {
  const m = plan.mapping;
  const record = (r: PlannedRow, key: string, id: string | undefined, target: 'jira' | 'zephyr') => {
    // The hash is stored only once the steps have landed (see setHash), so a failed step write is retried.
    t.links.set(r.nodeId, { nodeId: r.nodeId, jiraKey: key, jiraId: id });
    saveLink(ctx.db, t.project, t.links.get(r.nodeId)!);
    t.undo.created.push({ nodeId: r.nodeId, key, id, target, summary: r.summary, ...(target === 'jira' ? { after: createdValues(r, t.meta, undefined), spField: t.meta.spField } : {}) });
    t.onCreated();
  };
  const setHash = (r: PlannedRow) => {
    const l = t.links.get(r.nodeId);
    if (l) { l.pushedHash = r.hash; saveLink(ctx.db, t.project, l); }
  };
  if (m.testTarget === 'zephyr') {
    const token = ctx.repo.getSecret('zephyr_token');
    const z = t.deps.zephyr ?? (token ? new ZephyrCloud({ baseUrl: m.zephyrBaseUrl, token, fetchImpl: t.deps.fetchImpl, timeoutMs: t.deps.timeoutMs }) : undefined);
    if (!z) { for (const r of rows) t.fail(r.nodeId, 'No Zephyr Scale token is stored, so the test case was not created.'); return; }
    for (const r of rows) {
      try {
        const tc = await z.createTestCase({ projectKey: m.projectKey, name: r.summary.slice(0, 255), objective: r.descriptionText, precondition: (r.testPreconditions ?? []).join('\n') || undefined, labels: r.labels });
        record(r, tc.key, `zephyr:${tc.id}`, 'zephyr');
        try { if (r.steps?.length) await z.setSteps(tc.key, r.steps); setHash(r); }
        catch (e) { t.fail(r.nodeId, `${tc.key} was created but Zephyr Scale refused its steps: ${(e as Error).message}`); }
        const story = r.storyNodeId ? t.links.get(r.storyNodeId) : undefined;
        if (story?.jiraId && /^\d+$/.test(story.jiraId)) await z.linkIssue(tc.key, Number(story.jiraId));
        else if (r.storyNodeId) t.notes.push(`${tc.key} was not linked to ${r.storyNodeId} because the story has no Jira issue yet.`);
      } catch (e) { t.fail(r.nodeId, (e as Error).message); }
    }
    return;
  }
  let xray: XrayApi | undefined;
  if (m.testTarget === 'xray') {
    const id = ctx.repo.getSecret('xray_client_id'), secret = ctx.repo.getSecret('xray_client_secret');
    xray = t.deps.xray ?? (id && secret ? new XrayCloud({ baseUrl: m.xrayBaseUrl, clientId: id, clientSecret: secret, fetchImpl: t.deps.fetchImpl, timeoutMs: t.deps.timeoutMs }) : undefined);
    if (!xray) t.notes.push('The Xray client id and secret are not stored; Test issues are created with their steps in the description only.');
  }
  for (const r of rows) {
    try {
      const iss = await t.c.createIssue(payloadFor(r, plan, t.meta, undefined));
      record(r, iss.key, iss.id, 'jira');
      if (xray && r.steps?.length) {
        try { await xray.addSteps(iss.id, r.steps); setHash(r); }
        catch (e) { t.fail(r.nodeId, `${iss.key} was created but Xray refused its steps: ${(e as Error).message}`); }
      } else setHash(r);
      const story = r.storyNodeId ? t.links.get(r.storyNodeId) : undefined;
      if (story && t.meta.linkType) {
        // Story as inwardIssue, test as outwardIssue: the test "tests" the story (the outward description).
        try { await t.c.link(t.meta.linkType, story.jiraKey, iss.key); (t.undo.links ??= []).push({ type: t.meta.linkType, testNodeId: r.nodeId, testKey: iss.key, storyKey: story.jiraKey }); }
        catch (e) { t.notes.push(`${iss.key} was created but could not be linked to ${story.jiraKey}: ${(e as Error).message}`); }
      } else if (story && !t.meta.linkType) t.notes.push(`${iss.key} was not linked to ${story.jiraKey}: the site has neither a "${m.testLinkType}" nor a "Relates" link type.`);
    } catch (e) {
      if (e instanceof JiraError && e.code === 'jira-auth') { t.fail(r.nodeId, e.message); throw e; }
      t.fail(r.nodeId, (e as Error).message);
    }
  }
}

// ---------------------------------------------------------------- rollback
// Two steps, like the push: a preview that reads Jira and writes nothing, then the real rollback with
// the preview's confirmation token. An issue that changed in Jira after the push is skipped (and
// reported) unless the person chooses to force it.
export interface RollbackSkip { key: string; nodeId: string; fields: string[]; reason: string }
export interface RollbackDetail {
  pushId: string; deleted: string[]; restored: string[]; failed: { key: string; error: string }[]; notRemovable: string[]; rolledBack: boolean;
  /** Issues left alone because they changed in Jira after the push (or a child of theirs was kept). */
  skippedChanged: RollbackSkip[];
  /** Changed issues that no longer exist in Jira, so there was nothing to restore. */
  gone: string[];
  forced: boolean;
  /** Test-to-story links removed, as "TEST-KEY to STORY-KEY". */
  unlinked?: string[];
}
/** The rolled-back push in the shared JiraPushResult shape, plus what the rollback did. */
export type RollbackOut = JiraPushResult & { rollback: RollbackDetail };

export interface RollbackItem {
  nodeId: string; key: string; summary: string;
  /** delete: an issue this push created; restore: an issue it changed; not-removable: a Zephyr Scale case; gone: already deleted in Jira. */
  action: 'delete' | 'restore' | 'not-removable' | 'gone';
  /** For restore: each field as it is in Jira now and as it will be afterwards. */
  changes?: { field: string; from: string; to: string }[];
  /** Fields edited in Jira after the push. Not empty: skipped unless forced. */
  changedSincePush: string[];
  /** The push did not record the values it left, so a later edit cannot be detected. Treated as changed. */
  unverified?: boolean;
  /** Kept because a child issue is kept (deleting the parent would orphan it). */
  keptBecause?: string;
}
/** A test-to-story link the push made. remove: it goes; kept: its test is kept (changed since the push), so the link stays unless forced; gone: already removed in Jira. */
export interface RollbackLink { testKey: string; storyKey: string; type: string; action: 'remove' | 'kept' | 'gone' }
export interface RollbackPreview {
  id: string; projectId: string; pushId: string; pushedAt: string; pushedBy: string; createdAt: string; expiresAt: string; confirmToken: string; site: string;
  items: RollbackItem[];
  links: RollbackLink[];
  totals: { delete: number; restore: number; changed: number; notRemovable: number; gone: number; unlink: number };
  warnings: string[];
}
interface StoredRollback { kind: 'rollback'; pushId: string; undoHash: string; items: RollbackItem[] }

type PushRec = ReturnType<typeof listPushes<Record<string, unknown>, UndoRecord>>[number];

function latestPush(ctx: Ctx, projectId: string, pushId?: string): PushRec {
  // A push that wrote nothing (every item already matched) has nothing to undo, so it does not hide the
  // push before it: the most recent push that changed Jira is the one rolled back.
  const all = listPushes<Record<string, unknown>, UndoRecord>(ctx.db, projectId);
  if (!all.length) throw new ForgeJiraError('conflict', 'There is no push to roll back for this project.');
  const wrote = (p: PushRec) => p.undo.created?.length || p.undo.updated?.length || p.undo.links?.length;
  const last = all.find((p) => p.rolledBack || wrote(p)) ?? all[0];
  if (pushId && pushId !== last.id && !all.some((p) => p.id === pushId && !wrote(p) && !p.rolledBack && all.indexOf(p) < all.indexOf(last))) throw new ForgeJiraError('conflict', 'Only the most recent push can be rolled back, and this is not it.');
  if (last.rolledBack) throw new ForgeJiraError('conflict', 'The most recent push has already been rolled back. Only the most recent push can be undone.');
  return last;
}

function display(field: string, v: unknown): string {
  if (v === null || v === undefined) return '';
  if (field === 'description' || (typeof v === 'object' && (v as { type?: string }).type === 'doc')) return adfToText(v);
  if (Array.isArray(v)) return [...v].map(String).sort().join(', ');
  if (field === 'parent') return (v as { key?: string }).key ?? '';
  return typeof v === 'object' ? JSON.stringify(v) : String(v);
}

/** Reads every issue the push touched and works out what a rollback would do. Reads only. */
async function inspectPush(c: JiraClient, last: PushRec): Promise<RollbackItem[]> {
  const items: RollbackItem[] = [];
  const readOne = async (key: string, fields: string[]): Promise<IssueFields | undefined> => {
    try { return (await c.getIssue(key, [...new Set(fields)])).fields ?? {}; }
    catch (e) { if (e instanceof JiraError && e.code === 'jira-not-found') return undefined; throw e; }
  };
  const kept = new Set<string>();
  // Children first (creation order was parents first), so a kept child keeps its parent.
  for (const cr of [...last.undo.created].reverse()) {
    if (cr.target === 'zephyr') { items.push({ nodeId: cr.nodeId, key: cr.key, summary: cr.summary ?? '', action: 'not-removable', changedSincePush: [] }); continue; }
    const keys = cr.after ? Object.keys(cr.after) : ['summary'];
    const f = await readOne(cr.key, [...keys.map((k) => (k === 'story points' ? cr.spField ?? '' : k)).filter(Boolean), 'summary']);
    if (!f) { items.push({ nodeId: cr.nodeId, key: cr.key, summary: cr.summary ?? '', action: 'gone', changedSincePush: [] }); continue; }
    const summary = String(f.summary ?? cr.summary ?? '');
    const changed = cr.after ? changedKeys(cr.after, issueValues(f, cr.spField, keys)) : [];
    const child = [...last.undo.created].find((o) => kept.has(o.key) && o.after?.parent === cr.key);
    const item: RollbackItem = { nodeId: cr.nodeId, key: cr.key, summary, action: 'delete', changedSincePush: changed, ...(cr.after ? {} : { unverified: true }), ...(child ? { keptBecause: child.key } : {}) };
    if (changed.length || !cr.after || child) kept.add(cr.key);
    items.push(item);
  }
  for (const up of last.undo.updated) {
    const keys = up.after ? Object.keys(up.after) : [];
    const read = [...Object.keys(up.previous), 'parent', 'summary', ...keys.map((k) => (k === 'story points' ? up.spField ?? '' : k)).filter(Boolean)];
    const f = await readOne(up.key, read);
    if (!f) { items.push({ nodeId: up.nodeId, key: up.key, summary: up.summary ?? '', action: 'gone', changedSincePush: [] }); continue; }
    const changes: { field: string; from: string; to: string }[] = [];
    for (const [k, prev] of Object.entries(up.previous)) {
      const name = k === up.spField ? 'story points' : k;
      const from = display(k, f[k]), to = display(k, prev);
      if (from !== to) changes.push({ field: name, from, to });
    }
    const curParent = (f.parent as { key?: string } | undefined)?.key ?? '';
    if (curParent !== (up.previousParentKey ?? '')) changes.push({ field: 'parent', from: curParent, to: up.previousParentKey ?? '' });
    const changed = up.after ? changedKeys(up.after, issueValues(f, up.spField, keys)) : [];
    items.push({ nodeId: up.nodeId, key: up.key, summary: String(f.summary ?? up.summary ?? ''), action: 'restore', changes, changedSincePush: changed, ...(up.after ? {} : { unverified: true }) });
  }
  return items;
}

const held = (i: RollbackItem) => i.changedSincePush.length > 0 || !!i.unverified || !!i.keptBecause;

/** The links a push made, each with the id Jira has for it now (read from the test's issuelinks). Reads only. */
async function inspectLinks(c: JiraClient, last: PushRec, items: RollbackItem[]): Promise<(RollbackLink & { id?: string; undo: UndoLink })[]> {
  const byKey = new Map(items.map((i) => [i.key, i]));
  const out: (RollbackLink & { id?: string; undo: UndoLink })[] = [];
  for (const l of last.undo.links ?? []) {
    let found: { id: string } | undefined;
    try { found = (await c.issueLinks(l.testKey)).find((x) => x.type.toLowerCase() === l.type.toLowerCase() && x.otherKey === l.storyKey); }
    catch (e) { if (!(e instanceof JiraError && e.code === 'jira-not-found')) throw e; }
    // Kept only when both ends stay: the test was changed in Jira since the push, and the story is not
    // deleted by this rollback (deleting either issue removes the link in Jira anyway).
    const test = byKey.get(l.testKey), story = byKey.get(l.storyKey);
    const stays = (i: RollbackItem | undefined) => !i || (i.action !== 'gone' && (i.action !== 'delete' || held(i)));
    const action: RollbackLink['action'] = !found ? 'gone' : test && test.action !== 'gone' && held(test) && stays(story) ? 'kept' : 'remove';
    out.push({ testKey: l.testKey, storyKey: l.storyKey, type: l.type, action, id: found?.id, undo: l });
  }
  return out;
}

export async function rollbackPreview(ctx: Ctx, projectId: string, by: string, deps: JiraDeps = {}, pushId?: string): Promise<RollbackPreview> {
  ensureTables(ctx.db);
  const project = ctx.repo.getProject(projectId);
  if (!project) throw new ForgeJiraError('not-found', 'The project was not found.');
  const last = latestPush(ctx, project.id, pushId);
  const c = client(ctx, deps);
  const items = await inspectPush(c, last);
  const links = (await inspectLinks(c, last, items)).map(({ id: _id, undo: _u, ...l }) => l);
  const createdAt = nowIso(deps);
  const warnings: string[] = [];
  const changed = items.filter(held);
  if (changed.length) warnings.push(`${changed.length} ${changed.length === 1 ? 'issue was' : 'issues were'} changed in Jira after the push (or cannot be checked). ${changed.length === 1 ? 'It is' : 'They are'} left alone unless you choose to roll back anyway.`);
  if (items.some((i) => i.action === 'not-removable')) warnings.push('Zephyr Scale test cases cannot be deleted through its API; they are listed so you can archive them in Zephyr Scale.');
  const rec = {
    id: randomUUID(), projectId: project.id, createdAt, createdBy: by,
    expiresAt: new Date(Date.parse(createdAt) + ROLLBACK_TTL_MS).toISOString(),
    planHash: ROLLBACK_MARK + last.id, confirmToken: randomBytes(18).toString('base64url'),
    data: { kind: 'rollback', pushId: last.id, undoHash: sha(JSON.stringify(last.undo)), items } satisfies StoredRollback,
  };
  saveDryRun(ctx.db, rec);
  return {
    id: rec.id, projectId: project.id, pushId: last.id, pushedAt: last.pushedAt, pushedBy: last.pushedBy, createdAt, expiresAt: rec.expiresAt, confirmToken: rec.confirmToken, site: c.baseUrl,
    items, links,
    totals: {
      unlink: links.filter((l) => l.action === 'remove').length,
      delete: items.filter((i) => i.action === 'delete').length, restore: items.filter((i) => i.action === 'restore').length,
      changed: changed.length, notRemovable: items.filter((i) => i.action === 'not-removable').length, gone: items.filter((i) => i.action === 'gone').length,
    },
    warnings,
  };
}

export async function rollback(ctx: Ctx, projectId: string, body: { rollbackId?: string; confirmToken?: string; force?: boolean }, by: string, deps: JiraDeps = {}): Promise<RollbackOut> {
  ensureTables(ctx.db);
  const project = ctx.repo.getProject(projectId);
  if (!project) throw new ForgeJiraError('not-found', 'The project was not found.');
  if (!body?.rollbackId || !body?.confirmToken) throw new ForgeJiraError('invalid', 'A rollback needs the preview id and its confirmation token. Preview the rollback first.');
  const rec = getDryRun<StoredRollback>(ctx.db, body.rollbackId);
  if (!rec || rec.projectId !== project.id || !rec.planHash.startsWith(ROLLBACK_MARK) || rec.data?.kind !== 'rollback') throw new ForgeJiraError('not-found', 'That rollback preview was not found for this project. Preview the rollback again.');
  if (!sameToken(body.confirmToken, rec.confirmToken)) throw new ForgeJiraError('forbidden', 'The confirmation token does not match this rollback preview. Nothing was changed in Jira.');
  const now = nowIso(deps);
  if (Date.parse(now) > Date.parse(rec.expiresAt)) throw new ForgeJiraError('conflict', 'This rollback preview is more than 10 minutes old and has expired. Preview the rollback again, check it, then confirm.');
  if (rec.usedAt) throw new ForgeJiraError('conflict', 'This rollback preview has already been used. Preview the rollback again.');
  const last = latestPush(ctx, project.id, rec.data.pushId);
  if (sha(JSON.stringify(last.undo)) !== rec.data.undoHash) throw new ForgeJiraError('conflict', 'The push changed after this preview, so the preview no longer shows what would happen. Preview the rollback again.');
  if (!claimDryRun(ctx.db, rec.id, now)) throw new ForgeJiraError('conflict', 'This rollback preview has already been used. Preview the rollback again.');

  const force = body.force === true;
  const c = client(ctx, deps);
  const out: RollbackDetail = { pushId: last.id, deleted: [], restored: [], failed: [], notRemovable: [], rolledBack: false, skippedChanged: [], gone: [], forced: force, unlinked: [] };
  // Read again now: an edit made after the preview still counts.
  const items = await inspectPush(c, last);
  const byKey = new Map(items.map((i) => [i.key, i]));
  // Links first, so they are removed explicitly even when their test is kept or its delete fails.
  const linksLeft: UndoLink[] = [];
  let fatal = false;
  let fatalErr: unknown;
  for (const l of await inspectLinks(c, last, items)) {
    if (fatal) { linksLeft.push(l.undo); continue; }
    const name = `${l.testKey} to ${l.storyKey}`;
    if (l.action === 'gone') { out.unlinked!.push(name); continue; }
    if (l.action === 'kept' && !force) { linksLeft.push(l.undo); continue; }
    try { await c.deleteLink(l.id!); out.unlinked!.push(name); }
    catch (e) {
      if (e instanceof JiraError && e.code === 'jira-not-found') { out.unlinked!.push(name); continue; }
      out.failed.push({ key: name, error: c.scrub((e as Error).message) });
      linksLeft.push(l.undo);
      if (e instanceof JiraError && (e.code === 'jira-auth' || e.code === 'jira-unreachable')) { fatal = true; fatalErr = e; }
    }
  }
  const skip = (i: RollbackItem) => out.skippedChanged.push({ key: i.key, nodeId: i.nodeId, fields: i.changedSincePush, reason: i.keptBecause && !i.changedSincePush.length && !i.unverified
    ? `Kept because ${i.keptBecause}, created under it, was kept.`
    : i.unverified ? 'This push did not record what it wrote, so a later edit in Jira cannot be ruled out.'
      : `Changed in Jira after the push: ${listWords(i.changedSincePush)}.` });
  const keptNow = new Set<string>();
  for (const cr of fatal ? [] : [...last.undo.created].reverse()) {
    const i = byKey.get(cr.key);
    if (cr.target === 'zephyr') { out.notRemovable.push(cr.key); removeLink(ctx.db, project.id, cr.nodeId); continue; }
    if (!i || i.action === 'gone') { out.deleted.push(cr.key); removeLink(ctx.db, project.id, cr.nodeId); continue; }
    const childKept = [...last.undo.created].find((o) => keptNow.has(o.key) && o.after?.parent === cr.key);
    if ((!force && held(i)) || childKept) { skip(childKept ? { ...i, keptBecause: childKept.key } : i); keptNow.add(cr.key); continue; }
    try {
      await c.deleteIssue(cr.key);
      out.deleted.push(cr.key);
      removeLink(ctx.db, project.id, cr.nodeId);
    } catch (e) {
      if (e instanceof JiraError && e.code === 'jira-not-found') { out.deleted.push(cr.key); removeLink(ctx.db, project.id, cr.nodeId); continue; }
      out.failed.push({ key: cr.key, error: c.scrub((e as Error).message) });
      keptNow.add(cr.key);
      if (e instanceof JiraError && (e.code === 'jira-auth' || e.code === 'jira-unreachable')) { fatal = true; fatalErr = e; break; }
    }
  }
  if (fatal && !out.deleted.length && !out.unlinked!.length) {
    // Nothing happened at all: report the outage or credentials problem the same way every other Jira call does.
    throw fatalErr;
  }
  // Restore previous values of updated issues.
  for (const up of fatal ? [] : last.undo.updated) {
    const i = byKey.get(up.key);
    if (!i || i.action === 'gone') { out.gone.push(up.key); continue; }
    if (!force && held(i)) { skip(i); continue; }
    try {
      const fields: IssueFields = { ...up.previous };
      const req: { fields: IssueFields; update?: unknown } = { fields };
      if (up.previousParentKey) fields.parent = { key: up.previousParentKey };
      else req.update = { parent: [{ set: { none: true } }] };
      await c.request('PUT', `/rest/api/3/issue/${encodeURIComponent(up.key)}`, req, { notifyUsers: false });
      out.restored.push(up.key);
      if (up.wasLinked) saveLink(ctx.db, project.id, { nodeId: up.nodeId, jiraKey: up.key, jiraId: up.previousJiraId, pushedHash: up.previousHash });
    } catch (e) {
      out.failed.push({ key: up.key, error: c.scrub((e as Error).message) });
    }
  }
  out.rolledBack = out.failed.length === 0 && out.skippedChanged.length === 0;
  const data = { ...(last.data as Record<string, unknown>), rollback: { at: now, by, ...out } };
  // Keep whatever was not undone, so a second attempt (after a new preview) can finish the job.
  const done = new Set([...out.deleted, ...out.restored, ...out.gone]);
  savePush(ctx.db, { ...last, data, rolledBack: out.rolledBack, undo: out.rolledBack ? last.undo : {
    created: last.undo.created.filter((cr) => cr.target !== 'zephyr' && !done.has(cr.key)),
    updated: last.undo.updated.filter((u) => !done.has(u.key)),
    links: linksLeft,
  } });
  const d = last.data as { created?: number; updated?: number; failed?: { nodeId: string; error: string }[] };
  return { id: last.id, dryRunId: last.dryRunId, pushedAt: last.pushedAt, pushedBy: last.pushedBy, created: d.created ?? 0, updated: d.updated ?? 0, failed: d.failed ?? [], rolledBack: out.rolledBack, rollback: out };
}

export function listPushResults(ctx: Ctx, projectId: string): (JiraPushResult & { skipped?: number; notes?: string[]; rollback?: unknown })[] {
  return listPushes<{ created: number; updated: number; failed: { nodeId: string; error: string }[]; skipped?: number; notes?: string[]; rollback?: unknown }, UndoRecord>(ctx.db, projectId).map((p) => ({
    id: p.id, dryRunId: p.dryRunId, pushedAt: p.pushedAt, pushedBy: p.pushedBy,
    created: p.data.created ?? 0, updated: p.data.updated ?? 0, failed: p.data.failed ?? [], skipped: p.data.skipped, notes: p.data.notes,
    rolledBack: p.rolledBack, rollback: p.data.rollback,
  }));
}

export { getSite };
