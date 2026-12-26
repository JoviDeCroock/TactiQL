/**
 * QA13: what the tests of this directory share. A page is rendered as a server that streams does
 * (`asServer`: no `window`, React's `renderToPipeableStream`, the scripts the inserted HTML sends
 * ahead of each flush), then hydrated in a DOM (happy-dom) from those flushes, as
 * `later-server.test.ts` does, in one test: each test makes the server's output it hydrates.
 *
 * A test file that imports this mocks `@tactiql/runtime/insert-html` first (see `insertMock`).
 */
import { PassThrough } from 'node:stream';
import { cacheExchange, fetchExchange, type Client, type Exchange } from '@urql/core';
import { createElement, type Context, type ReactNode } from 'react';
import { renderToPipeableStream } from 'react-dom/server';
import { connect, type CompiledDefinition } from '../../src/client.ts';
import { HydrateClient } from '../../src/hydrate-client.ts';
import type { BrowserClientConfig, ConnectOptions, HydrationPayload } from '../../src/hydration.ts';
import type { OperationArtifact } from '../../src/index.ts';
import { Later, Provider, startMutation, startQuery } from '../../src/react.ts';
import { todoPage } from '../later.ts';

// @ts-expect-error: only the test file's mock has it.
const { Inserting } = (await import('@tactiql/runtime/insert-html')) as {
  Inserting: Context<((render: () => unknown) => void) | undefined>;
};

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

/** One flush of a streaming render: its HTML, and the scripts inserted ahead of it (as Next.js does). */
export interface Flush {
  html: string;
  scripts: string[];
}

/**
 * Renders a tree as one request of a server whose renderer streams (see later-server.test.ts):
 * each flush React makes, with the scripts the inserted HTML sends ahead of it. `abort` is the
 * renderer's (the visitor left, or the server's own timeout).
 */
export function streamRequest(tree: ReactNode): {
  flushes: Flush[];
  flushed: (count: number) => Promise<void>;
  done: Promise<void>;
  abort: (reason?: unknown) => void;
  errors: unknown[];
} {
  const renders: (() => unknown)[] = [];
  const insert = (render: () => unknown) => void renders.push(render);
  const scripts = () =>
    renders
      .map((render) => render() as { props: { dangerouslySetInnerHTML: { __html: string } } } | null)
      .filter((element) => element !== null)
      .map((element) => element!.props.dangerouslySetInnerHTML.__html);
  const flushes: Flush[] = [];
  const errors: unknown[] = [];
  const waiting = new Set<() => void>();
  let html = '';
  const sink = new PassThrough();
  sink.setEncoding('utf8');
  sink.on('data', (text: string) => (html += text));
  const flush = () => {
    if (!html) return;
    flushes.push({ html, scripts: scripts() });
    html = '';
    for (const check of [...waiting]) check();
  };
  Object.assign(sink, { flush });
  let abort: (reason?: unknown) => void = () => {};
  const done = new Promise<void>((resolve, reject) => {
    sink.on('end', () => {
      flush();
      // Next.js asks for inserted HTML once more when the stream ends (its head insertion's `flush`): what came since the last flush.
      const tail = scripts();
      if (tail.length) flushes.push({ html: '', scripts: tail });
      resolve();
    });
    sink.on('error', reject);
    const stream = renderToPipeableStream(createElement(Inserting.Provider, { value: insert }, tree), {
      onShellReady: () => void stream.pipe(sink),
      onShellError: reject,
      onError: (error) => void errors.push(error),
    });
    abort = (reason) => stream.abort(reason);
  });
  const flushed = (count: number) =>
    new Promise<void>((resolve, reject) => {
      const check = () => {
        if (flushes.length < count) return;
        waiting.delete(check);
        resolve();
      };
      waiting.add(check);
      check();
      done.then(() => {
        if (flushes.length < count)
          reject(new Error(`the render ended after ${flushes.length} flush(es); the test waited for flush ${count}`));
      }, reject);
    });
  return { flushes, flushed, done, abort, errors };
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

/** What React's streaming runtime does once a boundary's HTML arrived (`$RC`), see later-server.test.ts. */
export function reveal(container: Element): void {
  for (const script of [...container.querySelectorAll('script')]) script.remove();
  for (const segment of [...container.querySelectorAll('div[hidden][id^="S:"]')]) {
    const boundary = container.querySelector(`template[id="B:${segment.id.slice(2)}"]`);
    segment.remove();
    if (!boundary) continue;
    const start = boundary.previousSibling as Comment & { _reactRetry?: () => void };
    const parent = boundary.parentNode!;
    let node: ChildNode | null = boundary;
    let depth = 0;
    while (node) {
      if (node.nodeType === 8) {
        const data = (node as Comment).data;
        if (data === '/$') {
          if (depth === 0) break;
          depth--;
        } else if (data === '$' || data === '$?' || data === '$!') depth++;
      }
      const next: ChildNode | null = node.nextSibling;
      parent.removeChild(node);
      node = next;
    }
    while (segment.firstChild) parent.insertBefore(segment.firstChild, node);
    start.data = '$';
    start._reactRetry?.();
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
