import { withNogql } from '@nogql/next';

export default withNogql(
  {
    // A build of its own, so that a test can build with webpack and with Turbopack side by side.
    distDir: process.env.NEXT_DIST_DIR ?? '.next',
    // `next dev` would write an AGENTS.md here.
    agentRules: false,
    experimental: { agentUpgrade: false },
    // The end-to-end tests' Cache Components builds, whose routes are the `*.cc.tsx` files they
    // write (see e2e/next.test.ts).
    ...(process.env.NOGQL_E2E_CACHE_COMPONENTS === '1' ? { cacheComponents: true, pageExtensions: ['cc.tsx', 'cc.ts'] } : {}),
  },
  // The end-to-end tests add routes of their own: their operations stay out of the committed
  // snapshot (nogql.operations.graphql), which next dev keeps current otherwise.
  { snapshot: process.env.NOGQL_E2E !== '1' },
);
