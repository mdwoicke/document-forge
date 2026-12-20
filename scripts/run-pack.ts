// Creates a project from a folder of source documents and drives it through the pipeline, the way a person would:
// upload each file (the app detects its type), correct any wrong detection at the intake gate, then run and approve
// every stage. Optionally uploads a later version of the primary document and regenerates the stale items only.
//
//   node scripts/run-pack.ts --base http://localhost:4850 --user admin --password <pw>
//        --key VEEF --name "VCDP Eligibility Feed" --dir test-docs/01-eligibility-enrollment-feed
//        --file BRD-x.docx=brd --file FRD-x.docx=frd ... [--v2-file BRD-v2.docx] [--v2-edit-ref BR-014]
//        [--provider claude|mock] [--through <stage>] [--out summary.json]
//
// Files are uploaded in the order given; the first is the primary document. README and ANSWER-KEY files are never uploaded.
import { readFileSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { Client, drive, DriveError, MODEL_STAGES, type DriveOptions, type ModelStage } from './drive.ts';

interface Args { base: string; user: string; password: string; key: string; name: string; dir: string; files: { file: string; type: string }[];
  v2File?: string; v2EditRef?: string; provider: 'mock' | 'claude'; through?: ModelStage; out?: string; description?: string }

function parse(argv: string[]): Args {
  const a: Partial<Args> & { files: Args['files'] } = { files: [], provider: 'claude' };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i]; const v = () => { const x = argv[++i]; if (x === undefined) throw new DriveError(`${k} needs a value.`); return x; };
    switch (k) {
      case '--base': a.base = v(); break;
      case '--user': a.user = v(); break;
      case '--password': a.password = v(); break;
      case '--key': a.key = v(); break;
      case '--name': a.name = v(); break;
      case '--description': a.description = v(); break;
      case '--dir': a.dir = v(); break;
      case '--file': { const [file, type] = v().split('='); a.files.push({ file, type }); break; }
      case '--v2-file': a.v2File = v(); break;
      case '--v2-edit-ref': a.v2EditRef = v(); break;
      case '--provider': a.provider = v() as 'mock' | 'claude'; break;
      case '--through': a.through = v() as ModelStage; if (!MODEL_STAGES.includes(a.through)) throw new DriveError('--through is not a stage.'); break;
      case '--out': a.out = v(); break;
      default: throw new DriveError(`Unknown option ${k}.`);
    }
  }
  for (const k of ['base', 'user', 'password', 'key', 'name', 'dir'] as const) if (!a[k]) throw new DriveError(`--${k} is required.`);
  if (!a.files.length) throw new DriveError('Give at least one --file name=type.');
  return a as Args;
}

async function main() {
  const a = parse(process.argv.slice(2));
  const log = (l: string) => console.log(`[${new Date().toISOString().slice(11, 19)}] ${a.key}: ${l}`);
  const c = new Client(a.base);
  await c.post('/api/auth/login', { username: a.user, password: a.password });
  const projects = await c.get<{ key: string }[]>('/api/projects');
  const detections: { file: string; intended: string; detected: string; corrected: boolean }[] = [];
  if (projects.some((p) => p.key === a.key)) {
    log('project already exists; uploads skipped.');
  } else {
    await c.post('/api/projects', { name: a.name, key: a.key, description: a.description ?? '' });
    log(`project created (${a.name}).`);
    for (const f of a.files) {
      if (/readme|answer-key/i.test(f.file)) throw new DriveError(`${f.file} is not a source document and must not be uploaded.`);
      const path = resolve(join(a.dir, f.file));
      const form = new FormData();
      form.append('file', new Blob([readFileSync(path)]), basename(path));
      const res = await fetch(`${c.base}/api/projects/${a.key}/docs`, { method: 'POST', headers: { cookie: c.cookie }, body: form });
      if (!res.ok) throw new DriveError(`Uploading ${f.file} failed: ${res.status} ${(await res.text()).slice(0, 300)}`);
      const out = await res.json() as { doc: { id: string; docType: string; primary: boolean }; version: { sentenceCount: number } };
      let corrected = false;
      if (f.type && out.doc.docType !== f.type) {
        await c.req('PATCH', `/api/projects/${a.key}/docs/${out.doc.id}`, { docType: f.type });
        corrected = true;
      }
      detections.push({ file: f.file, intended: f.type, detected: out.doc.docType, corrected });
      log(`uploaded ${f.file}: detected ${out.doc.docType}${corrected ? `, corrected to ${f.type}` : ''}, ${out.version.sentenceCount} sentences${out.doc.primary ? ', primary' : ''}.`);
    }
  }
  const opts: DriveOptions = {
    base: a.base, user: a.user, password: a.password, project: a.key, provider: a.provider, reuseRecordings: true,
    through: a.through, log,
    ...(a.v2File ? { v2: true, v2File: resolve(join(a.dir, a.v2File)), v2Edit: !!a.v2EditRef, v2EditRef: a.v2EditRef } : {}),
  };
  const summary = await drive(opts);
  const outPath = a.out ?? `pack-${a.key}.json`;
  writeFileSync(outPath, JSON.stringify({ detections, ...summary, ripple: summary.ripple ? { id: summary.ripple.id, requirementChanges: summary.ripple.requirementChanges, staleCount: summary.ripple.stale.length, staleByKind: summary.ripple.stale.reduce<Record<string, number>>((m, s) => { m[s.kind] = (m[s.kind] ?? 0) + 1; return m; }, {}) } : undefined }, null, 2));
  log(`done. Summary written to ${outPath}.`);
}

main().catch((e) => { console.error(`RUN-PACK FAILED: ${(e as Error).message}`); process.exit(1); });
