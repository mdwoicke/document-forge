// Vitest setup file (runs in every test worker before the test file).
//
// On Windows, Node 22.6's node:sqlite keeps the database file locked after db.close() while any
// prepared statement made from it is still reachable (later Node versions finalise them on close).
// Test fixtures close the database and then remove their temporary folder while the test still
// holds the repo and its cached statements, so the removal fails with EBUSY and the test fails
// although everything it checked passed. Linux and macOS allow removing an open file, so this
// only ever happens on Windows.
//
// Here rmSync skips a still-locked file inside the system temp folder instead of throwing, on
// Windows only. The folders left behind are removed by the global teardown in
// sweep-temp-folders.ts, once every worker has exited and no file is locked any more.
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { relative, resolve, isAbsolute } from 'node:path';

if (process.platform === 'win32') {
  const temp = resolve(tmpdir());
  const insideTemp = (p: fs.PathLike) => {
    const rel = relative(temp, resolve(String(p)));
    return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel);
  };
  const original = fs.rmSync;
  fs.rmSync = function rmSync(path: fs.PathLike, options?: fs.RmOptions): void {
    try {
      original(path, options);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if ((code === 'EBUSY' || code === 'EPERM') && insideTemp(path)) return;
      throw err;
    }
  };
  // Point `import { rmSync } from 'node:fs'` at the wrapper as well.
  syncBuiltinESMExports();
}
