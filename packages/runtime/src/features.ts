/**
 * The features an app loads only where it uses them: the core has a slot for each, and the
 * feature's module fills it when it is installed. Code the compiler writes installs a feature in
 * the module whose operations need it (`installFeeds()` above a feed's operation), so a bundler
 * puts the feature in the chunk of the screen that uses it, and an app that never uses it does
 * not ship it. Entry points the compiler does not write (`@tactiql/runtime/testing`) install
 * what they need themselves.
 *
 * One slot per runtime: the React, Preact and signals entries share this module, so a feature
 * installed once serves all of them, and installing it again (a module run again by a hot
 * update, two entries) keeps the first.
 */
import type { OperationResult } from '@urql/core';
import type { createPages } from './pages.ts';
import type { Calls } from './calls.ts';
import type { ApiCalls } from './client.ts';
import type { Lists } from './list-overlays.ts';
import type { Parts } from './parts.ts';
import type { MutationStore } from './views.ts';
import type { Values } from './written-values.ts';

export interface Features {
  /** Feeds: `startPages()`, `definePages()` read by `api.live()`. Filled by `installFeeds()` of `@tactiql/runtime/feeds`. */
  pages?: typeof createPages;
  /**
   * The store of mutations, subscription events and `api.accept()`: what patches the screen and
   * decides what to ask again. Filled by `installMutations()` of `@tactiql/runtime/mutations`.
   */
  store?: MutationStore;
  /** The calls of mutations and subscriptions (calls.ts): filled by `installMutations()` with the store. */
  calls?: Calls;
  /**
   * The lists of `insert` and `remove`: what puts an object in a list and takes it out while a
   * mutation runs, or with a subscription's events. Filled by `installLists()` of `@tactiql/runtime/lists`.
   */
  lists?: Lists;
  /**
   * The values a call writes, its optimistic value and `patch`: shown while the mutation runs.
   * Filled by `installPatches()` of `@tactiql/runtime/patches`.
   */
  patches?: Values;
  /**
   * What only a normalized cache needs (Graphcache's quirks, the config's directive values kept
   * apart): filled by `normalizedCache()` of `@tactiql/runtime/graphcache`.
   */
  normalized?: NormalizedCache;
  /**
   * The api's calls outside a render: `api.preload()`, `api.pages()`, `api.watch()`,
   * `api.setDirectives()`. Filled by `installApiCalls()` of `@tactiql/runtime/api-calls`.
   */
  api?: ApiCalls;
  /** Gives fields sent under response keys of their own their names back in a result (names.ts). Filled by `installNames()` of `@tactiql/runtime/names`. */
  names?: (names: Readonly<Record<string, string>>, result: OperationResult) => void;
  /** `<Later>`'s parts: what follows a response in parts (parts.ts). Filled by `installLater()` of `@tactiql/runtime/later`. */
  parts?: Parts;
  /** Loads the code of a query's lazy components as it is asked (lazy-code.ts). Filled by `installLazyCode()` of `@tactiql/runtime/lazy-code`. */
  code?: (artifact: object, variables: Readonly<Record<string, unknown>>) => void;
  /**
   * What a client made by `connect(options)` (createClient in hydration.ts) holds of a server's
   * answers: filled as createClient makes its first client. Any other client holds none, so a
   * view of it reads nothing restored (see hydration-reads.ts).
   */
  hydration?: HydrationReads;
}

/** The reads of a client's hydration record (hydration.ts): what a server rendered and streamed for it. */
export interface HydrationReads {
  isRestored(client: object, key: number, hydrating?: boolean): boolean;
  streams(client: object): boolean;
  canAnswer(client: object): boolean;
  answerWith(client: object, result: object): boolean;
}

/** The normalized cache's part of the runtime (see graphcache.ts). */
export interface NormalizedCache {
  /** Whether the exchange holds back the teardown of the key's request on its way until its answer is in (isolation.ts `withholds`). */
  withholds(client: object, key: number): boolean;
}

export const features: Features = {};

/**
 * A feature used without being installed: compiled code installs it, so the code that got here
 * was not compiled by tactiql, or by an older version (a stale build). Thrown in production too:
 * without the feature the call cannot do what it says.
 */
export function notInstalled(call: string, entry: string, install: string): Error {
  return new Error(
    `tactiql: ${call} needs ${entry}, which is not loaded. Code the tactiql compiler writes imports it where it is used ` +
      `(${install}), so this call did not go through the compiler, or went through an older one (a stale build cache: ` +
      `restart the dev server, or clear the bundler's cache). Code that is not compiled can install it itself: ` +
      `import { ${install.replace(/\(\)$/, '')} } from '${entry}'; ${install};`,
  );
}
