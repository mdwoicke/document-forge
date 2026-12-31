---
name: "cli-llm"
description: Sends a prompt to the locally installed Claude CLI and returns the answer, token usage and cost, using a bundled zero-dependency Node script. Use when the user wants to run a prompt through the Claude CLI, ask Claude from a script or backend, run an LLM query as a subprocess, or check that the Claude CLI is installed and signed in. Triggers on "run a prompt", "ask Claude", "LLM query", "claude cli prompt".
---

# cli-llm

Runs prompts through the `claude` CLI (`claude --print --output-format json`) with one bundled script. Everything needed is in this skill: `scripts/cli-llm.mjs` (plain JavaScript, Node 18+, no `npm install`, no TypeScript runner).

## Requirements

- Node.js 18 or newer
- The Claude CLI installed and signed in: `npm install -g @anthropic-ai/claude-code`, then `claude login`

## Run it

Resolve `scripts/cli-llm.mjs` relative to this skill's directory.

```bash
# check the CLI first (installed? version? signed in?)
node scripts/cli-llm.mjs --status

# ask something
node scripts/cli-llm.mjs --prompt "Summarise the pros and cons of SQLite" --model haiku

# long prompt from stdin, with a system prompt, machine-readable result
cat notes.txt | node scripts/cli-llm.mjs --system "You are a terse editor" --model sonnet --json
```

| Option | Meaning |
|---|---|
| `--prompt`, `-p` | The prompt (or a bare argument, or pipe text on stdin) |
| `--model`, `-m` | `sonnet` (default), `opus`, `haiku`, or a full model id |
| `--system`, `-s` | System prompt |
| `--timeout`, `-t` | Seconds before giving up (default 120) |
| `--json` | Print `{success, result, error, durationMs, usage}` instead of plain text |
| `--status` | Print `{installed, authenticated, version}` and exit |

Plain-text mode prints the answer on stdout and timing/tokens/cost on stderr. Exit code is 0 on success, 1 on failure, 2 if no prompt was given.

## Use it from code

```javascript
import { execute, checkStatus } from './scripts/cli-llm.mjs';

const status = await checkStatus();            // { installed, authenticated, version, error? }
const res = await execute({
  prompt: 'Explain this stack trace: ...',
  model: 'haiku',
  systemPrompt: 'Answer in two sentences.',    // optional
  timeout: 120000,                             // ms, optional
});
if (res.success) console.log(res.result, res.usage);   // usage: { inputTokens, outputTokens, cachedTokens, costUsd }
else console.error(res.error);
```

Optional `execute` fields for servers: `extraArgs` (CLI flags appended last, for example `['--strict-mcp-config', '--setting-sources', '', '--disable-slash-commands', '--tools', '']` to keep the caller's tools, MCP servers and settings out of the call), `signal` (an `AbortSignal`; aborting ends the CLI, and on Windows its whole process tree) and `spawn` (a stand-in for `child_process.spawn` in tests). A failed result may carry `timedOut`, `aborted` or `isError` (the CLI answered but flagged an error, such as not being signed in). `checkStatus({ timeoutMs, spawn })` takes the same seams. TypeScript types are in `scripts/cli-llm.d.mts`.

## How it works

1. The prompt goes to the CLI over stdin and a system prompt goes through `--system-prompt-file`, so quotes, newlines and shell characters in the text never need escaping (the old approach broke on Windows).
2. The script spawns `claude --print --output-format json [--model m]`, enforces the timeout, and parses the JSON reply for the result, token counts and cost.
3. Temp files are removed afterwards.

## Notes and troubleshooting

- **"Claude CLI not found"**: install it with `npm install -g @anthropic-ai/claude-code` and make sure `claude` is on `PATH`.
- **`authenticated: false` in `--status`**: the check only looks for `~/.claude/.credentials.json`. If you sign in another way (keychain, API key) the CLI still works; just run a prompt to confirm.
- **Timeouts**: raise `--timeout` for long prompts.
- Each call is a fresh, stateless run: no conversation memory between calls.
- Calls use your Claude CLI account, so they count against its usage and cost.
