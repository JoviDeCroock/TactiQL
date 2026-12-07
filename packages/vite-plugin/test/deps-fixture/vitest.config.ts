import nogql from '@nogql/vite-plugin';
import { defineConfig } from 'vitest/config';

// The module cache stays on (it is by default), kept inside the project.
export default defineConfig({
  plugins: [nogql()],
  test: { include: ['src/**/*.spec.ts'], fsModuleCache: true, fsModuleCachePath: '.vitest-cache' },
});
