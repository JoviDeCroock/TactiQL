import tactiql from '@tactiql/vite-plugin';
import { defineConfig } from 'vitest/config';
import config from './tactiql.config';

// The tests of the app's components and actions: compiled by the tactiql plugin, as Vite compiles any module.
// The project leaves out what the end-to-end test writes into src/app (tsconfig.unit.json).
export default defineConfig({ plugins: [tactiql({ config: { ...config, tsconfig: 'tsconfig.unit.json' } })], test: { include: ['test/**/*.test.tsx'] } });
