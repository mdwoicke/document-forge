#!/usr/bin/env node
/**
 * cli-llm: use the Claude CLI as an LLM service. Zero dependencies, plain Node 18+ (no TypeScript, no npm install).
 *
 * CLI:      node cli-llm.mjs --prompt "Explain this" [--model haiku|sonnet|opus|<id>] [--system "..."] [--timeout 120] [--json]
 *           echo "long prompt" | node cli-llm.mjs --model haiku          (prompt from stdin when --prompt is omitted)
 *           node cli-llm.mjs --status                                    (is the CLI installed / signed in?)
 * Library:  import { execute, checkStatus } from './cli-llm.mjs'
 *
 * The prompt and system prompt are written to temp files and fed through stdin / --system-prompt-file, so no quoting
 * or shell-escaping problem can occur, on Windows or elsewhere.
 */
// ---------------------------------------------------------------------------------------------------------------
// Copied into Document Forge from the cli-llm skill (scripts/cli-llm.mjs) so Ask Forge calls the model the skill's way.
// Three additions for a server that anyone signed in can reach, none of which change the skill's own behaviour:
//   extraArgs  extra CLI flags (Ask Forge turns off tools, MCP servers, plugins and settings for every call)
//   signal     an AbortSignal: stopping the question ends the CLI at once
//   on Windows the whole process tree is ended on stop or timeout, and an empty argument survives quoting
// ---------------------------------------------------------------------------------------------------------------
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const IS_WIN = process.platform === 'win32';
const MODEL_ALIASES = {
  'claude-opus-5-5': 'opus',
  'claude-sonnet-5-5': 'sonnet',
  'claude-haiku-5-5': 'haiku',
  'fable': 'claude-fable-5-2',
};

const quote = (s) => (s === '' ? '""' : IS_WIN && /[\s"&|<>^%]/.test(s) ? `"${s.replace(/"/g, '\\"')}"` : s);
/** End the CLI. On Windows it runs under cmd.exe, so the whole tree is ended. */
function stop(proc) {
  if (!proc || proc.exitCode !== null) return;
  try {
    if (IS_WIN && proc.pid) spawn('taskkill', ['/pid', String(proc.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    else proc.kill();
  } catch { /* already gone */ }
}

/** Run `claude <args>`, optionally feeding `stdinText`. Resolves {ok, stdout, stderr, code}; never rejects. */
function run(args, { timeoutMs = 120000, stdinText, signal } = {}) {
  return new Promise((resolve) => {
    let stdout = '', stderr = '', done = false, timer;
    let proc;
    const onAbort = () => { stop(proc); finish({ ok: false, stdout, stderr: 'stopped', code: null, aborted: true }); };
    const finish = (r) => { if (!done) { done = true; clearTimeout(timer); signal?.removeEventListener('abort', onAbort); resolve(r); } };
    if (signal?.aborted) return finish({ ok: false, stdout, stderr: 'stopped', code: null, aborted: true });
    try {
      // shell is needed on Windows so claude.cmd (npm install) resolves; args are quoted by hand there.
      proc = spawn(IS_WIN ? 'claude ' + args.map(quote).join(' ') : 'claude', IS_WIN ? [] : args,
        { shell: IS_WIN, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], env: process.env });
    } catch (e) { return finish({ ok: false, stdout, stderr: String(e.message), code: null }); }
    timer = setTimeout(() => { stop(proc); finish({ ok: false, stdout, stderr: `timed out after ${timeoutMs} ms`, code: null, timedOut: true }); }, timeoutMs);
    signal?.addEventListener('abort', onAbort, { once: true });
    proc.stdout.setEncoding('utf8'); proc.stderr.setEncoding('utf8');
    proc.stdin.on('error', () => { /* the close handler reports the failure */ });
    proc.stdout.on('data', (d) => (stdout += d));
    proc.stderr.on('data', (d) => (stderr += d));
    proc.on('error', (e) => finish({ ok: false, stdout, stderr: e.message, code: null }));
    proc.on('close', (code) => finish({ ok: code === 0, stdout: stdout.trim(), stderr: stderr.trim(), code }));
    if (stdinText !== undefined) proc.stdin.end(stdinText, 'utf8'); else proc.stdin.end();
  });
}

/** { installed, authenticated, version, error }. Authenticated is best-effort: it looks for ~/.claude/.credentials.json. */
export async function checkStatus() {
  const v = await run(['--version'], { timeoutMs: 15000 });
  if (!v.ok) return { installed: false, authenticated: false, error: 'Claude CLI not found. Install: npm install -g @anthropic-ai/claude-code' };
  let authenticated = false;
  try {
    const creds = JSON.parse(readFileSync(join(homedir(), '.claude', '.credentials.json'), 'utf8'));
    authenticated = !!creds.claudeAiOauth?.accessToken;
  } catch { /* other login methods (keychain, API key) leave no file; execute() will reveal the truth */ }
  return { installed: true, authenticated, version: v.stdout,
    ...(authenticated ? {} : { error: 'No OAuth credentials file found. Run "claude login" (or ignore this if you use an API key / keychain).' }) };
}

/**
 * Send a prompt. Returns { success, result, error, durationMs, usage: { inputTokens, outputTokens, costUsd } }.
 * @param {{prompt: string, model?: string, systemPrompt?: string, timeout?: number}} req  timeout in ms (default 120000)
 */
export async function execute({ prompt, model, systemPrompt, timeout = 120000, extraArgs = [], signal }) {
  const t0 = Date.now();
  if (!prompt) return { success: false, error: 'No prompt provided' };
  const tmp = [];
  const args = ['--print', '--output-format', 'json'];
  if (model) args.push('--model', MODEL_ALIASES[model] || model);
  if (systemPrompt) {
    const f = join(tmpdir(), `cli-llm-sys-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}.txt`);
    writeFileSync(f, systemPrompt, 'utf8'); tmp.push(f);
    args.push('--system-prompt-file', f);
  }
  try {
    args.push(...extraArgs);
    const r = await run(args, { timeoutMs: timeout, stdinText: prompt, signal });
    const durationMs = Date.now() - t0;
    if (r.aborted) return { success: false, aborted: true, error: 'stopped', durationMs };
    if (!r.ok && !r.stdout) return { success: false, error: r.stderr || `exit code ${r.code}`, durationMs };
    try {
      const parsed = JSON.parse(r.stdout);
      const j = Array.isArray(parsed) ? (parsed.find((x) => x && x.type === 'result') ?? parsed[parsed.length - 1]) : parsed;
      return {
        success: !j.is_error && r.ok, result: j.result, durationMs: j.duration_ms || durationMs,
        error: j.is_error ? j.result : (r.ok ? undefined : r.stderr),
        model: j.modelUsage ? Object.keys(j.modelUsage)[0] : undefined,
        usage: j.usage ? { inputTokens: j.usage.input_tokens || 0, outputTokens: j.usage.output_tokens || 0, costUsd: j.total_cost_usd || 0 } : undefined,
      };
    } catch {
      return { success: r.ok, result: r.stdout, error: r.ok ? undefined : r.stderr, durationMs };
    }
  } finally {
    for (const f of tmp) { try { unlinkSync(f); } catch { /* ignore */ } }
  }
}

// ---------------------------------------------------------------- command line
async function readStdin() {
  if (process.stdin.isTTY) return '';
  let s = ''; for await (const c of process.stdin) s += c; return s;
}

async function main() {
  const a = process.argv.slice(2);
  const opt = { model: 'sonnet', json: false, status: false, timeout: 120 };
  const bare = [];
  for (let i = 0; i < a.length; i++) {
    const k = a[i];
    if (k === '--prompt' || k === '-p') opt.prompt = a[++i];
    else if (k === '--model' || k === '-m') opt.model = a[++i];
    else if (k === '--system' || k === '-s') opt.system = a[++i];
    else if (k === '--timeout' || k === '-t') opt.timeout = Number(a[++i]) || 120;
    else if (k === '--json') opt.json = true;
    else if (k === '--status') opt.status = true;
    else if (k === '--help' || k === '-h') { console.log('Usage: node cli-llm.mjs --prompt "..." [--model haiku|sonnet|opus] [--system "..."] [--timeout secs] [--json] | --status'); return 0; }
    else if (!k.startsWith('-')) bare.push(k);
  }
  if (opt.status) { const s = await checkStatus(); console.log(JSON.stringify(s, null, 2)); return s.installed ? 0 : 1; }
  const prompt = opt.prompt || bare.join(' ') || (await readStdin());
  if (!prompt.trim()) { console.error('Error: no prompt (use --prompt "..." or pipe text on stdin)'); return 2; }

  const res = await execute({ prompt, model: opt.model, systemPrompt: opt.system, timeout: opt.timeout * 1000 });
  if (opt.json) { console.log(JSON.stringify(res, null, 2)); return res.success ? 0 : 1; }
  if (!res.success) { console.error(`[cli-llm] Error: ${res.error}`); return 1; }
  console.log(res.result);
  console.error(`[cli-llm] ${opt.model} ${res.durationMs} ms` + (res.usage ? `, ${res.usage.inputTokens} in / ${res.usage.outputTokens} out tokens, $${res.usage.costUsd.toFixed(4)}` : ''));
  return 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().then((c) => process.exit(c), (e) => { console.error('[cli-llm] Fatal:', e); process.exit(1); });
}
