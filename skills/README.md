# Skills

| Skill | Folder | Zip for importing |
|---|---|---|
| cli-llm: runs prompts through the signed-in Claude CLI | [`cli-llm/`](cli-llm/) | [`cli-llm.zip`](cli-llm.zip) |

Both copies hold the same files: `SKILL.md` and `scripts/cli-llm.mjs`.

- **Import the zip:** download `cli-llm.zip` and upload it as a skill in Claude, without unzipping it.
- **Use the folder with Claude Code on Windows:** from the top of this repository, run this in PowerShell:

  ```powershell
  New-Item -ItemType Directory -Force "$HOME\.claude\skills" | Out-Null
  Copy-Item -Recurse -Force skills\cli-llm "$HOME\.claude\skills\"
  ```

The script needs Node.js 18 or newer and the `claude` command, installed and signed in.

Ask Forge runs its own extended copy, `server/src/ask/cli-llm.mjs`. Changing the files here does not change the app. If you edit the folder, make the zip again so the two match.
