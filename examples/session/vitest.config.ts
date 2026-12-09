import nogql from '@nogql/vite-plugin';
import preact from '@preact/preset-vite';
import { defineConfig } from 'vitest/config';

// The app's own tests (`pnpm test`): compiled by the nogql plugin as the app is, on the fixture client.
export default defineConfig({ plugins: [nogql(), preact()], test: { include: ['test/**/*.test.tsx'], environment: 'happy-dom' } });
