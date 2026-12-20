// zod -> JSON Schema for vendor strict modes, plus the matching null-stripping post-processor.
//
// OpenAI strict mode and Anthropic structured output both want every object property listed in
// `required` and `additionalProperties: false`. An optional field therefore becomes a required field
// that may be null, and `nullsToUndefined` turns those nulls back into missing keys before the zod
// schema validates the reply. Adapters validate with `parseModelOutput`, which tries the raw value
// first so schemas that use `.nullable()` on purpose keep their nulls.
import { z } from 'zod';

type Json = Record<string, unknown>;

const isObj = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Plain JSON Schema for a zod schema (input side, so defaults read as optional). */
export function toJsonSchema(schema: z.ZodType): Json {
  return z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any' }) as Json;
}

/** JSON Schema acceptable to both vendors' strict modes. */
export function toStrictJsonSchema(schema: z.ZodType): Json {
  const out = strictify(structuredClone(toJsonSchema(schema)));
  delete out.$schema;
  return out;
}

function isNullable(s: Json): boolean {
  if (s.type === 'null') return true;
  if (Array.isArray(s.type) && s.type.includes('null')) return true;
  const alts = (s.anyOf ?? s.oneOf) as unknown;
  return Array.isArray(alts) && alts.some((a) => isObj(a) && isNullable(a));
}

function makeNullable(s: Json): Json {
  if (isNullable(s)) return s;
  if (Object.keys(s).length === 0) return s; // "any" already accepts null
  const { description, ...rest } = s;
  const wrapped: Json = { anyOf: [rest, { type: 'null' }] };
  if (description !== undefined) wrapped.description = description;
  return wrapped;
}

function strictify(s: Json): Json {
  delete s.default; // strict modes reject it; the zod schema applies the default after nulls are stripped
  for (const key of ['$defs', 'definitions'] as const) {
    if (isObj(s[key])) for (const [k, v] of Object.entries(s[key] as Json)) if (isObj(v)) (s[key] as Json)[k] = strictify(v);
  }
  for (const key of ['anyOf', 'oneOf', 'allOf', 'prefixItems'] as const) {
    if (Array.isArray(s[key])) s[key] = (s[key] as unknown[]).map((v) => (isObj(v) ? strictify(v) : v));
  }
  if (isObj(s.items)) s.items = strictify(s.items);
  if (isObj(s.not)) s.not = strictify(s.not);
  if (isObj(s.properties)) {
    const props = s.properties as Json;
    const required = new Set(Array.isArray(s.required) ? (s.required as string[]) : []);
    for (const [k, v] of Object.entries(props)) {
      if (!isObj(v)) continue;
      const strict = strictify(v);
      props[k] = required.has(k) ? strict : makeNullable(strict);
    }
    s.required = Object.keys(props);
    s.additionalProperties = false;
  } else if (s.type === 'object' && s.additionalProperties === undefined) {
    s.properties = {};
    s.required = [];
    s.additionalProperties = false;
  } else if (isObj(s.additionalProperties)) {
    // A record (free-form keys) cannot be expressed in strict mode; keep it and let the vendor decide.
    s.additionalProperties = strictify(s.additionalProperties);
  }
  return s;
}

// ---------- nulls back to undefined ----------

interface ZodDefLike { type?: string; shape?: Record<string, z.ZodType>; element?: z.ZodType; innerType?: z.ZodType; in?: z.ZodType; options?: z.ZodType[]; valueType?: z.ZodType; getter?: () => z.ZodType; items?: z.ZodType[] }
const defOf = (s: z.ZodType): ZodDefLike => ((s as unknown as { _zod?: { def?: ZodDefLike } })._zod?.def ?? {});

/**
 * Remove nulls the model sent for optional fields. With a zod schema the walk follows it and only drops a
 * null where the field accepts undefined but not null; without one it drops every null object property.
 */
export function nullsToUndefined<T = unknown>(value: T, schema?: z.ZodType): T {
  return (schema ? walk(value, schema) : stripAll(value)) as T;
}

function stripAll(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(stripAll);
  if (!isObj(v)) return v;
  const out: Json = {};
  for (const [k, x] of Object.entries(v)) if (x !== null) out[k] = stripAll(x);
  return out;
}

function unwrap(s: z.ZodType): z.ZodType {
  let cur = s;
  for (let i = 0; i < 20; i++) {
    const d = defOf(cur);
    if (d.innerType && ['optional', 'nullable', 'default', 'prefault', 'readonly', 'nonoptional', 'catch'].includes(d.type ?? '')) cur = d.innerType;
    else if (d.type === 'pipe' && d.in) cur = d.in;
    else if (d.type === 'lazy' && d.getter) cur = d.getter();
    else break;
  }
  return cur;
}

function walk(v: unknown, schema: z.ZodType): unknown {
  if (v === null || v === undefined) return v;
  const s = unwrap(schema);
  const d = defOf(s);
  if (d.type === 'object' && d.shape && isObj(v)) {
    const out: Json = {};
    for (const [k, x] of Object.entries(v)) {
      const field = d.shape[k];
      if (x === null && field && !field.safeParse(null).success && field.safeParse(undefined).success) continue;
      out[k] = field ? walk(x, field) : x;
    }
    return out;
  }
  if (d.type === 'array' && d.element && Array.isArray(v)) return v.map((x) => walk(x, d.element!));
  if (d.type === 'tuple' && d.items && Array.isArray(v)) return v.map((x, i) => (d.items![i] ? walk(x, d.items![i]) : x));
  if (d.type === 'record' && d.valueType && isObj(v)) {
    const out: Json = {};
    for (const [k, x] of Object.entries(v)) out[k] = walk(x, d.valueType);
    return out;
  }
  if (d.type === 'union' && d.options) {
    for (const opt of d.options) {
      const cand = walk(v, opt);
      if (opt.safeParse(cand).success) return cand;
    }
  }
  return v;
}

/** Validate a model reply: the raw value first, then with optional-field nulls removed. */
export function parseModelOutput<T>(schema: z.ZodType<T>, raw: unknown): { success: true; data: T } | { success: false; issues: string[] } {
  const first = schema.safeParse(raw);
  if (first.success) return { success: true, data: first.data };
  const second = schema.safeParse(nullsToUndefined(raw, schema));
  if (second.success) return { success: true, data: second.data };
  return { success: false, issues: formatIssues(second.error.issues) };
}

export function formatIssues(issues: readonly { path: readonly PropertyKey[]; message: string }[]): string[] {
  return issues.slice(0, 30).map((i) => `${i.path.length ? i.path.map(String).join('.') : '(root)'}: ${i.message}`);
}

/** Find the JSON object in a model reply that may carry a code fence or leading prose. */
export function extractJsonObject(text: string): unknown {
  const trimmed = text.trim();
  try { return JSON.parse(trimmed); } catch { /* fall through */ }
  const fence = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed);
  if (fence) { try { return JSON.parse(fence[1].trim()); } catch { /* fall through */ } }
  // String-aware brace scan from each '{' until a balanced object parses.
  for (let start = trimmed.indexOf('{'); start >= 0; start = trimmed.indexOf('{', start + 1)) {
    let depth = 0, inStr = false, esc = false;
    for (let i = start; i < trimmed.length; i++) {
      const c = trimmed[i];
      if (inStr) {
        if (esc) esc = false; else if (c === '\\') esc = true; else if (c === '"') inStr = false;
        continue;
      }
      if (c === '"') inStr = true;
      else if (c === '{') depth++;
      else if (c === '}' && --depth === 0) {
        try { return JSON.parse(trimmed.slice(start, i + 1)); } catch { break; }
      }
    }
  }
  throw new SyntaxError('The reply did not contain a JSON object.');
}

/** Text appended to the user message for the one repair retry. */
export function repairNote(issues: string[]): string {
  return `\n\nYour previous reply did not match the required JSON schema. Fix these problems and reply again with one JSON object only:\n${issues.map((i) => `- ${i}`).join('\n')}`;
}
