// WCAG contrast check over the design tokens in src/styles/tokens.css, both themes.
// Reads the token values from the CSS, computes color-mix tints numerically (sRGB, as the browser
// does), and checks every text-on-background pair the components use. Exit 1 on any failure.
//   node scripts/contrast.mjs
import { readFileSync } from 'node:fs';

const css = readFileSync(new URL('../src/styles/tokens.css', import.meta.url), 'utf8');
const block = (sel) => {
  const i = css.indexOf(sel); const s = css.indexOf('{', i); const e = css.indexOf('}', s);
  return Object.fromEntries([...css.slice(s + 1, e).matchAll(/--([\w-]+):\s*(#[0-9a-fA-F]{6})/g)].map((m) => [m[1], m[2]]));
};
const themes = { light: block(':root'), dark: block("[data-theme='dark']") };

const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const mix = (a, b, p) => a.map((v, i) => Math.round(v * p + b[i] * (1 - p))); // color-mix(in srgb, a p%, b)
const lum = (c) => { const [r, g, b] = c.map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m); return (x + 0.05) / (y + 0.05); };

let failed = 0;
for (const [name, t] of Object.entries(themes)) {
  const c = Object.fromEntries(Object.entries(t).map(([k, v]) => [k, hex(v)]));
  // derived, matching tokens.css
  c['surface-2'] = mix(c.paper, c.surface, 0.55);
  c.hover = mix(c.ink, c.surface, 0.05);
  for (const k of ['teal', 'amber', 'red', 'green']) c[`${k}-tint`] = mix(c[k], c.surface, k === 'amber' ? 0.13 : 0.11);
  c['line-strong'] = mix(c.line, c.muted, 0.25);
  c['disabled-text'] = mix(c.muted, c.surface, 0.8);

  // [foreground, background, minimum, what it is]
  const pairs = [];
  for (const bg of ['paper', 'surface', 'surface-2', 'hover']) {
    pairs.push(['ink', bg, 4.5, 'body text'], ['muted', bg, 4.5, 'secondary text']);
    for (const k of ['teal', 'amber', 'red', 'green']) pairs.push([k, bg, 4.5, `${k} text`]);
  }
  for (const k of ['teal', 'amber', 'red', 'green']) {
    pairs.push([k, `${k}-tint`, 4.5, `${k} text on its tint (tags, chips, callouts)`]);
    pairs.push(['ink', `${k}-tint`, 4.5, `body text on ${k} tint`]);
    pairs.push(['muted', `${k}-tint`, 4.5, `secondary text on ${k} tint`]);
    pairs.push([`on-${k}`, k, 4.5, `text on solid ${k} (buttons)`]);
  }
  pairs.push(['surface', 'ink', 4.5, 'tooltip text']);
  pairs.push(['disabled-text', 'surface-2', 3, 'disabled button label (exempt from AA; kept above 3:1)']);
  // non-text UI: 3:1 against the surface
  pairs.push(['line-strong', 'surface', 3, 'control borders (non-text)']);
  pairs.push(['teal', 'surface', 3, 'focus ring (non-text)']);

  console.log(`\n${name}`);
  for (const [fg, bg, min, what] of pairs) {
    const r = ratio(c[fg], c[bg]);
    const ok = r >= min;
    if (!ok) failed++;
    if (!ok || process.argv.includes('-v')) console.log(`  ${ok ? 'pass' : 'FAIL'} ${r.toFixed(2).padStart(5)} >= ${min}  ${fg} on ${bg}  (${what})`);
  }
  const worst = pairs.map(([fg, bg, min]) => [ratio(c[fg], c[bg]) / min, fg, bg]).sort((a, b) => a[0] - b[0])[0];
  console.log(`  ${pairs.length} pairs checked; tightest is ${worst[1]} on ${worst[2]} at ${(worst[0]).toFixed(2)}x its minimum`);
}
if (failed) { console.log(`\n${failed} pair(s) below WCAG AA.`); process.exitCode = 1; } else console.log('\nAll pairs meet WCAG AA.');
