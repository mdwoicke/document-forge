// Presenter mode, the parts with no page behind them: the text sizes, what is kept for a reload, and which words on
// a page give away the signed-in account or this computer's place on the network.

/** Text sizes while presenting, as a percentage of the normal size. The middle one is the default. */
export const STEPS = [112, 125, 140] as const;
export const DEFAULT_STEP = 1;
export const clampStep = (n: number) => (Number.isInteger(n) ? Math.max(0, Math.min(STEPS.length - 1, n)) : DEFAULT_STEP);

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
const ON = 'forge.presenting', STEP = 'forge.presentStep';
/** Presenting is kept for this browser tab only (a reload, not a new day); the text size is remembered for good. */
export function readOn(session?: Store): boolean { try { return session?.getItem(ON) === '1'; } catch { return false; } }
export function writeOn(session: Store | undefined, on: boolean) { try { if (on) session?.setItem(ON, '1'); else session?.removeItem(ON); } catch { /* private mode */ } }
export function readStep(local?: Store): number { try { const v = local?.getItem(STEP); return v == null || v === '' ? DEFAULT_STEP : clampStep(Number(v)); } catch { return DEFAULT_STEP; } }
export function writeStep(local: Store | undefined, step: number) { try { local?.setItem(STEP, String(step)); } catch { /* private mode */ } }

/** Automation and Change fold the source panel when they open and put it back when they close. Putting it back belongs
 *  to the saved choice, not to the presentation: it is that when the address has already left one of them. */
const FOLDS_ITSELF = ['automation', 'change'];
export const screenOf = (hash: string) => /^#\/p\/[^/]+\/([^/?]+)/.exec(hash)?.[1];
export const isPuttingBack = (open: boolean | undefined, shown: string | undefined, hash: string) => open === true && !!shown && FOLDS_ITSELF.includes(shown) && screenOf(hash) !== shown;

const ROLES = ['admin', 'author', 'reviewer', 'viewer', 'presenter', 'user'];
/** Names and addresses worth covering: not empty, not two letters, and not a role name, which every page uses as a plain word. */
export function privateWords(list: (string | undefined)[]): string[] {
  const out = new Set<string>();
  for (const raw of list) {
    const w = raw?.trim().replace(/\/+$/, '') ?? '';
    const bare = w.replace(/^https?:\/\//i, '');
    for (const x of [w, bare]) if (x.length >= 3 && !ROLES.includes(x.toLowerCase())) out.add(x);
  }
  return [...out].sort((a, b) => b.length - a.length);
}

const LAN = String.raw`(?:https?:\/\/)?(?<![\d.])(?:10\.\d{1,3}|192\.168|169\.254|172\.(?:1[6-9]|2\d|3[01]))\.\d{1,3}\.\d{1,3}(?::\d{2,5})?(?![\d.]*\d)`;
const HOME = String.raw`(?:[A-Za-z]:[\\/]|\/)(?:Users|home)[\\/][^\\/\s"'<>|]+`;
const SECRET = String.raw`(?<=token["']?\s*[:=]\s*["']?)[A-Za-z0-9_-]{24,}`;
/** The pattern for one presentation: the given words, addresses on a private network, home folders and upload tokens. */
export function privatePattern(words: string[]): RegExp {
  const esc = words.map((w) => `(?<![\\p{L}\\p{N}_])${w.replace(/[.*+?^${}()|[\]\\/-]/g, '\\$&')}(?![\\p{L}\\p{N}_])`);
  return new RegExp([...esc, LAN, HOME, SECRET].join('|'), 'giu');
}
export function findPrivate(text: string, re: RegExp): [number, number][] {
  return [...text.matchAll(re)].filter((m) => m[0]).map((m) => [m.index, m.index + m[0].length]);
}
