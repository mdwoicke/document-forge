// Document diagrams colour their boxes for paper (pale fills, dark outlines). On the dark theme the label text is
// light, so a pale box would hide it: each pale fill is deepened towards the page colour (keeping its hue), dark
// outlines are lightened, and the label colour is stated.
const hex = (c: string) => { const h = c.replace('#', ''); const v = h.length === 3 ? h.split('').map((x) => x + x).join('') : h; return [0, 2, 4].map((i) => parseInt(v.slice(i, i + 2), 16)); };
const mix = (a: number[], b: number[], t: number) => '#' + a.map((x, i) => Math.round(x + (b[i] - x) * t).toString(16).padStart(2, '0')).join('');
const lum = (c: number[]) => (0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]) / 255;
export function diagramForTheme(code: string, dark: boolean, paper = '#0C121B', ink = '#EEF2F7'): string {
  if (!dark) return code;
  const P = hex(paper), I = hex(ink);
  return code.replace(/^(\s*(?:classDef|style)\s+\S+\s+)([^\r\n]*)$/gm, (_m, head: string, body: string) => {
    let pale = false;
    let out = body.replace(/\b(fill|stroke):(#[0-9a-fA-F]{3,6})\b/g, (_x, key: string, col: string) => {
      const c = hex(col);
      if (key === 'fill') { if (lum(c) < 0.55) return `fill:${col}`; pale = true; return `fill:${mix(c, P, 0.72)}`; }
      return lum(c) < 0.45 ? `stroke:${mix(c, I, 0.45)}` : `stroke:${col}`;
    });
    if (pale) out = /\bcolor:/.test(out) ? out.replace(/\bcolor:#[0-9a-fA-F]{3,6}/, `color:${ink}`) : `${out},color:${ink}`;
    return head + out;
  });
}
