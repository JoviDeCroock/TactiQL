import tactiql from '@tactiql/vite-plugin';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

// The app's own tests (`pnpm test`): compiled by the tactiql plugin as the app is.
export default defineConfig({
  plugins: [tactiql(), react()],
  test: {
    include: ['test/**/*.test.tsx'],
    environment: 'happy-dom',
    // The exchange and `src/client.ts` must load the same copy of `graphql`: left to Node.js, the exchange loads another.
    server: { deps: { inline: ['@urql/exchange-execute'] } },
  },
});
