// The compiler follows no call into @tactiql/runtime: an app has it as a package (its declarations), and a project that
// compiles it from source has its published files as a package's too (`isOwnPackagePath`). That is sound only while no
// value the runtime exports reads a field of the schema data it is handed: such a read would be one no operation
// fetches, in every app. This pins, for each exported value, what it takes of an app's data and why it reads no field.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const runtime = join(import.meta.dirname, '..', '..', 'runtime');

/**
 * Each value the runtime's entries export, by name: `none:` takes no query result nor part of one; `result:` may be
 * handed one, and reads none of its schema fields (why). A new export is added here only with that said; one that
 * reads fields of data it is handed is followed by the compiler (or the data it reads fetched) before it ships.
 */
const EXPORTS: Readonly<Record<string, string>> = {
  // Clients, definitions, operations and their artifacts.
  afterCacheExchange: 'none: an exchange for the client',
  artifactOf: 'none: a document',
  compactArtifact: 'none: an artifact the compiler made',
  connect: 'none: a client or its options',
  defineQuery: 'none: an artifact and functions the compiler made',
  definePages: 'none: an artifact and functions the compiler made',
  fetchQuery: 'none: a definition and its variables',
  installFeeds: 'none: nothing (fills the feeds slot of the runtime)',
  installMutations: 'none: nothing (fills the mutations slot of the runtime)',
  installLists: 'none: nothing (fills the lists slot of the runtime)',
  installPatches: 'none: nothing (fills the patches slot of the runtime)',
  installNames: 'none: nothing (fills the names slot of the runtime)',
  installLater: 'none: nothing (fills the parts slot of the runtime)',
  installLazyCode: 'none: an artifact and imports the compiler wrote',
  installApiCalls: 'none: nothing (fills the api calls slot of the runtime)',
  normalizedCache:
    "none: Graphcache's options or exchange (what it caches is keyed by the config's graphcache, whose key fields every operation fetches)",
  rejectPartialQueries: 'none: a client exchange that checks the response envelope and reads no schema field',
  persistedHash: 'none: a document',
  toDocument: 'none: an artifact',
  withTypenames: 'none: an artifact and an operation context',
  noClient: 'none: names for an error message',
  notCompiled: 'none: a name for an error message',
  setRuntimeGuard: 'none: a flag',
  ownFields: 'none: names the compiler writes',
  temporaryId: 'none',
  isTemporaryKey: 'none: a key, a string the app chose',
  startQuery: 'none: the generated module starts operations with it, by artifact and variables',
  startMutation: 'none: the generated module starts operations with it, by artifact and variables',
  startSubscription: 'none: the generated module starts operations with it, by artifact and variables',
  startPages: 'none: the generated module starts operations with it, by artifact and variables',
  useAction: 'none: a function of the app, which the compiler follows where it is written',
  Provider: 'none: the client, for urql',
  Hydrate: "none: the request's api, an endpoint and children",
  hydrationStream:
    "none: options (a nonce); it sends what the render's clients fetched, never reading a result's fields",
  QueryBoundary: 'none: children and what to show while they load or fail',
  Later: 'none: children and what to show while they load or fail',
  QueryError: 'none: an error class',
  FeedError: 'none: an error class',
  useInsertHTML: 'none',
  afterResponse: 'none: a callback',
  currentRender: 'none',
  rendersInStream: 'none: a constant',
  requestSignal: 'none',
  // What may be handed a result, or a part of one.
  refetch: 'result: finds the query behind it (againTarget, a WeakMap of results), reads no member',
  errorsOf: 'result: finds the query behind it (againTarget, a WeakMap of results), reads no member',
  isStale: 'result: finds the query behind it (againTarget, a WeakMap of results), reads no member',
  isRefreshing: 'result: finds the query behind it (againTarget, a WeakMap of results), reads no member',
  again: 'result: the compiler emits the call, with the keys to read of `source`, which it reads where it emits it',
  verifyArguments: "result: the compiler emits the call; reads the guard's WeakMaps of the receiver, no member",
  verifyHeld: "result: the compiler emits the call; reads the guard's WeakMaps of what is held, no member",
  unguarded: 'result: the object the guard wraps (a WeakMap), no member',
  guardSnapshot: 'result: wraps server data in the guard, which reads nothing until the app does (then as any read)',
  isDefinition:
    'result: tests read, variables and artifact for functions: a result is never a definition whatever they hold',
  isFeedDefinition: 'result: as isDefinition, and pages, next and previous',
  // Tests.
  mock: 'none: fixture data the test writes, which it wraps to answer reads',
  mockLive: 'none: a live query and fixture data the test writes',
  restoreLive: 'none',
  networkError: 'none: an error for a fixture',
  resetHydration: 'none',
  bindMockClient: 'none: the schema table the compiler made',
  mockClientOf: 'none: fixtures the test writes',
  lineOf: 'none: an entry of the request log',
  requestLog: 'none: a client',
  REQUEST_REASONS: 'none: a constant',
};

describe("the runtime's exports", () => {
  it("each says what it takes of an app's data, and none reads a field of a result it is handed", async () => {
    const manifest = JSON.parse(readFileSync(join(runtime, 'package.json'), 'utf8')) as {
      exports: Record<string, unknown>;
    };
    const entries = Object.keys(manifest.exports)
      .filter((entry) => entry !== './package.json')
      .map((entry) => (entry === '.' ? 'index' : entry.slice(2)));
    expect(entries.length).toBeGreaterThan(5);
    const exported = new Set<string>();
    for (const entry of entries) {
      const module = (await import(join(runtime, 'src', `${entry}.ts`))) as Record<string, unknown>;
      for (const name of Object.keys(module)) exported.add(name);
    }
    const unsaid = [...exported].filter((name) => !Object.hasOwn(EXPORTS, name)).sort();
    expect(
      unsaid,
      'a new export of the runtime: say what it takes of app data (none:), or, if it may be handed a result, that it reads ' +
        'none of its fields (result:). One that reads fields of data it is handed must be followed by the compiler, which follows no ' +
        'call into the runtime, or exempted by name with the reason its reads need no field fetched',
    ).toEqual([]);
    expect(
      Object.keys(EXPORTS).filter((name) => !exported.has(name)),
      'rows for values the runtime no longer exports',
    ).toEqual([]);
    for (const [name, said] of Object.entries(EXPORTS)) expect(said, name).toMatch(/^(none|result)(: |$)/);
  });
});
