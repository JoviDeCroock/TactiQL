import tactiql from '@tactiql/vite-plugin';
import { defineConfig } from 'vitest/config';

// The module cache stays on (it is by default), kept inside the project.
export default defineConfig({
  plugins: [tactiql()],
  // The tests' watch options (test/watching.ts `pollingEnv`); an app has none.
  server: { watch: process.env.TACTIQL_TEST_WATCH ? JSON.parse(process.env.TACTIQL_TEST_WATCH) : undefined },
  test: { include: ['src/**/*.spec.ts'], fsModuleCache: true, fsModuleCachePath: '.vitest-cache' },
});
