import { withTactiql } from '@tactiql/next';

export default withTactiql({
  // A build of its own per bundler (see e2e/countries.test.ts).
  distDir: process.env.NEXT_DIST_DIR ?? '.next',
  agentRules: false,
  experimental: { agentUpgrade: false },
});
