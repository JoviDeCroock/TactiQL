/**
 * What the shared app (`fixtures/app`) compiles to, on both checkers. The project is compiled once for all of it; the tests are
 * in `compiler/`, a file per subject.
 */
import { describe } from 'vitest';
import type { BackendName } from '../src/index.ts';
import { ambientValues } from './compiler/ambient-values.ts';
import { callbacks } from './compiler/callbacks.ts';
import { components } from './compiler/components.ts';
import { definitions } from './compiler/definitions.ts';
import { feeds } from './compiler/feeds.ts';
import { fragmentArguments } from './compiler/fragment-arguments.ts';
import { hooks } from './compiler/hooks.ts';
import { manifest } from './compiler/manifest.ts';
import { mutationsAndSubscriptions } from './compiler/mutations-and-subscriptions.ts';
import { queries } from './compiler/queries.ts';
import { values } from './compiler/values.ts';
import { createSuite } from './compiler/suite.ts';

describe.each<BackendName>(['typescript', 'tsrs'])('compiler on %s', (backend) => {
  const suite = createSuite(backend);
  queries(suite);
  fragmentArguments(suite);
  mutationsAndSubscriptions(suite);
  values(suite);
  callbacks(suite);
  hooks(suite);
  ambientValues(suite);
  components(suite);
  feeds(suite);
  definitions(suite);
  manifest(suite);
});
