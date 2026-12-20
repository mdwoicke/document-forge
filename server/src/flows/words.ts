// Word matching for impact pins: lower-case words of three or more letters, common words dropped, a light stem so
// "records", "recorded" and "recording" meet "record". Deterministic, no model.

const STOP = new Set(`
about above after again against all also and any are around as at be because been before being below between both
but by can cannot could did does doing done down during each either else ever every few for from further had has
have having here how however into its itself just least less made make many may more most much must near need needs
not now off once one only onto other others our out over own per same shall should since some such than that the
their them then there these they this those though through thus too under until upon very via was way were what when
where whether which while who whom whose why will with within without would yet you your able want wants so
`.split(/\s+/).filter(Boolean));

/** A light stem: plural, -ing, -ed and -ment endings, then a trailing "e" ("receive", "received", "receiving" meet). */
export function stem(word: string): string {
  let w = word;
  if (w.length > 4 && w.endsWith('ies')) w = `${w.slice(0, -3)}y`;
  else if (w.length > 4 && w.endsWith('sses')) w = w.slice(0, -2);
  else if (w.length > 3 && w.endsWith('s') && !w.endsWith('ss') && !w.endsWith('us') && !w.endsWith('is')) w = w.slice(0, -1);
  if (w.length > 5 && w.endsWith('ing')) w = w.slice(0, -3);
  else if (w.length > 4 && w.endsWith('ed')) w = w.slice(0, -2);
  if (w.length > 7 && w.endsWith('ment')) w = w.slice(0, -4);
  if (w.length > 4 && w.endsWith('e')) w = w.slice(0, -1);
  return w;
}

/** Stem to the first surface word it came from, for every kept word of the text. */
export function words(text: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const m of String(text ?? '').toLowerCase().matchAll(/[a-z][a-z0-9]*/g)) {
    const w = m[0];
    if (w.length < 3 || STOP.has(w)) continue;
    const s = stem(w);
    if (s.length < 3 || STOP.has(s)) continue;
    if (!out.has(s)) out.set(s, w);
  }
  return out;
}

/** Lower case, letters and digits only, single spaces. */
export function norm(s: string | undefined): string {
  return String(s ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

/** A lane and a name (system, party, role) match when one contains the other, as whole words. */
export function laneMatches(lane: string, name: string | undefined): boolean {
  const a = norm(lane);
  const b = norm(name);
  if (a.length < 3 || b.length < 3) return false;
  return ` ${b} `.includes(` ${a} `) || ` ${a} `.includes(` ${b} `);
}
