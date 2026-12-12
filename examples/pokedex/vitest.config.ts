import tactiql from '@tactiql/vite-plugin';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

// The app's own tests (`pnpm test`): compiled by the tactiql plugin as the app is, on the fixture client.
export default defineConfig({ plugins: [tactiql(), react()], test: { include: ['test/**/*.test.tsx'], environment: 'happy-dom' } });
