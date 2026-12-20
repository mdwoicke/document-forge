// GET|PUT /api/settings/provider. Secrets are never read or written here; only their presence is reported.
import type { Express } from 'express';
import { z } from 'zod';
import type { Ctx } from '../context.ts';
import { ADMIN } from '../context.ts';
import type { ProviderHub } from './types.ts';
import { CLAUDE_DEFAULT_CLI_MODEL, CLAUDE_DEFAULT_MODEL, CLAUDE_DEFAULT_TIMEOUT_MS, CLI_MODEL_PATTERN } from './claude.ts';
import { OPENAI_DEFAULT_API_VERSION, OPENAI_DEFAULT_TIMEOUT_MS, openAiSettings } from './openai.ts';
import { formatIssues } from './schema.ts';

const timeout = z.number().int().min(10_000, 'The timeout must be at least 10 seconds.').max(60 * 60 * 1000, 'The timeout can be at most one hour.');

export const providerSettingsSchema = z.strictObject({
  active: z.enum(['claude', 'openai-compatible', 'mock']).optional(),
  /** Live providers serve an exact recorded match before calling the model (re-recording runs). */
  reuseRecordings: z.boolean().optional(),
  claude: z.strictObject({
    transport: z.enum(['auto', 'api', 'cli']).optional(),
    model: z.string().trim().regex(/^[A-Za-z0-9._:\-[\]]{1,120}$/, 'The model name may contain only letters, digits, dots, dashes, colons and brackets.').optional(),
    cliModel: z.string().trim().regex(CLI_MODEL_PATTERN, 'The CLI model name may contain only letters, digits, dots, dashes, colons and brackets.').optional(),
    timeoutMs: timeout.optional(),
  }).optional(),
  openai: z.strictObject({
    baseUrl: z.union([z.literal(''), z.string().trim().url('The base URL must be a full http or https address.').refine((u) => /^https?:\/\//i.test(u), 'The base URL must start with http:// or https://.')]).optional(),
    model: z.string().trim().max(120).optional(),
    azure: z.boolean().optional(),
    apiVersion: z.string().trim().regex(/^[A-Za-z0-9.-]{1,40}$/, 'The API version looks like 2024-10-21.').optional(),
    deployment: z.string().trim().regex(/^[A-Za-z0-9._-]{0,64}$/, 'The deployment name may contain only letters, digits, dots, dashes and underscores.').optional(),
    timeoutMs: timeout.optional(),
  }).optional(),
});
export type ProviderSettingsPatch = z.infer<typeof providerSettingsSchema>;

export function readProviderSettings(ctx: Ctx) {
  const g = <T>(k: string, d: T) => ctx.repo.getSetting<T>(k, d);
  const o = openAiSettings(ctx);
  return {
    active: g<string>('provider.active', 'mock'),
    reuseRecordings: g<boolean>('provider.reuseRecordings', false),
    claude: {
      transport: g<string>('provider.claude.transport', 'cli'),
      model: g<string>('provider.claude.model', CLAUDE_DEFAULT_MODEL),
      cliModel: g<string>('provider.claude.cliModel', CLAUDE_DEFAULT_CLI_MODEL),
      timeoutMs: g<number>('provider.claude.timeoutMs', CLAUDE_DEFAULT_TIMEOUT_MS),
    },
    openai: {
      baseUrl: o.baseUrl, model: o.model, azure: o.azure,
      apiVersion: o.apiVersion || OPENAI_DEFAULT_API_VERSION, deployment: o.deployment,
      timeoutMs: o.timeoutMs || OPENAI_DEFAULT_TIMEOUT_MS,
    },
  };
}

async function payload(ctx: Ctx, hub: ProviderHub) {
  const settings = readProviderSettings(ctx);
  return {
    active: settings.active,
    statuses: await hub.statuses(),
    settings,
    secrets: { anthropic_api_key: ctx.repo.hasSecret('anthropic_api_key'), openai_api_key: ctx.repo.hasSecret('openai_api_key') },
  };
}

export function providerRoutes(app: Express, ctx: Ctx, hub: ProviderHub): void {
  app.get('/api/settings/provider', ctx.requireRole(), ctx.h(async (_req, res) => {
    res.json(await payload(ctx, hub));
  }));

  app.put('/api/settings/provider', ctx.requireRole(...ADMIN), ctx.h(async (req, res) => {
    const parsed = providerSettingsSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      const issues = formatIssues(parsed.error.issues);
      return ctx.fail(res, 'invalid', `The provider settings were not saved. ${issues.join(' ')}`, { issues });
    }
    const p = parsed.data;
    const changed: string[] = [];
    const set = (key: string, v: unknown) => { if (v !== undefined) { ctx.repo.setSetting(key, v); changed.push(key); } };
    set('provider.active', p.active);
    set('provider.reuseRecordings', p.reuseRecordings);
    for (const [k, v] of Object.entries(p.claude ?? {})) set(`provider.claude.${k}`, v);
    for (const [k, v] of Object.entries(p.openai ?? {})) set(`provider.openai.${k}`, k === 'baseUrl' ? String(v).replace(/\/+$/, '') : v);
    if (changed.length) {
      const user = ctx.user(req);
      ctx.repo.audit({ userId: user.id, userName: user.displayName, action: 'settings.provider', detail: `Changed ${changed.join(', ')}` });
    }
    res.json(await payload(ctx, hub));
  }));
}
