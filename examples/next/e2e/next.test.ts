/**
 * The Next.js example, built and served, with Turbopack and with webpack. Heavy (a dozen
 * builds and dev servers): it runs with `pnpm test:e2e` in this directory, not in the
 * repository's `pnpm test`.
 *
 * The browser is happy-dom running the client bundle Next serves: hydration, clicks, and the
 * requests the tab makes (the GraphQL server's log, `GET /graphql`).
 *
 * This file is the one entry: it writes the fixture routes, holds the hooks of the whole run,
 * and names each describe; the tests are in `next/`, a module per subject, each a function this
 * file calls inside its describe. CI cuts this file into parts by its tests' names
 * (scripts/ci/timings.json), so a test keeps its name, its describe and its place here. `vitest
 * list --staticParse=false` lists them: the default listing reads this file alone, and sees none.
 */
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect } from 'vitest';
import { GENERATED } from './generated';
import { cacheComponents } from './next/cache-components';
import { nextDev } from './next/dev';
import { notesOnTheFixtures, writeFixtures } from './next/fixtures';
import { ownTsconfigs, removeOwnTsconfigs, root, running, runningDev, status, statusBefore, timings } from './next/harness';
import { lazyCodeOnStart } from './next/lazy-code';
import { laterOnStart } from './next/later-tab';
import { pagesOnStart, streamedPromise } from './next/pages';
import { sharedCompiler } from './next/shared-compiler';
import { operationsSnapshot } from './next/snapshot';
import { builtAgain, builtAndStarted } from './next/start';
import { nothingOfTheServersOptionsOnStart, visitorsOnStart } from './next/visitors';

// Before the first test (not as the file loads): a run whose -t matches nothing writes none.
beforeAll(writeFixtures);

// A test that timed out leaves its server running, and `next dev` refuses a second server in
// the same directory: stop it before the next test starts.
afterEach(async () => {
  for (const server of [...runningDev]) await server.stop();
});

afterAll(async () => {
  for (const server of [...running]) await server.stop();
  for (const path of GENERATED) rmSync(join(root, path), { recursive: true, force: true });
  console.log(timings.join('\n'));
  // Everything the run touched is as it found it: git says the same of those files.
  expect(status()).toBe(statusBefore);
  // The tsconfigs of the run's build directories go with it.
  removeOwnTsconfigs();
  expect(ownTsconfigs(), "the build directories' tsconfigs").toEqual([]);
});

describe('the operations snapshot the example commits', operationsSnapshot);

describe('notes on the fixtures', notesOnTheFixtures);

describe('the shared compiler of a Turbopack build', sharedCompiler);

describe.each(['turbopack', 'webpack'] as const)('next build and next start (%s)', (bundler) => {
  // One server and one tab for the describe, which the first test starts: the tests after it
  // run in this order, by subject, and the last two build again.
  const app = builtAndStarted(bundler);
  streamedPromise(app);
  nothingOfTheServersOptionsOnStart(app);
  laterOnStart(app);
  visitorsOnStart(app);
  pagesOnStart(app);
  lazyCodeOnStart(bundler, app);
  builtAgain(bundler, app);
});

describe.each(['turbopack', 'webpack'] as const)('next build with Cache Components (%s)', cacheComponents);

describe.each(['turbopack', 'webpack'] as const)('next dev (%s)', nextDev);
