// Covers private words wherever they appear on a page while presenting: the signed-in person's name, this computer's
// addresses, the Jira account, home folders and upload tokens. It paints over them with the browser's highlight
// drawing, so the page's own elements are never changed. Whole blocks (Settings) are covered in present.css instead.
import { findPrivate } from './steps.ts';

const NAME = 'present-private';
const SKIP = 'script, style, textarea, .present-pill';

export function coverPrivate(re: RegExp): () => void {
  if (typeof Highlight === 'undefined' || !CSS.highlights) return () => {};
  const paint = new Highlight();
  const known = new Map<Text, Range[]>();
  const drop = (t: Text) => { known.get(t)?.forEach((r) => paint.delete(r)); known.delete(t); };
  // one sentence is often several text nodes side by side ("x-forge-token", ": ", the token), so it is read as one
  const look = (one: Text) => {
    const run = [one];
    while (run[0].previousSibling instanceof Text) run.unshift(run[0].previousSibling);
    while (run[run.length - 1].nextSibling instanceof Text) run.push(run[run.length - 1].nextSibling as Text);
    run.forEach(drop);
    if (!one.isConnected || one.parentElement?.closest(SKIP)) return;
    const hits = findPrivate(run.map((t) => t.data).join(''), re);
    let at = 0;
    for (const t of run) {
      const mine: Range[] = [];
      for (const [a, b] of hits) {
        const from = Math.max(a - at, 0), to = Math.min(b - at, t.length);
        if (from >= to) continue;
        const r = new Range(); r.setStart(t, from); r.setEnd(t, to); paint.add(r); mine.push(r);
      }
      if (mine.length) known.set(t, mine);
      at += t.length;
    }
  };
  const scan = (n: Node) => {
    if (n instanceof Text) { look(n); return; }
    const walk = document.createTreeWalker(n, NodeFilter.SHOW_TEXT);
    while (walk.nextNode()) look(walk.currentNode as Text);
  };
  CSS.highlights.set(NAME, paint);
  scan(document.body);
  // runs before the browser paints, so a word is covered in the same frame it appears in
  const watch = new MutationObserver((list) => {
    let removed = false;
    for (const m of list) {
      if (m.type === 'characterData') look(m.target as Text);
      else { m.addedNodes.forEach(scan); removed ||= m.removedNodes.length > 0; }
    }
    if (removed) for (const t of [...known.keys()]) if (!t.isConnected) drop(t);
  });
  watch.observe(document.body, { childList: true, characterData: true, subtree: true });
  return () => { watch.disconnect(); CSS.highlights.delete(NAME); };
}
