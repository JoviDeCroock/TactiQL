import nogql from '@nogql/vite-plugin';
import { defineConfig } from 'vitest/config';

// The tests of the app's components and actions: compiled by the nogql plugin, as Vite compiles any module.
export default defineConfig({ plugins: [nogql()], test: { include: ['test/**/*.test.tsx'] } });
