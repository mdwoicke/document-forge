import { defineConfig } from 'vitest/config';

// Node 22.6 has node:sqlite behind a flag; the test workers need it as well as the server. Later versions accept it too.
// The two support files let the suite clean up on Windows, where Node 22.6 keeps a closed database
// file locked while its statements are alive (see tests/support/windows-temp-cleanup.ts).
export default defineConfig({
  test: {
    execArgv: ['--experimental-sqlite', '--disable-warning=ExperimentalWarning'],
    setupFiles: ['./tests/support/windows-temp-cleanup.ts'],
    globalSetup: ['./tests/support/sweep-temp-folders.ts'],
  },
});
