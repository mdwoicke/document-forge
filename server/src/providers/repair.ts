// Shared validate-then-repair loop used by the live adapters.
import type { z } from 'zod';
import { ProviderUnavailable } from './types.ts';
import { parseModelOutput, repairNote } from './schema.ts';

export interface Usage { inputTokens: number; outputTokens: number; cachedTokens: number }
export interface AttemptResult { value?: unknown; parseError?: string; usage: Usage; model?: string }

export const addUsage = (a: Usage, b: Usage): Usage => ({
  inputTokens: a.inputTokens + b.inputTokens,
  outputTokens: a.outputTokens + b.outputTokens,
  cachedTokens: a.cachedTokens + b.cachedTokens,
});

/** Call once; if the reply fails validation, call again with the problems appended; then give up. */
export async function completeWithRepair<T>(
  schema: z.ZodType<T>, user: string, label: string,
  call: (user: string) => Promise<AttemptResult>,
): Promise<{ output: T; usage: Usage; model?: string }> {
  let usage: Usage = { inputTokens: 0, outputTokens: 0, cachedTokens: 0 };
  let issues: string[] = [];
  let model: string | undefined;
  for (let attempt = 0; attempt < 2; attempt++) {
    const r = await call(attempt === 0 ? user : user + repairNote(issues));
    usage = addUsage(usage, r.usage);
    model = r.model ?? model;
    if (r.parseError !== undefined) { issues = [`The reply was not valid JSON: ${r.parseError}`]; continue; }
    const parsed = parseModelOutput(schema, r.value);
    if (parsed.success) return { output: parsed.data, usage, model };
    issues = parsed.issues;
  }
  throw new ProviderUnavailable(
    `${label} returned output that does not match the structure this step needs, even after one correction. Problems: ${issues.slice(0, 5).join('; ')}`,
    { issues },
  );
}
