import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { withTactiql } from '@tactiql/next';

const distDir = process.env.NEXT_DIST_DIR ?? '.next';
// A build directory of its own (the end-to-end tests', a measurement's) reads a tsconfig of its
// own, ignored by git: Next.js adds the types of the build directory it runs to the tsconfig it
// reads, unless that tsconfig extends another. This one extends the committed tsconfig.json
// (which lists .next's types) and lists the directory's. Next.js runs in this directory.
const tsconfigPath = distDir === '.next' ? undefined : `tsconfig.dist-${distDir.replace(/[^A-Za-z0-9-]+/g, '-').replace(/^-+/, '')}.json`;
if (tsconfigPath) {
  const { include } = JSON.parse(readFileSync(join(process.cwd(), 'tsconfig.json'), 'utf8')) as { include: string[] };
  const own = { extends: './tsconfig.json', include: [...include, `${distDir}/types/**/*.ts`, `${distDir}/dev/types/**/*.ts`] };
  writeFileSync(join(process.cwd(), tsconfigPath), JSON.stringify(own, null, 2) + '\n');
}

export default withTactiql(
  {
    // A build of its own, so that a test can build with webpack and with Turbopack side by side.
    distDir,
    ...(tsconfigPath ? { typescript: { tsconfigPath } } : {}),
    // `next dev` would write an AGENTS.md here.
    agentRules: false,
    experimental: { agentUpgrade: false },
    // The end-to-end tests' Cache Components builds, whose routes are the `*.cc.tsx` files they
    // write (see e2e/next/fixtures.ts).
    ...(process.env.TACTIQL_E2E_CACHE_COMPONENTS === '1' ? { cacheComponents: true, pageExtensions: ['cc.tsx', 'cc.ts'] } : {}),
    // The end-to-end tests' dev servers poll for the files they write: macOS delivers file
    // events late, or not at all, while many processes watch (webpack and Turbopack alike).
    ...(process.env.TACTIQL_E2E === '1' ? { watchOptions: { pollIntervalMs: 500 } } : {}),
  },
  // The end-to-end tests add routes of their own: their operations stay out of the committed
  // snapshot (tactiql.operations.graphql), which next dev keeps current otherwise; a test that
  // compares the snapshots of two runs turns it on (TACTIQL_E2E_SNAPSHOT) and puts the file back.
  { snapshot: process.env.TACTIQL_E2E !== '1' || process.env.TACTIQL_E2E_SNAPSHOT === '1' },
);
