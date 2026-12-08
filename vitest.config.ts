import { defineConfig } from 'vitest/config';
import { alias } from './aliases';

// Minimal vitest config — does not extend vite.config.ts because that one
// loads vite-plugin-electron which would try to spawn Electron during tests.
export default defineConfig({
  resolve: { alias },
  test: {
    include: ['src/**/*.test.ts', 'agent-server/**/*.test.ts', 'e2e/launch-electron.test.ts', 'scripts/lint-renderer-font-size.test.mjs'],
  },
});
