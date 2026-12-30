import { defineConfig } from 'vitest/config';

// Node 22.6 has node:sqlite behind a flag; the test workers need it as well as the server. Later versions accept it too.
export default defineConfig({
  test: { execArgv: ['--experimental-sqlite', '--disable-warning=ExperimentalWarning'] },
});
