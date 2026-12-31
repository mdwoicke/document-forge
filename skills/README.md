# Skills

| Skill | Folder | Zip for importing |
|---|---|---|
| cli-llm: runs prompts through the signed-in Claude CLI | [`cli-llm/`](cli-llm/) | [`cli-llm.zip`](cli-llm.zip) |

Both copies hold the same files: `SKILL.md`, `scripts/cli-llm.mjs` and its TypeScript types `scripts/cli-llm.d.mts`.

- **Import the zip:** download `cli-llm.zip` and upload it as a skill in Claude, without unzipping it.
- **Use the folder with Claude Code on Windows:** from the top of this repository, run this in PowerShell:

  ```powershell
  New-Item -ItemType Directory -Force "$HOME\.claude\skills" | Out-Null
  Copy-Item -Recurse -Force skills\cli-llm "$HOME\.claude\skills\"
  ```

The script needs Node.js 18 or newer and the `claude` command, installed and signed in.

Document Forge uses this folder directly: every live Claude CLI call the app makes (the pipeline stages in `server/src/providers/claude.ts` and Ask Forge in `server/src/ask/cli-skill.ts`) goes through `scripts/cli-llm.mjs`. Changing the script here changes the app. If you edit the folder, make the zip again so the two match:

```powershell
Push-Location skills; Remove-Item cli-llm.zip; tar.exe -a -cf cli-llm.zip cli-llm; Pop-Location
```
