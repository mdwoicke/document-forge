// Preview of the chat inside the real app, for working on it on its own. From web/:
//   VITE_MOCK=1 node node_modules/vite/bin/vite.js --config src/ask/dev/preview.config.mjs
// It serves the app's own pages on 4873 and, when Shell.tsx does not mount <AskForge /> itself, adds it to Overlays()
// as the file is served (nothing on disk changes). Mock data unless ASK_API names a test server; it never proxies to 4850.
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';

const at = (p) => fileURLToPath(new URL(p, import.meta.url));
const mount = {
  name: 'mount-ask-forge', enforce: 'pre',
  transform(code, id) {
    if (!/shell[\\/]Shell\.tsx$/.test(id.split('?')[0]) || code.includes('<AskForge')) return null;
    return { code: `import { AskForge } from '../ask/AskForge.tsx';\n${code.replace('<Toasts /></>;', '<AskForge /><Toasts /></>;')}`, map: null };
  },
};
const api = process.env.ASK_API;
if (!api) process.env.VITE_MOCK = '1';
if (api && /:4850\b/.test(api)) throw new Error('The preview must not talk to the live app.');

export default defineConfig(({ command }) => {
  // a build goes only where it is told to, so it can never empty the live bundle in web/dist
  if (command === 'build' && (!process.env.ASK_OUT || /web[\\/]+dist/.test(process.env.ASK_OUT))) throw new Error('Set ASK_OUT to a folder outside the app.');
  return {
  root: at('../../..'),
  plugins: [mount, react()],
  resolve: { alias: { '@shared': at('../../../../shared') } },
  cacheDir: process.env.ASK_CACHE,
  server: { port: 4873, strictPort: true, fs: { allow: ['..'] }, ...(api ? { proxy: { '/api': { target: api } } } : {}) },
  build: { outDir: process.env.ASK_OUT, emptyOutDir: true, chunkSizeWarningLimit: 900 },
};
});
