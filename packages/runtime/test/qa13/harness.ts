/**
 * QA13: what the tests of this directory share. A page is rendered as a server that streams does
 * (`asServer`: no `window`, React's `renderToPipeableStream`, the scripts the inserted HTML sends
 * ahead of each flush), then hydrated in a DOM (happy-dom) from those flushes, as
 * `later-server.test.ts` does, in one test: each test makes the server's output it hydrates.
 *
 * A test file that imports this mocks `@tactiql/runtime/insert-html` with insert-html-mock.ts.
 */
import { PassThrough } from 'node:stream';
import { cacheExchange, fetchExchange, type Client, type Exchange } from '@urql/core';
import { act, createElement, type ReactNode } from 'react';
import { renderToPipeableStream } from 'react-dom/server';
import { untilSteady } from '../../../../vitest.shared.ts';
import { connect, type CompiledDefinition } from '../../src/client.ts';
import { normalizedCache as graphcache } from '../../src/graphcache.ts';
import { HydrateClient } from '../../src/hydrate-client.ts';
import type { BrowserClientConfig, ConnectOptions, HydrationPayload } from '../../src/hydration.ts';
import type { OperationArtifact } from '../../src/index.ts';
import { Later, Provider, startMutation, startQuery } from '../../src/react.ts';
import { afterCacheExchange } from '../../src/reasons.ts';
import { streamRequest as streamed, type Flush } from '../html-pass.ts';
import { todoPage } from '../later.ts';
import { quiet } from '../scenarios.ts';

export { reveal, type Flush } from '../html-pass.ts';

/** `defineQuery((query, id: string) => query.todo({ id }))` over an operation, for `api.fetch` and `api.preload`. */
export const definitionOf = (artifact: OperationArtifact): CompiledDefinition => ({
  arity: 1,
  artifact,
  variables: (id) => [{ id }, id],
  read: (data) => data,
});
export const page = definitionOf(todoPage);

export type Data = {
  todo: { text: string; comments: { body: string }[]; note?: string | null };
  viewer: { name: string };
};

export const COMMENTS = [
  ['comments', '*', 'body'],
  ['comments', '*', 'id'],
];

/** What the page's last render had, for a test to act on. */
export const seen: {
  data?: Data;
  retry?: () => void;
  mutate?: (artifact: unknown, name: string, variables: object, options?: object) => Promise<unknown>;
  texts: string[];
  renders: number;
} = { texts: [], renders: 0 };

function Comments({ todo }: { todo: Data['todo'] }) {
  return createElement(
    'ul',
    null,
    ...todo.comments.map((comment) => createElement('li', { key: comment.body }, comment.body)),
  );
}

/** The todo's page: its text and the viewer with the first part, the comments in a `<Later>`. */
export function TodoPage({ id, options }: { id: string; options?: object }) {
  const data = startQuery(todoPage, { id }, options as never) as Data;
  seen.data = data;
  seen.renders++;
  seen.texts.push(
    `${data.todo.text}${'comments' in (JSON.parse(JSON.stringify(data.todo)) as object) ? '' : ' (no comments)'}`,
  );
  return createElement(
    'article',
    null,
    createElement('h1', null, `${data.todo.text};`),
    createElement('span', null, `viewer ${data.viewer.name};`),
    createElement(Later, {
      pending: createElement('p', null, 'Loading comments…'),
      fallback: (error: Error, retry: () => void) => {
        seen.retry = retry;
        return `failed: ${error.message}`;
      },
      $parts: [{ label: 'TodoPage_Comments', of: data.todo, has: COMMENTS }],
      children: createElement(Comments, { todo: data.todo }),
    } as never),
  );
}

/** Renders nothing: the page's mutations. */
export function Mutator() {
  seen.mutate = startMutation() as never;
  return null;
}

export const config: BrowserClientConfig = {
  url: '/graphql',
  serverUrl: 'http://localhost/graphql',
  preferGetMethod: false,
};

export const caches: [string, () => Exchange[]][] = [
  ['document cache', () => [cacheExchange]],
  ['Graphcache', () => [graphcache()]],
  ['Graphcache, afterCacheExchange()', () => [graphcache(), afterCacheExchange()]],
];

/** Looks until `check` passes, letting React work between looks, then checks again after a quiet `ms` (untilSteady). */
export const steady = (check: () => void, ms = 50) =>
  untilSteady(check, {
    timeout: 5_000,
    turn: () => act(async () => void (await quiet(2))),
    quiet: () => act(async () => void (await quiet(ms))),
  });

/** An api of `connect(options)` over a test server's `fetch`. */
export const apiOf = (
  fetch: typeof globalThis.fetch,
  options: { stream?: boolean; exchanges?: Exchange[]; signal?: ConnectOptions['signal'] } = {},
) =>
  connect({
    url: 'http://localhost/graphql',
    fetch,
    preferGetMethod: false,
    exchanges: [...(options.exchanges ?? [cacheExchange]), fetchExchange],
    ...(options.stream ? { stream: true } : {}),
    ...(options.signal ? { signal: options.signal } : {}),
  });

/** The tree of a page under `<Hydrate>` (its client component), under the app's Provider. */
export const under = (
  client: Client,
  children: ReactNode,
  results: HydrationPayload['results'] = {},
  more: object = {},
) =>
  createElement(
    Provider,
    { value: client },
    createElement(HydrateClient, { config, results, sentAt: Date.now(), ...more }, children),
  );

/** `streamRequest` of html-pass.ts with the render's errors, which its `done` does not reject on. */
export function streamRequest(tree: ReactNode) {
  const errors: unknown[] = [];
  return { ...streamed(tree, (error) => errors.push(error)), errors };
}

const DOM_KEYS = ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event'] as const;
let dom: Record<string, PropertyDescriptor> | undefined;
/** `document.readyState`, the test's: `loading` while the page's stream is open. */
export const pageState = { ready: 'complete' };

/** A DOM for the browser half (happy-dom), once per file. */
export async function installDOM(): Promise<void> {
  if (dom) return;
  const { Window } = await import('happy-dom');
  const window = new Window({ url: 'http://localhost/' });
  dom = {};
  for (const key of DOM_KEYS) {
    dom[key] = { value: key === 'window' ? window : (window as never)[key], configurable: true, writable: true };
    Object.defineProperty(globalThis, key, dom[key]!);
  }
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  Object.defineProperty(document, 'readyState', { configurable: true, get: () => pageState.ready });
}

/** Runs `run` as a server does: without `window` and `document` (tactiql's `onServer()`), then puts the DOM back. */
export async function asServer<T>(run: () => Promise<T>): Promise<T> {
  if (!dom) return run();
  for (const key of DOM_KEYS) delete (globalThis as Record<string, unknown>)[key];
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false;
  try {
    return await run();
  } finally {
    // The server's renderer leaves the context values of its last render in place: a render without providers takes them back.
    await new Promise<void>((resolve) => {
      const stream = renderToPipeableStream(createElement('p'), {
        onAllReady: () => (stream.pipe(new PassThrough().resume()), resolve()),
      });
    });
    for (const key of DOM_KEYS) Object.defineProperty(globalThis, key, dom[key]!);
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  }
}

/** Runs the scripts of a flush, as the browser does when they arrive. */
export const runScripts = (flush: Flush) => {
  for (const script of flush.scripts) new Function(script)();
};

/** Forgets what earlier tests' scripts left in the page's list. */
export const newPage = () => {
  delete (globalThis as Record<symbol, unknown>)[Symbol.for('tactiql.streamed')];
  seen.texts = [];
  seen.renders = 0;
  seen.data = undefined;
  seen.retry = undefined;
};

/** The `tactiql:` lines a spy on `console.error` or `console.warn` heard. */
export const tactiqlLines = (spy: { mock: { calls: unknown[][] } }) =>
  spy.mock.calls.map((call) => String(call[0])).filter((line) => line.startsWith('tactiql:'));
