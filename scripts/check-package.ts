// Checks everything a project produces after the pipeline: every document rendered and exported in every format
// it supports, the package zip, the Jira CSV and its validator, the automation project and the dashboard.
//
//   node scripts/check-package.ts --base http://localhost:4850 --user admin --password <pw> --project HEFI
//
// Exits with code 1 and a list of problems when anything fails or comes out empty.
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import JSZip from 'jszip';
import { Client, DriveError } from './drive.ts';

/** Smallest acceptable export size per format: anything smaller is treated as empty. */
const MIN_BYTES: Record<string, number> = { docx: 5000, pdf: 3000, xlsx: 5000, md: 300, drawio: 1000, csv: 200 };

export interface DocCheck { type: string; title: string; blocks: number; exports: { format: string; bytes: number }[] }
export interface PackageReport {
  documents: DocCheck[];
  packageZip: { bytes: number; files: number };
  jira: { rows: number; errors: number; warnings: number; csvBytes: number; xlsxBytes: number; csvRows: number };
  automation: { files: number; complete: number; zipBytes: number };
  dashboard: { planned: number; executed: number; passed: number; failed: number; verdict: string };
  problems: string[];
}

export async function checkPackage(c: Client, projectKey: string, log: (l: string) => void = console.log): Promise<PackageReport> {
  const P = `/api/projects/${encodeURIComponent(projectKey)}`;
  const problems: string[] = [];
  const types = await c.get<{ type: string; title: string; formats: string[] }[]>('/api/doc-types');
  const documents: DocCheck[] = [];
  for (const t of types) {
    let blocks = 0;
    try {
      const model = await c.get<{ blocks: unknown[] }>(`${P}/documents/${t.type}`);
      blocks = model.blocks.length;
      if (blocks < 3) problems.push(`${t.title} rendered only ${blocks} block(s).`);
    } catch (e) { problems.push(`${t.title} did not render: ${(e as Error).message}`); }
    const exports: DocCheck['exports'] = [];
    for (const f of t.formats) {
      try {
        const out = await c.raw(`${P}/documents/${t.type}/export?format=${f}`);
        exports.push({ format: f, bytes: out.body.length });
        if (out.body.length < (MIN_BYTES[f] ?? 100)) problems.push(`${t.title} as ${f} is only ${out.body.length} bytes.`);
      } catch (e) { problems.push(`${t.title} could not be exported as ${f}: ${(e as Error).message}`); }
    }
    documents.push({ type: t.type, title: t.title, blocks, exports });
  }
  log(`Documents: ${documents.length} rendered, ${documents.reduce((a, d) => a + d.exports.length, 0)} exports.`);

  const pkg = await c.raw(`${P}/export/package`);
  const zip = await JSZip.loadAsync(pkg.body);
  const packageZip = { bytes: pkg.body.length, files: Object.values(zip.files).filter((f) => !f.dir).length };
  if (packageZip.files < 31) problems.push(`The package zip holds only ${packageZip.files} files.`);
  log(`Package zip: ${packageZip.files} files, ${packageZip.bytes} bytes.`);

  const v = await c.get<{ ok: boolean; rows: number; errors: { code: string; issueId: string }[]; warnings: string[] }>(`${P}/jira/validate`);
  const csv = await c.raw(`${P}/jira/export?format=csv`);
  const xlsx = await c.raw(`${P}/jira/export?format=xlsx`);
  const csvRows = csv.body.toString('utf8').split(/\r?\n(?=")/).length - 1;
  const jira = { rows: v.rows, errors: v.errors.length, warnings: v.warnings.length, csvBytes: csv.body.length, xlsxBytes: xlsx.body.length, csvRows };
  if (v.errors.length) problems.push(`The Jira export has ${v.errors.length} validation error(s): ${v.errors.slice(0, 5).map((e) => `${e.issueId} ${e.code}`).join(', ')}.`);
  if (!v.rows) problems.push('The Jira export has no rows.');
  log(`Jira: ${v.rows} rows, ${v.errors.length} errors, ${v.warnings.length} warnings.`);

  const manifest = await c.get<{ files: { path: string; completeness?: string }[] }>(`${P}/automation/manifest`);
  const auto = await c.raw(`${P}/automation/download`);
  const automation = { files: manifest.files.length, complete: manifest.files.filter((f) => f.completeness === 'complete').length, zipBytes: auto.body.length };
  if (!automation.files) problems.push('The automation project has no files.');
  log(`Automation: ${automation.files} files (${automation.complete} complete), zip ${automation.zipBytes} bytes.`);

  const d = await c.get<{ verdict: { ready: boolean; sentence: string }; totals: { planned: number; executed: number; passed: number; failed: number } }>(`${P}/dashboard`);
  const dashboard = { ...d.totals, verdict: d.verdict.sentence };
  log(`Dashboard: ${d.totals.planned} planned, ${d.totals.executed} executed, ${d.totals.passed} passed, ${d.totals.failed} failed. ${d.verdict.sentence}`);

  return { documents, packageZip, jira, automation, dashboard, problems };
}

if (process.argv[1] && resolve(fileURLToPath(import.meta.url)) === resolve(process.argv[1])) {
  const args = process.argv.slice(2);
  const get = (k: string) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : undefined; };
  const base = get('--base'); const user = get('--user') ?? 'admin'; const password = get('--password') ?? process.env.FORGE_DEMO_PASSWORD;
  const project = get('--project') ?? 'HEFI';
  if (!base || !password) { console.error('--base and --password are required.'); process.exit(2); }
  const c = new Client(base);
  c.post('/api/auth/login', { username: user, password })
    .then(() => checkPackage(c, project))
    .then((r) => {
      if (r.problems.length) { console.error(`\nPROBLEMS (${r.problems.length}):\n- ${r.problems.join('\n- ')}`); process.exit(1); }
      console.log('\nAll checks passed.');
    })
    .catch((e) => { console.error(`CHECK FAILED: ${(e as Error).message}${e instanceof DriveError ? '' : `\n${(e as Error).stack}`}`); process.exit(1); });
}
