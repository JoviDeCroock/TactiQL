import tactiql from '@tactiql/vite-plugin';
import preact from '@preact/preset-vite';
import { defineConfig } from 'vitest/config';

// The app's own tests (`pnpm test`): compiled by the tactiql plugin as the app is, on the fixture client.
export default defineConfig({ plugins: [tactiql(), preact()], test: { include: ['test/**/*.test.tsx'], environment: 'happy-dom' } });
