import tactiql from '@tactiql/vite-plugin';
import { defineConfig } from 'vitest/config';

// The tests of the app's components and actions: compiled by the tactiql plugin, as Vite compiles any module.
export default defineConfig({ plugins: [tactiql()], test: { include: ['test/**/*.test.tsx'] } });
