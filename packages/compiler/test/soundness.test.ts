/**
 * Soundness: code that compiles without diagnostics fetches every field it reads and
 * sends the variable values the source computes. Each fixture under
 * `fixtures/soundness/src/soundness/` (and `fixtures/app/src/soundness/`, for the few other
 * tests read too) is compiled, then run against a GraphQL server built from the fixture
 * schema, with the development guard on: a read the document does not select throws, as it
 * would in a dev session.
 * The projects are compiled once per checker for all of it; the tests are in `soundness/`, a file per subject.
 */
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { afterAll, describe, it } from 'vitest';
import { resolveConfig, writeSchemaModule, type BackendName } from '../src/index.ts';
import { closeJsxParser } from './jsxCalls.ts';
import { compileLimit } from '../../../vitest.shared.ts';
import { own } from './soundness/projects.ts';
import { actionsAndHooks } from './soundness/actions-and-hooks.ts';
import { anyPlaces } from './soundness/any-places.ts';
import { callArguments } from './soundness/arguments.ts';
import { captures } from './soundness/captures.ts';
import { containers } from './soundness/containers.ts';
import { feeds } from './soundness/feeds.ts';
import { functionsHeld } from './soundness/functions-held.ts';
import { genericFunctions } from './soundness/generic-functions.ts';
import { guards } from './soundness/guards.ts';
import { hoisting } from './soundness/hoisting.ts';
import { later } from './soundness/later.ts';
import { libraries } from './soundness/libraries.ts';
import { methods } from './soundness/methods.ts';
import { mutationResults } from './soundness/mutation-results.ts';
import { packageObjects } from './soundness/package-objects.ts';
import { partialTypes } from './soundness/partial-types.ts';
import { presence } from './soundness/presence.ts';
import { registries } from './soundness/registries.ts';
import { state } from './soundness/state.ts';
import { tablesAndCharts } from './soundness/tables-and-charts.ts';
import { wholeProject } from './soundness/whole-project.ts';
import { writes } from './soundness/writes.ts';
import { createSuite } from './soundness/suite.ts';

// JSX as calls of `$h(type, props, ...children)`, for `runProgram`: see jsxCalls.ts (the TypeScript parser finds it).
afterAll(closeJsxParser);

// Every fixture is code an app could compile, the suggested fixes (the *Advised and *Advice modules) among them: a type
// error would have the analysis answer for code no app has. One checker, once: the outcome is tsc's, not the analysis'.
it(
  'type checks every fixture, the suggested fixes among them, against the generated module',
  { timeout: compileLimit(3) },
  () => {
    writeSchemaModule(resolveConfig({ root: own, schema: 'schema.graphql' }));
    const tsc = join(import.meta.dirname, '../../../node_modules/typescript/bin/tsc');
    execFileSync(process.execPath, [tsc, '-p', join(own, 'tsconfig.json')], { stdio: 'inherit' });
  },
);

describe.each<BackendName>(['typescript', 'tsrs'])('soundness on %s', (backend) => {
  const suite = createSuite(backend);
  callArguments(suite);
  functionsHeld(suite);
  mutationResults(suite);
  later(suite);
  state(suite);
  presence(suite);
  registries(suite);
  hoisting(suite);
  methods(suite);
  containers(suite);
  anyPlaces(suite);
  packageObjects(suite);
  writes(suite);
  libraries(suite);
  tablesAndCharts(suite);
  partialTypes(suite);
  guards(suite);
  captures(suite);
  genericFunctions(suite);
  actionsAndHooks(suite);
  feeds(suite);
  wholeProject(suite);
});
