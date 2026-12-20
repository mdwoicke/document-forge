// Jira mapping: defaults merged with what the project saved, plus the site-level settings.
// JiraMapping in shared/types.ts has no site, email or layout options, so the extra options live
// here as a local extension stored in the same project.settings.jira object (contract gap).
import type { JiraMapping, Project } from '../../../shared/types.ts';
import type { Ctx } from '../context.ts';

export interface JiraOptions {
  /** Parent epic (l0) is not emitted; it becomes a label on its epics. Default true. */
  flattenParentEpic: boolean;
  /** Include test cases in the CSV/Excel export and in the push. Default true. */
  includeTests: boolean;
  /** Preferred link type name between a test and its story ("Tests"); "Relates" is the fallback. */
  testLinkType: string;
  /** Xray Cloud and Zephyr Scale base URLs (configurable for region and for the local fake). */
  xrayBaseUrl: string;
  zephyrBaseUrl: string;
}
export type FullMapping = JiraMapping & JiraOptions;

export const DEFAULT_ISSUE_TYPES: JiraMapping['issueTypes'] = {
  l0: '',            // only emitted if configured (for example "Initiative") and flattenParentEpic is false
  l1: 'Epic',
  l2: '',            // no Feature type by default: features become Story-level rows labelled "feature"
  l3: 'Story',
  l4: 'Sub-task',
  test: 'Test',
};

export function defaultMapping(project: Project): FullMapping {
  return {
    projectKey: project.key.toUpperCase(),
    issueTypes: { ...DEFAULT_ISSUE_TYPES },
    fields: {},
    testTarget: 'issue-type',
    labels: [],
    flattenParentEpic: true,
    includeTests: true,
    testLinkType: 'Tests',
    xrayBaseUrl: 'https://xray.cloud.getxray.app',
    zephyrBaseUrl: 'https://api.zephyrscale.smartbear.com/v2',
  };
}

export function getMapping(project: Project): FullMapping {
  const d = defaultMapping(project);
  const saved = (project.settings?.jira ?? {}) as Partial<FullMapping>;
  return {
    ...d,
    ...saved,
    projectKey: (saved.projectKey || d.projectKey).toUpperCase(),
    issueTypes: { ...d.issueTypes, ...(saved.issueTypes ?? {}) },
    fields: { ...d.fields, ...(saved.fields ?? {}) },
    labels: Array.isArray(saved.labels) ? saved.labels : d.labels,
  };
}

export interface SiteSettings { site: string; email: string }

export function getSite(ctx: Ctx): SiteSettings {
  return { site: normaliseSite(ctx.repo.getSetting<string>('jira.site', '')), email: ctx.repo.getSetting<string>('jira.email', '') };
}

/** Accepts "acme.atlassian.net", "https://acme.atlassian.net/" or a local fake URL. */
export function normaliseSite(s: string): string {
  const t = (s ?? '').trim().replace(/\/+$/, '');
  if (!t) return '';
  return /^https?:\/\//i.test(t) ? t : `https://${t}`;
}

/** Jira labels cannot contain spaces. */
export function slugLabel(s: string): string {
  return s.trim().replace(/\s+/g, '-').replace(/[^A-Za-z0-9_.:-]/g, '').slice(0, 255);
}

export function forgeLabel(m: FullMapping): string { return `forge-${m.projectKey}`; }

/** Plain http is only allowed for a site on this computer (the bundled fake Jira). */
export function isLocalHost(host: string): boolean {
  const h = host.toLowerCase();
  return h === 'localhost' || h === '127.0.0.1' || h === '[::1]' || h === '::1';
}

/** A message when the site would send the API token unencrypted (plain http to another computer), else undefined. */
export function insecureSiteMessage(site: string): string | undefined {
  const t = normaliseSite(site);
  if (!/^http:\/\//i.test(t)) return undefined;
  let host = '';
  try { host = new URL(t).hostname; } catch { return 'The site address is not a valid web address.'; }
  if (isLocalHost(host)) return undefined;
  return `The site ${t} uses plain http, so the Jira API token would travel unencrypted. Use https:// (Jira Cloud sites are https://your-team.atlassian.net). Plain http is only allowed for localhost, 127.0.0.1 or [::1], such as the bundled fake Jira.`;
}
