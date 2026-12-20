// Read stakeholder names again for documents uploaded before names were captured at intake.
// Talks to a running server over its HTTP API (safe while it is up): signs in, then posts the original files to
// POST /api/projects/:p/stakeholders/reread, which matches each file to a stored document version by contents or
// file name and fills only the local, encrypted name table. Names are never printed.
//
//   node scripts/backfill-stakeholders.ts --base http://127.0.0.1:4850 --user admin --password <pw> --project HEFI --sample
//   node scripts/backfill-stakeholders.ts --base http://127.0.0.1:4850 --user admin --password <pw> --project VEEF --dir test-docs/01-eligibility-enrollment-feed
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from './drive.ts';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
/** README and answer-key files describe a pack; they were never uploaded. */
const NOT_INPUT = /^(?:readme|answer[-_ ]?key)/i;

interface Opts { base: string; user: string; password: string; project: string; dir: string }

function parseArgs(argv: string[]): Opts {
  const o: Partial<Opts> & { sample?: boolean } = { base: 'http://127.0.0.1:4850', user: 'admin' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]; const v = () => { const x = argv[++i]; if (x === undefined) throw new Error(`${a} needs a value.`); return x; };
    if (a === '--base') o.base = v(); else if (a === '--user') o.user = v(); else if (a === '--password') o.password = v();
    else if (a === '--project') o.project = v(); else if (a === '--dir') o.dir = v(); else if (a === '--sample') o.sample = true;
    else throw new Error(`Unknown option ${a}. Use --base, --user, --password, --project and --dir <folder> or --sample.`);
  }
  if (o.sample) o.dir = join(ROOT, 'samples', 'eligibility-intake', 'files');
  if (!o.project || !o.dir || !o.password) throw new Error('Give --project KEY, --password and either --dir <folder of the original files> or --sample.');
  return { ...(o as Opts), dir: resolve(o.dir) };
}

export async function backfill(opts: Opts, log: (l: string) => void = console.log) {
  const files = readdirSync(opts.dir).filter((f) => statSync(join(opts.dir, f)).isFile() && !NOT_INPUT.test(f));
  if (!files.length) throw new Error(`There are no files in ${opts.dir}.`);
  const c = new Client(opts.base);
  await c.post('/api/auth/login', { username: opts.user, password: opts.password });
  const form = new FormData();
  for (const f of files) form.append('files', new Blob([readFileSync(join(opts.dir, f))]), basename(f));
  const res = await fetch(`${c.base}/api/projects/${encodeURIComponent(opts.project)}/stakeholders/reread`, { method: 'POST', headers: { cookie: c.cookie }, body: form });
  const body = await res.json() as { read?: { file: string; document: string; version: number; people: number }[]; skipped?: { file: string; reason: string }[]; error?: { message?: string } };
  if (!res.ok) throw new Error(body.error?.message ?? `The server answered ${res.status}.`);
  for (const r of body.read ?? []) log(`read   ${r.file} -> ${r.document} version ${r.version}: ${r.people} named ${r.people === 1 ? 'person' : 'people'}`);
  for (const s of body.skipped ?? []) log(`skip   ${s.file}: ${s.reason}`);
  return body;
}

if (process.argv[1] && resolve(fileURLToPath(import.meta.url)) === resolve(process.argv[1])) {
  let opts: Opts;
  try { opts = parseArgs(process.argv.slice(2)); } catch (e) { console.error((e as Error).message); process.exit(2); }
  backfill(opts).catch((e) => { console.error((e as Error).message); process.exit(1); });
}
