import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';

export default defineConfig({
  resolve: {
    // The Moss search test runs the UI's own source, not a built `webcomponents/dist`.
    alias: { '@ddd-qc/files': fileURLToPath(new URL('../webcomponents/src/index.ts', import.meta.url)) },
  },
  test: {
    pool: 'forks',
    poolOptions: { forks: { singleFork: true } },
    testTimeout: 60 * 1000 * 3, // 3 mins
    // The UI's view models load in node with these few browser globals.
    setupFiles: ['src/browser-globals.ts'],
    // These packages import their own files without an extension, which node does not resolve.
    server: { deps: { inline: [/@ddd-qc\//, /@holochain-open-dev\//] } },
  },
});
