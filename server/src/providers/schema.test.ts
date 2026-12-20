import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { extractJsonObject, nullsToUndefined, parseModelOutput, toStrictJsonSchema } from './schema.ts';

const Item = z.object({
  title: z.string(),
  note: z.string().optional(),
  owner: z.string().nullable(),
  tags: z.array(z.object({ name: z.string(), weight: z.number().optional() })),
  level: z.enum(['low', 'high']).default('low'),
});

describe('toStrictJsonSchema', () => {
  it('requires every property, forbids extras and makes optional fields nullable', () => {
    const s = toStrictJsonSchema(Item) as any;
    expect(s.$schema).toBeUndefined();
    expect(s.additionalProperties).toBe(false);
    expect(s.required.sort()).toEqual(['level', 'note', 'owner', 'tags', 'title']);
    expect(s.properties.title).toEqual({ type: 'string' });
    expect(s.properties.note.anyOf).toEqual([{ type: 'string' }, { type: 'null' }]);
    // already nullable: not wrapped twice
    expect(JSON.stringify(s.properties.owner).match(/"null"/g)).toHaveLength(1);
    const tag = s.properties.tags.items;
    expect(tag.additionalProperties).toBe(false);
    expect(tag.required).toEqual(['name', 'weight']);
    expect(tag.properties.weight.anyOf[1]).toEqual({ type: 'null' });
    expect(JSON.stringify(s)).not.toContain('"default"');
    expect(s.properties.level.anyOf[0].enum).toEqual(['low', 'high']);
  });

  it('handles nested objects in unions and definitions', () => {
    const s = toStrictJsonSchema(z.object({ v: z.union([z.object({ a: z.string().optional() }), z.number()]) })) as any;
    const obj = s.properties.v.anyOf.find((x: any) => x.type === 'object');
    expect(obj.required).toEqual(['a']);
    expect(obj.additionalProperties).toBe(false);
  });
});

describe('nullsToUndefined and parseModelOutput', () => {
  it('drops nulls only where the field is optional and not nullable', () => {
    const raw = { title: 'T', note: null, owner: null, tags: [{ name: 'x', weight: null }], level: null };
    const cleaned = nullsToUndefined(raw, Item) as any;
    expect('note' in cleaned).toBe(false);
    expect(cleaned.owner).toBeNull();
    expect('weight' in cleaned.tags[0]).toBe(false);
    const parsed = parseModelOutput(Item, raw);
    expect(parsed.success).toBe(true);
    if (parsed.success) expect(parsed.data).toEqual({ title: 'T', owner: null, tags: [{ name: 'x' }], level: 'low' });
  });

  it('strips every null without a schema', () => {
    expect(nullsToUndefined({ a: null, b: [{ c: null, d: 1 }] })).toEqual({ b: [{ d: 1 }] });
  });

  it('reports readable issues when the value cannot be repaired', () => {
    const r = parseModelOutput(Item, { title: 3, owner: null, tags: [] });
    expect(r.success).toBe(false);
    if (!r.success) expect(r.issues[0]).toMatch(/^title: /);
  });
});

describe('extractJsonObject', () => {
  it('reads plain JSON, a fenced block and JSON after prose', () => {
    expect(extractJsonObject('{"a":1}')).toEqual({ a: 1 });
    expect(extractJsonObject('Here you go:\n```json\n{"a": 2}\n```\nDone.')).toEqual({ a: 2 });
    expect(extractJsonObject('Sure. {"a": {"b": [1, 2]}} trailing words')).toEqual({ a: { b: [1, 2] } });
  });
  it('is not fooled by braces inside strings', () => {
    expect(extractJsonObject('Result: {"text": "a } brace and a { brace", "n": 1} end')).toEqual({ text: 'a } brace and a { brace', n: 1 });
    expect(extractJsonObject('x {"q": "say \\"}\\" now"} y')).toEqual({ q: 'say "}" now' });
  });
  it('throws when there is no object', () => {
    expect(() => extractJsonObject('no json here')).toThrow(/did not contain a JSON object/);
  });
});
