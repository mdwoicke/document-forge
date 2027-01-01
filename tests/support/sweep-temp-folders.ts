// Vitest global setup: after the whole run, remove the forge-* temporary folders this run left
// behind. Only Windows leaves any (see windows-temp-cleanup.ts): a folder whose database was
// still locked when its test finished. By teardown every test worker has exited, so nothing is
// locked any more.
import { readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export default function setup(): () => void {
  const startedAt = Date.now();
  return function teardown() {
    if (process.platform !== 'win32') return;
    const temp = tmpdir();
    for (const name of readdirSync(temp)) {
      if (!name.startsWith('forge-')) continue;
      const dir = join(temp, name);
      try {
        const st = statSync(dir);
        // Only folders created during this run; a second run at the same time keeps its own.
        if (!st.isDirectory() || st.birthtimeMs < startedAt - 1000) continue;
        rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      } catch {
        // Still in use by something else: leave it to the system's temp cleanup.
      }
    }
  };
}
