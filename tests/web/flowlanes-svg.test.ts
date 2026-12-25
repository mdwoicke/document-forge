// The lane drawing as SVG: the structure pins and the minimap rely on, and proof that flow text (which comes from
// uploaded documents) can only ever be text in it.
import { XMLParser, XMLValidator } from 'fast-xml-parser';
import { describe, expect, it } from 'vitest';
import type { FlowStep } from '../../shared/types.ts';
import { shapeMatches } from '../../web/src/screens/design/pins-logic.ts';
import { layoutLanes, type LaneLayout } from '../../shared/flowlanes.ts';
import { LIGHT_PALETTE, SCREEN_PALETTE, lanesSvg, xmlText, type LaneSvgOptions } from '../../shared/flowlanes-svg.ts';

const step = (id: string, lane: string, label: string, next: FlowStep['next'] = [], kind: FlowStep['kind'] = 'step', change: FlowStep['change'] = 'unchanged'): FlowStep => ({ id, lane, laneType: 'people', label, kind, change, next });
const lay = (steps: FlowStep[]): LaneLayout => { const l = layoutLanes({ description: '', state: 'future', steps }); if (!l.ok) throw new Error(l.reason); return l; };
const opts: LaneSvgOptions = { palette: LIGHT_PALETTE, idPrefix: 't1' };

interface El { name: string; at: Record<string, string>; kids: El[]; text: string }
const unescape = (s: string) => s.replace(/&(lt|gt|quot|#39|amp);/g, (_m, e: string) => ({ lt: '<', gt: '>', quot: '"', '#39': "'", amp: '&' })[e]!);
/** Parses the SVG as XML (failing the test if it is not) into a plain tree; `text` is all the words inside. */
function parse(svg: string): El {
  expect(XMLValidator.validate(svg)).toBe(true);
  const raw = new XMLParser({ preserveOrder: true, ignoreAttributes: false, attributeNamePrefix: '', trimValues: false, parseTagValue: false, parseAttributeValue: false, processEntities: false }).parse(svg) as Record<string, unknown>[];
  const read = (n: Record<string, unknown>): El => {
    const name = Object.keys(n).find((k) => k !== ':@')!;
    if (name === '#text') return { name, at: {}, kids: [], text: unescape(String(n[name])) };
    const kids = (n[name] as Record<string, unknown>[]).map(read);
    return { name, at: (n[':@'] ?? {}) as Record<string, string>, kids, text: kids.map((k) => k.text).join('') };
  };
  return read(raw[0]);
}
const all = (e: El): El[] => [e, ...e.kids.flatMap(all)];
const cls = (e: El, c: string) => all(e).filter((x) => x.at.class === c);

const ALLOWED = new Set('svg g path rect polygon circle line text tspan defs marker style title desc #text'.split(' '));
function expectSafe(svg: string): El {
  const root = parse(svg);
  for (const e of all(root)) {
    expect(ALLOWED.has(e.name), e.name).toBe(true);
    for (const [k, v] of Object.entries(e.at)) {
      expect(k).not.toMatch(/^on|href|^style$/i);
      expect(v).not.toMatch(/javascript:/i);
      if (/url\(/i.test(v)) expect(v).toBe('url(#flt1-arrow)');
    }
  }
  return root;
}

describe('structure', () => {
  const l = lay([
    step('s-1', 'Shop', 'Order comes in', [{ to: 's2' }], 'start'),
    step('s2', 'Kitchen', 'In stock?', [{ to: 's3', label: 'Yes' }, { to: 's4', label: 'No' }], 'decision', 'new'),
    step('s3', 'Kitchen', 'Bake', [], 'end', 'changed'), step('s4', 'Kitchen', 'Say sorry', [], 'error'),
  ]);
  const root = expectSafe(lanesSvg(l, opts).svg);
  it('has a group per lane, step and link, with the hooks pins and the minimap use', () => {
    expect(cls(root, 'lane').map((e) => [e.at['data-mm'], e.at['data-lane'], e.text])).toEqual([['lane', '0', 'ShopPeople'], ['lane', '1', 'KitchenPeople']]);
    expect(cls(root, 'node').map((e) => [e.at['data-id'], e.at['data-mm'], e.at['data-kind'], e.at['data-change'], e.at['data-start']])).toEqual([
      ['n_s_1', 'node', 'start', 'unchanged', 'true'], ['n_s2', 'node', 'decision', 'new', undefined], ['n_s3', 'node', 'end', 'changed', undefined], ['n_s4', 'node', 'error', 'unchanged', undefined],
    ]);
    expect(shapeMatches(cls(root, 'node')[0].at['data-id'], null, 's-1')).toBe(true);
    expect(cls(root, 'edge').map((e) => [e.at['data-from'], e.at['data-to'], e.text])).toEqual([['n_s_1', 'n_s2', ''], ['n_s2', 'n_s3', 'Yes'], ['n_s2', 'n_s4', 'No']]);
    for (const e of cls(root, 'edge')) expect(e.kids.filter((k) => k.name === 'path')).toHaveLength(1);
  });
  it('says new, changed and error in words, and gives a decision six sides', () => {
    const [, ask, bake, sorry] = cls(root, 'node');
    expect([ask.text, bake.text, sorry.text]).toEqual(['NEWIn stock?', 'CHANGEDBake', 'Error: Say sorry']);
    expect(ask.kids[0].name).toBe('polygon');
    expect(ask.kids[0].at.points.split(' ')).toHaveLength(6);
  });
  it('keeps the size of the layout, and grows only for a footer, which is wrapped and not cut', () => {
    expect(lanesSvg(l, opts)).toMatchObject({ width: l.width, height: l.height });
    const line = 'A long line for the foot of the picture that says who may read it. '.repeat(6).trim();
    const out = lanesSvg(l, { ...opts, background: true, title: 'F-1 Cakes', desc: 'About cakes', footer: [line, 'Second'], wholeFlowPin: { n: 0, count: 1 } });
    const r = expectSafe(out.svg);
    expect(out.height).toBeGreaterThan(l.height);
    expect(cls(r, 'foot').map((e) => e.text)).toEqual([line, 'Second']);
    expect(r.text).toContain('Whole flow: 1 item not tied to one step');
    expect(cls(r, 'bg')[0].at).toMatchObject({ x: '0', y: '0', width: String(out.width), height: String(out.height), fill: '#FFFFFF' });
    expect(r.kids.find((k) => k.name === 'title')!.text).toBe('F-1 Cakes');
  });
  it('draws pins by number at the top right corner of their steps, and skips a pin whose step is gone', () => {
    const r = expectSafe(lanesSvg(l, { ...opts, pins: [{ stepId: 's2', n: 3, amber: false }, { stepId: 's3', n: 4, amber: true }, { stepId: 'zz', n: 5, amber: false }] }).svg);
    const pins = cls(r, 'pin'), b = l.boxes[1];
    expect(pins.map((p) => p.text)).toEqual(['3', '4']);
    expect(pins[0].kids[0].at).toMatchObject({ cx: String(b.x + b.w), cy: String(b.y) });
    expect(pins.map((p) => p.kids.filter((k) => k.name === 'circle').length)).toEqual([1, 2]); // a second ring marks amber
  });
  it('uses plain colours in a download and theme tokens on screen, and keeps two drawings apart', () => {
    for (const c of Object.values(LIGHT_PALETTE).flat()) expect(c).toMatch(/^#[0-9A-F]{6}$/);
    for (const c of Object.values(SCREEN_PALETTE).flat()) expect(c).toMatch(/^var\(--[a-z0-9-]+\)$/);
    expect(lanesSvg(l, opts).svg).not.toContain('var(');
    expect(lanesSvg(l, { ...opts, idPrefix: 'a' }).svg).toContain('id="fla-arrow"');
    expect(lanesSvg(l, { ...opts, idPrefix: 'b"><script>' }).svg).toContain('id="flbscript-arrow"');
  });
});

describe('text that tries to be more than text', () => {
  const nasty = [
    '<script>alert(1)</script>', '</text><a href="javascript:alert(1)">x</a>', '<foreignObject><body onload="x()"/></foreignObject>', '"onload="alert(1)', "' onclick='x",
    '&amp; &lt;b&gt; &#60;', ']]>', '<!--', '<![CDATA[x]]>', '<?xml version="1.0"?>', '</style><style>@import url(http://x)</style>', 'url(http://example.test/x)', '${x} {{y}}',
    'שלום עולם', 'مرحبا بالعالم', '\u{1f469}\u200d\u{1f469}\u200d\u{1f467} \u{1f69a} ok', '日本語のラベル', 'bell\u0007 nul\u0000 esc\u001b[0m vt\u000b! ffff\uffff half\ud800 end',
  ];
  const BAD = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]|[\ud800-\udbff](?![\udc00-\udfff])/g;
  it.each(nasty.map((t) => [JSON.stringify(t), t]))('keeps %s as words everywhere a flow can put it', (_name, bad) => {
    const l = lay([step(bad, bad, bad, [{ to: 'b', label: bad }, { to: bad, label: bad }], 'decision', 'new'), step('b', `Lane ${bad}`, bad, [], 'error')]);
    const { svg } = lanesSvg(l, { ...opts, title: bad, desc: bad, footer: [bad], pins: [{ stepId: bad, n: 1, amber: true }], background: true });
    const root = expectSafe(svg);
    expect(svg.match(BAD)).toBeNull();
    const t = bad.replace(BAD, '');
    expect(cls(root, 'lbl').map((e) => e.text)).toEqual([t, `Error: ${t}`]);
    expect(cls(root, 'ans').map((e) => e.text)).toEqual([t, t]);
    expect(cls(root, 'lane-name').map((e) => e.text)).toEqual([t, `Lane ${t}`]);
    expect(cls(root, 'foot').map((e) => e.text)).toEqual([t]);
    expect(root.kids.filter((k) => k.name === 'title' || k.name === 'desc').map((k) => k.text)).toEqual([t, t]);
    // the style element holds the fixed rule and nothing from the flow
    expect(all(root).filter((e) => e.name === 'style').map((e) => e.text)).toEqual(['#flt1 text{unicode-bidi:isolate}']);
  });
  it('cannot be broken out of through the font rules, or through a kind, change or lane type it does not know', () => {
    const l = lay([step('a', 'L', 'A')]);
    expectSafe(lanesSvg(l, { ...opts, fontCss: '@font-face{font-family:x}</style><script>x</script>' }).svg);
    const odd = lay([{ ...step('a', 'L', 'A'), kind: '"><script>' as 'step', change: '"x' as 'new', laneType: '<b>' as 'people' }]);
    expectSafe(lanesSvg(odd, opts).svg);
  });
  it('escapes the five characters and drops what XML does not allow', () => {
    expect(xmlText(`<a b="c" d='e'>&\u0000\ud83d\u{1f600}`)).toBe('&lt;a b=&quot;c&quot; d=&#39;e&#39;&gt;&amp;\u{1f600}');
  });
});
