/**
 * `<Later>` on the server. A plain server client renders the complete result, never a first
 * part: what `api.fetch` and `api.preload` give, and what the HTML pass streams for
 * `<Hydrate>` (the script ahead of the HTML, as Next.js's `useServerInsertedHTML` inserts it),
 * is the response once complete; the browser hydrates that HTML from it without asking again.
 * A server client whose renderer streams (`connect({ stream: true })`) renders the first part
 * with each `<Later>`'s `pending`, and the part's HTML in a later flush, each with the script
 * the browser hydrates it from. The server half runs first, without a DOM, as a server does
 * (see hydrate-stream.test.ts).
 */
import { execFile } from 'node:child_process';
import { PassThrough } from 'node:stream';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import {
  cacheExchange,
  createRequest,
  fetchExchange,
  type Client,
  type Exchange,
  type OperationResult,
} from '@urql/core';
import { normalizedCache as graphcache } from '../src/graphcache.ts';
import { createElement, Suspense, use, type ReactNode } from 'react';
import { renderToPipeableStream, renderToString } from 'react-dom/server';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { connect, type CompiledDefinition } from '../src/client.ts';
import { HydrateClient } from '../src/hydrate-client.ts';
import { followRest, restore, takeHydration, type SentResult } from '../src/hydration.ts';
import { now } from '../src/clock.ts';
import { toDocument } from '../src/index.ts';
import type { BrowserClientConfig, HydrationPayload } from '../src/hydration.ts';
import { Later, Provider, refetch, startMutation, startQuery } from '../src/react.ts';
import { h } from 'preact';
import { Suspense as PreactSuspense } from 'preact/compat';
import { Later as PreactLater, Provider as PreactProvider, startQuery as preactStartQuery } from '../src/preact.ts';
import { afterCacheExchange } from '../src/reasons.ts';
import { lineOf, requestLog, resetHydration } from '../src/testing.ts';
import { createDeferServer, gate } from './incremental.ts';
import { forgetUnstreamedNote } from '../src/html-stream.ts';
import { todoPage, todoPageAlone } from './later.ts';
import { until } from './scenarios.ts';

afterEach(resetHydration);

/** The framework's way to insert HTML: one per request, in a context, as Next.js gives it (`ServerInsertedHTMLContext`). */
vi.mock('@tactiql/runtime/insert-html', async () => {
  const { createContext, useContext } = await import('react');
  const Inserting = createContext<((render: () => unknown) => void) | undefined>(undefined);
  return { Inserting, useInsertHTML: () => useContext(Inserting) };
});
// @ts-expect-error: only the mock above has it.
const { Inserting } = (await import('@tactiql/runtime/insert-html')) as {
  Inserting: import('react').Context<((render: () => unknown) => void) | undefined>;
};

/** `defineQuery((query, id: string) => query.todo({ id }))` over the page's operation, for `api.fetch` and `api.preload`. */
const page: CompiledDefinition = {
  arity: 1,
  artifact: todoPage,
  variables: (id) => [{ id }, id],
  read: (data) => data,
};

type Data = { todo: { text: string; comments: { body: string }[] }; viewer: { name: string } };

function Comments({ todo }: { todo: Data['todo'] }) {
  return createElement(
    'ul',
    null,
    ...todo.comments.map((comment) => createElement('li', { key: comment.body }, comment.body)),
  );
}
function TodoPage({ id }: { id: string }) {
  const data = startQuery(todoPage, { id }) as Data;
  return createElement(
    'article',
    null,
    createElement('h1', null, `${data.todo.text};`),
    createElement('span', null, `viewer ${data.viewer.name};`),
    createElement(Later, {
      pending: createElement('p', null, 'Loading comments…'),
      fallback: (error: Error) => `failed: ${error.message}`,
      $parts: [
        {
          label: 'TodoPage_Comments',
          of: data.todo,
          has: [
            ['comments', '*', 'body'],
            ['comments', '*', 'id'],
          ],
        },
      ],
      children: createElement(Comments, { todo: data.todo }),
    } as never),
  );
}

/** The page whose part a retry asks alone (`todoPageAlone`), its fallback a button that retries. */
function TodoPageAlone({ id }: { id: string }) {
  const data = startQuery(todoPageAlone, { id }) as Data;
  return createElement(
    'article',
    null,
    createElement('h1', null, `${data.todo.text};`),
    createElement('span', null, `viewer ${data.viewer.name};`),
    createElement(Later, {
      pending: createElement('p', null, 'Loading comments…'),
      fallback: (error: Error, retry: () => void) =>
        createElement('button', { onClick: retry }, `failed: ${error.message}`),
      $parts: [
        {
          label: 'TodoPage_Comments',
          of: data.todo,
          has: [
            ['comments', '*', 'body'],
            ['comments', '*', 'id'],
          ],
        },
      ],
      children: createElement(Comments, { todo: data.todo }),
    } as never),
  );
}

const config: BrowserClientConfig = { url: '/graphql', serverUrl: 'http://localhost/graphql', preferGetMethod: false };
const clientOf = (fetch: typeof globalThis.fetch, stream?: boolean): Client =>
  connect({
    url: 'http://localhost/graphql',
    fetch,
    preferGetMethod: false,
    exchanges: [cacheExchange, fetchExchange],
    ...(stream ? { stream } : {}),
  }).client;
const boundary = (client: Client) =>
  createElement(
    Provider,
    { value: client },
    createElement(
      HydrateClient,
      { config, results: {}, sentAt: Date.now() },
      createElement(Suspense, { fallback: 'loading' }, createElement(TodoPage, { id: 't1' })),
    ),
  );
/**
 * The page under `<Hydrate>` with nothing around it: the shell is the page with its first part.
 * `framed`: in `Frame`, a second reader of its query, under the `<Hydrate>` or above it.
 */
const page_ = (
  client: Client,
  results: HydrationPayload['results'] = {},
  framed: false | 'under' | 'above' = false,
  Page = TodoPage,
) => {
  const hydrate = (children: ReactNode) =>
    createElement(HydrateClient, { config, results, sentAt: Date.now() }, children);
  const todo = createElement(Page, { id: 't1' });
  const tree =
    framed === 'above'
      ? createElement(Frame, { id: 't1' }, hydrate(todo))
      : hydrate(framed ? createElement(Frame, { id: 't1' }, todo) : todo);
  return createElement(Provider, { value: client }, tree);
};

function FrameComments({ todo }: { todo: Data['todo'] }) {
  return createElement('span', null, `frame ${todo.comments.length} comments;`);
}
/** A component around the page that reads the page's query too (a layout of the route): it shows the first part, and its own <Later> the part. */
function Frame({ id, children }: { id: string; children?: ReactNode }) {
  const data = startQuery(todoPage, { id }) as Data;
  return createElement(
    'section',
    null,
    createElement('h2', null, `frame ${data.todo.text};`),
    createElement(Later, {
      pending: createElement('p', null, 'frame pending;'),
      fallback: (error: Error) => `frame failed: ${error.message}`,
      $parts: [
        {
          label: 'TodoPage_Comments',
          of: data.todo,
          has: [
            ['comments', '*', 'body'],
            ['comments', '*', 'id'],
          ],
        },
      ],
      children: createElement(FrameComments, { todo: data.todo }),
    } as never),
    children,
  );
}

/** Renders a tree as one request of a server: its HTML, and the scripts its inserted HTML sent (see hydrate-stream.test.ts). */
function renderRequest(tree: ReactNode): Promise<{ html: string; scripts: string[] }> {
  const renders: (() => unknown)[] = [];
  const insert = (render: () => unknown) => void renders.push(render);
  const scripts = () =>
    renders
      .map((render) => render() as { props: { dangerouslySetInnerHTML: { __html: string } } } | null)
      .filter((element) => element !== null)
      .map((element) => element!.props.dangerouslySetInnerHTML.__html);
  const sent: string[] = [];
  return new Promise((resolve, reject) => {
    const sink = new PassThrough();
    let html = '';
    sink.setEncoding('utf8');
    sink.on('data', (text: string) => (html += text));
    sink.on('end', () => resolve({ html, scripts: sent }));
    sink.on('error', reject);
    const stream = renderToPipeableStream(createElement(Inserting.Provider, { value: insert }, tree), {
      onAllReady: () => {
        sent.push(...scripts());
        stream.pipe(sink);
      },
      onError: reject,
    });
  });
}

/** One flush of a streaming render: its HTML, and the scripts inserted ahead of it (as Next.js does). */
interface Flush {
  html: string;
  scripts: string[];
}

/**
 * Renders a tree as one request of a server whose renderer streams: each flush React makes
 * (`destination.flush()`, called after each), with the scripts the inserted HTML sends ahead
 * of it. `flushed(n)` resolves once there are n flushes, and rejects when the response ended
 * (or the render failed) before; `done` resolves once the response ended.
 */
function streamRequest(tree: ReactNode): {
  flushes: Flush[];
  flushed: (count: number) => Promise<void>;
  done: Promise<void>;
} {
  const renders: (() => unknown)[] = [];
  const insert = (render: () => unknown) => void renders.push(render);
  const scripts = () =>
    renders
      .map((render) => render() as { props: { dangerouslySetInnerHTML: { __html: string } } } | null)
      .filter((element) => element !== null)
      .map((element) => element!.props.dangerouslySetInnerHTML.__html);
  const flushes: Flush[] = [];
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
  const done = new Promise<void>((resolve, reject) => {
    sink.on('end', () => {
      flush();
      resolve();
    });
    sink.on('error', reject);
    const stream = renderToPipeableStream(createElement(Inserting.Provider, { value: insert }, tree), {
      onShellReady: () => void stream.pipe(sink),
      onShellError: reject,
      onError: reject,
    });
  });
  // A render that ends (or fails) before the flush a test waits for fails that wait at once.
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
  return { flushes, flushed, done };
}

/** What the HTML pass sent, for the browser half. */
const streamed: { html?: string; scripts?: string[] } = {};
/** What the HTML pass sent of the page in `Frame` (two readers of its query): complete, and flush by flush from a server that streams. */
const framedPage: { complete?: Flush; flushes?: Flush[]; above?: Flush[]; aboveComplete?: Flush } = {};
/** Whether a promise settled by now. */
const settled = async (promise: Promise<unknown>) => {
  let done = false;
  void promise.then(
    () => (done = true),
    () => (done = true),
  );
  await new Promise((resolve) => setTimeout(resolve, 0));
  return done;
};

describe('on the server', () => {
  it('api.fetch answers once the response is complete: the first part is no answer', async () => {
    const server = createDeferServer();
    const comments = gate();
    server.hold = () => comments.promise;
    const fetched = connect(clientOf(server.fetch)).fetch(page, 't1') as Promise<Data>;
    await until(() => expect(server.payloads[0]).toHaveLength(1));
    expect(await settled(fetched)).toBe(false);
    comments.release();
    expect((await fetched).todo.comments.map((comment) => comment.body)).toEqual(['hello']);
    expect(server.requests).toHaveLength(1);
  });

  it('api.preload settles once the response is complete, and the HTML pass renders from it without a request', async () => {
    const server = createDeferServer();
    const comments = gate();
    server.hold = () => comments.promise;
    const client = clientOf(server.fetch);
    const preloaded = connect(client).preload(page, 't1');
    await until(() => expect(server.payloads[0]).toHaveLength(1));
    expect(await settled(preloaded)).toBe(false);
    comments.release();
    await preloaded;
    const { html } = await renderRequest(boundary(client));
    expect(html).toContain('<li>hello</li>');
    expect(server.requests).toHaveLength(1);
  });

  it('the HTML pass renders the complete result (no pending), and its script sends that result', async () => {
    const server = createDeferServer();
    const comments = gate();
    server.hold = () => comments.promise;
    const rendered = renderRequest(boundary(clientOf(server.fetch)));
    await until(() => expect(server.payloads[0]).toHaveLength(1));
    comments.release();
    const { html, scripts } = await rendered;
    expect(html).toContain('<h1>first;</h1>');
    expect(html).toContain('<li>hello</li>');
    expect(html).not.toContain('Loading comments');
    expect(server.requests).toHaveLength(1);
    expect(scripts).toHaveLength(1);
    expect(scripts[0]).toContain('hello');
    Object.assign(streamed, { html, scripts });
  });

  it('two readers of the query (the page in a frame that reads it too): the HTML pass renders both from one request, complete', async () => {
    const server = createDeferServer();
    const { html, scripts } = await renderRequest(page_(clientOf(server.fetch), {}, 'under'));
    expect(html).toContain('frame 1 comments;');
    expect(html).toContain('<li>hello</li>');
    expect(html).not.toContain('pending');
    expect(server.requests).toHaveLength(1);
    Object.assign(framedPage, { complete: { html, scripts } });
  });

  it('a reader of the query above the <Hydrate> (a layout around it): the HTML pass renders it from the same request, complete', async () => {
    const server = createDeferServer();
    const { html, scripts } = await renderRequest(page_(clientOf(server.fetch), {}, 'above'));
    expect(html).toContain('frame 1 comments;');
    expect(server.requests).toHaveLength(1);
    framedPage.aboveComplete = { html, scripts };
  });
});

/** What a streaming HTML pass sent, flush by flush, for the browser half. */
const flushedPage: { flushes?: Flush[]; failed?: Flush[]; alone?: Flush[] } = {};
/** What a server that streams but renders with `renderToString` sent: its HTML and payload. */
const unstreamed: { html?: string; results?: HydrationPayload['results'] } = {};

describe('on a server that streams (connect({ stream: true }))', () => {
  it('api.fetch answers with the first part; the objects it gave get the part when it comes, from the one request', async () => {
    const server = createDeferServer();
    const comments = gate();
    server.hold = () => comments.promise;
    const fetched = (await connect(clientOf(server.fetch, true)).fetch(page, 't1')) as Data;
    expect(fetched.todo.text).toBe('first');
    expect(server.payloads[0]).toHaveLength(1);
    comments.release();
    await until(() => expect(server.payloads[0]).toHaveLength(2));
    await until(() => expect(fetched.todo.comments.map((comment) => comment.body)).toEqual(['hello']));
    expect(server.requests).toHaveLength(1);
  });

  it("the objects api.fetch gave: serialized at once, the first part; each part's fields appear in one step; the read check as for a complete result", async () => {
    const server = createDeferServer();
    const comments = gate();
    server.hold = () => comments.promise;
    const fetched = (await connect(clientOf(server.fetch, true)).fetch(page, 't1')) as Data;
    // A route handler that sends it at once sends the first part.
    const first = JSON.parse(JSON.stringify(fetched)) as Data;
    expect(first).toEqual({
      viewer: { __typename: 'User', id: 'u1', name: 'me' },
      todo: { __typename: 'Todo', id: 't1', text: 'first' },
    });
    // Before the part came, the development check says so, as for a complete result's object a part did not reach.
    expect(() => fetched.todo.comments).toThrow(/arrives with the part TodoPage_Comments, which has not come yet/);
    // A field nothing selects is no part's.
    expect(() => (fetched.todo as unknown as { done: boolean }).done).toThrow(/the compiler did not see this read/);
    comments.release();
    // Whenever the part's field is there, all of it is: a part comes in one step.
    const seen: string[] = [];
    await until(() => {
      const todo = JSON.parse(JSON.stringify(fetched)).todo as Partial<Data['todo']>;
      seen.push('comments' in todo ? JSON.stringify(todo.comments) : 'none');
      expect('comments' in todo).toBe(true);
    });
    expect(new Set(seen.filter((entry) => entry !== 'none'))).toEqual(
      new Set([JSON.stringify([{ __typename: 'Comment', body: 'hello', id: 'c1' }])]),
    );
    expect(fetched.todo.comments.map((comment) => comment.body)).toEqual(['hello']);
    // What was serialized before stays the first part.
    expect(first.todo).not.toHaveProperty('comments');
    expect(() => (fetched.todo as unknown as { done: boolean }).done).toThrow(/the compiler did not see this read/);
    expect(server.requests).toHaveLength(1);
  });

  it('api.preload is in with the first part', async () => {
    const server = createDeferServer();
    const comments = gate();
    server.hold = () => comments.promise;
    await connect(clientOf(server.fetch, true)).preload(page, 't1');
    expect(server.payloads[0]).toHaveLength(1);
    comments.release();
  });

  it('the first flush holds the first part with pending, and its script the first part; a later flush holds the part, after its script', async () => {
    const server = createDeferServer();
    const comments = gate();
    server.hold = () => comments.promise;
    const { flushes, flushed, done } = streamRequest(page_(clientOf(server.fetch, true)));
    await flushed(1);
    expect(flushes).toHaveLength(1);
    expect(flushes[0]!.html).toContain('<h1>first;</h1>');
    expect(flushes[0]!.html).toContain('Loading comments…');
    expect(flushes[0]!.html).not.toContain('hello');
    expect(flushes[0]!.scripts).toHaveLength(1);
    expect(flushes[0]!.scripts[0]).toContain('\\"text\\":\\"first\\"');
    expect(flushes[0]!.scripts[0]).toContain('"hasNext":true');
    expect(server.payloads[0]).toHaveLength(1);
    comments.release();
    await done;
    expect(flushes).toHaveLength(2);
    expect(flushes[1]!.html).toContain('<li>hello</li>');
    expect(flushes[1]!.scripts).toHaveLength(1);
    expect(flushes[1]!.scripts[0]).toContain('hello');
    expect(flushes[1]!.scripts[0]).not.toContain('"hasNext"');
    expect(server.requests).toHaveLength(1);
    flushedPage.flushes = flushes;
  });

  it('two readers of the query (the page in a frame that reads it too): the first flush holds both with the first part and pending, a later flush both parts; one request', async () => {
    const server = createDeferServer();
    const comments = gate();
    server.hold = () => comments.promise;
    const { flushes, flushed, done } = streamRequest(page_(clientOf(server.fetch, true), {}, 'under'));
    await flushed(1);
    expect(flushes[0]!.html).toContain('frame first;');
    expect(flushes[0]!.html).toContain('frame pending;');
    expect(flushes[0]!.html).toContain('Loading comments…');
    expect(flushes[0]!.html).not.toContain('hello');
    comments.release();
    await done;
    const html = flushes.map((flush) => flush.html).join('');
    expect(html).toContain('frame 1 comments;');
    expect(html).toContain('<li>hello</li>');
    expect(server.requests).toHaveLength(1);
    framedPage.flushes = flushes;
  });

  it('a reader of the query above the <Hydrate> (a layout around it): the HTML pass renders it from the same request', async () => {
    const server = createDeferServer();
    const { flushes, done } = streamRequest(page_(clientOf(server.fetch, true), {}, 'above'));
    await done;
    expect(flushes.map((flush) => flush.html).join('')).toContain('frame 1 comments;');
    expect(server.requests).toHaveLength(1);
    framedPage.above = flushes;
  });

  it("a part that fails: the later flush holds the <Later>'s fallback, and its script the failure, for the browser to show the same", async () => {
    const server = createDeferServer();
    const comments = gate();
    server.hold = () => comments.promise;
    server.failComments = () => true;
    const { flushes, flushed, done } = streamRequest(page_(clientOf(server.fetch, true)));
    await flushed(1);
    expect(flushes[0]!.html).toContain('Loading comments…');
    comments.release();
    await done;
    expect(flushes).toHaveLength(2);
    expect(flushes[1]!.html).toContain('failed: ');
    expect(flushes[1]!.html).toContain('the comments of t1 failed');
    expect(flushes[1]!.scripts[0]).toContain('the comments of t1 failed');
    expect(server.requests).toHaveLength(1);
    flushedPage.failed = flushes;
  });

  it('a part that fails on a page whose part a retry asks alone: the later flush holds the fallback, for the browser to retry (see below)', async () => {
    const server = createDeferServer();
    server.failComments = () => true;
    const { flushes, done } = streamRequest(page_(clientOf(server.fetch, true), {}, false, TodoPageAlone));
    await done;
    expect(flushes.map((flush) => flush.html).join('')).toContain('the comments of t1 failed');
    expect(server.requests).toHaveLength(1);
    flushedPage.alone = flushes;
  });

  it('renderToString cannot stream: the page sends the first part and pending (the browser says so and asks, see below)', async () => {
    const server = createDeferServer();
    const comments = gate();
    server.hold = () => comments.promise;
    const client = clientOf(server.fetch, true);
    // A page rendered at once, from what a loader preloaded: its first part.
    await connect(client).preload(page, 't1');
    forgetUnstreamedNote();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const html = renderToString(page_(client));
    expect(html).toContain('<h1>first;</h1>');
    expect(html).toContain('Loading comments…');
    // Development says where the page's data goes instead (outside a framework's way to insert HTML).
    expect(
      warn.mock.calls
        .map(([message]) => String(message))
        .filter((message) => message.includes('outside hydrationStream()')),
    ).toHaveLength(1);
    warn.mockRestore();
    Object.assign(unstreamed, { html, results: takeHydration(client).results });
    expect(Object.values(unstreamed.results!)[0]!.hasNext).toBe(true);
    comments.release();
    // The renderer renders its suspended <Later> once more when the part came, though its page
    // was sent; then a render without providers takes the context values back from it.
    await until(() => expect(server.payloads[0]).toHaveLength(2));
    await new Promise((resolve) => setImmediate(resolve));
    renderToString(createElement('p'));
  });
});

/**
 * The Flight payload of a server component page on a server that streams (flight/server-later.mjs,
 * in a process of its own with the react-server condition, as Next runs it): its chunks, and the
 * requests its GraphQL server got. `fail`: the part fails; `frozen`: in the millisecond of the first part.
 */
function flightPayload(mode?: 'fail' | 'frozen'): Promise<{ chunks: string[]; requests: number }> {
  let payload = flightPayloads.get(mode);
  if (!payload) flightPayloads.set(mode, (payload = renderFlight(mode)));
  return payload;
}
const flightPayloads = new Map<string | undefined, Promise<{ chunks: string[]; requests: number }>>();
async function renderFlight(mode: 'fail' | 'frozen' | undefined): Promise<{ chunks: string[]; requests: number }> {
  const at = (path: string) => fileURLToPath(new URL(path, import.meta.url));
  const { stdout } = await promisify(execFile)(
    process.execPath,
    [
      '--conditions',
      'react-server',
      '--import',
      at('./flight/register.mjs'),
      at('./flight/server-later.mjs'),
      ...(mode ? [mode] : []),
    ],
    { encoding: 'utf8', env: { ...process.env, NODE_ENV: 'development' }, maxBuffer: 64 * 1024 * 1024 },
  );
  const lines = stdout
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as { chunk?: string; requests?: number });
  return {
    chunks: lines.flatMap((line) => (line.chunk === undefined ? [] : [line.chunk])),
    requests: lines.find((line) => line.requests !== undefined)!.requests!,
  };
}

/** The chunks up to the page's (the one that renders `<Hydrate>` with the first part), and the rest. */
const splitAtPage = (chunks: string[]): [string[], string[]] => {
  const at = chunks.findIndex((chunk) => chunk.includes('Loading comments…')) + 1;
  return [chunks.slice(0, at), chunks.slice(at)];
};

/**
 * The tree a Flight payload describes, as React's client reads it, fed its chunks as they are
 * written to the stream returned. The client components resolve to their modules (the ones the
 * test imports), as a bundler's manifest has them.
 */
async function flightTree(): Promise<{
  tree: ReactNode;
  feed: PassThrough;
  feedShell: (shell: string[]) => Promise<void>;
}> {
  const at = (path: string) => fileURLToPath(new URL(path, import.meta.url));
  const modules: Record<string, unknown> = {
    [pathToFileURL(at('../dist/hydrate-client.js')).href]: await import('../src/hydrate-client.ts'),
    [pathToFileURL(at('../dist/boundary-client.js')).href]: await import('../src/boundary-client.ts'),
    [pathToFileURL(at('./flight/LiveComments.mjs')).href]: await import('./flight/LiveComments.mjs' as string),
  };
  Object.assign(globalThis, {
    __webpack_require__: (id: string) => modules[id],
    __webpack_chunk_load__: () => Promise.resolve(),
  });
  const { createFromNodeStream } = (await import('react-server-dom-webpack/client.node' as string)) as {
    createFromNodeStream(stream: PassThrough, manifest: object): PromiseLike<ReactNode>;
  };
  const moduleMap = new Proxy({}, { get: (_, id) => new Proxy({}, { get: (_, name) => ({ id, chunks: [], name }) }) });
  const feed = new PassThrough();
  const root = createFromNodeStream(feed, { moduleMap, serverModuleMap: null, moduleLoading: null });
  function Root() {
    return use(root as Promise<ReactNode>);
  }
  let rootState = 'pending';
  root.then(
    () => (rootState = 'resolved'),
    (error: unknown) => (rootState = `rejected: ${String(error)}`),
  );
  /**
   * Writes the payload's shell, and fails at once when the page's root (row 0) does not resolve
   * from it once the client read it (one turn of the event loop): a render of it would wait for
   * good, neither flushing nor failing.
   */
  const feedShell = async (shell: string[]) => {
    for (const chunk of shell) feed.write(chunk);
    await new Promise((resolve) => setImmediate(resolve));
    if (rootState === 'resolved') return;
    const rows = [...new Set(shell.join('').match(/^[0-9a-f]+:/gm) ?? [])].join(' ');
    throw new Error(
      `the payload's shell (${shell.length} flushes, rows ${rows}) did not resolve the page's root: ${rootState}`,
    );
  };
  // In the page's body, as a document has it: React holds the shell for a boundary outside any element (it may hold the <head>).
  return { tree: createElement('main', null, createElement(Root)), feed, feedShell };
}

/** What the server components page streamed, for the browser half. */
const flightPage: { chunks?: string[]; flushes?: Flush[]; failedChunks?: string[]; failed?: Flush[] } = {};

describe('server components on a server that streams (connect({ stream: true }), React Server Components)', () => {
  it("the payload: the page with the first part and the <Later>'s pending first, then the rest for <Hydrate> and the part; one request for the page's api.fetch and its api.preload", async () => {
    const { chunks, requests } = await flightPayload();
    const [shell, rest] = splitAtPage(chunks);
    const sent = (text: string) => shell.join('').includes(text);
    expect(sent('first;')).toBe(true);
    expect(sent('Loading comments…')).toBe(true);
    // <Hydrate>'s first part, for the client component that reads the same query.
    expect(sent('"hasNext":true')).toBe(true);
    expect(sent('hello')).toBe(false);
    // The rest, sent once (<Hydrate>'s promise), and the server component's part.
    expect(rest.join('').split('\\"body\\":\\"hello\\"')).toHaveLength(2);
    expect(rest.join('')).toContain('["$","li","c1",{"children":"hello"}');
    // The page's api.fetch and the preload for the client component share the one request.
    expect(requests).toBe(1);
  });

  it("the HTML pass streams the first part first, the part's HTML after, for both readers, without a request and without sending the rest again", async () => {
    const [shell, rest] = splitAtPage((await flightPayload()).chunks);
    const server = createDeferServer();
    vi.stubGlobal('fetch', server.fetch);
    try {
      const { tree, feed, feedShell } = await flightTree();
      await feedShell(shell);
      const { flushes, flushed, done } = streamRequest(tree);
      await flushed(1);
      expect(flushes[0]!.html).toContain('<h1>first;</h1>');
      expect(flushes[0]!.html).toContain('Loading comments…');
      expect(flushes[0]!.html).toContain('live first;');
      expect(flushes[0]!.html).toContain('live pending');
      expect(flushes[0]!.html).not.toContain('hello');
      for (const chunk of rest) feed.write(chunk);
      feed.end();
      await done;
      const after = flushes
        .slice(1)
        .map((flush) => flush.html)
        .join('');
      expect(after).toContain('<li>hello</li>');
      expect(after).toContain('<b>hello</b>');
      // What <Hydrate> sent crossed in the payload: the HTML pass sends no result again.
      expect(flushes.flatMap((flush) => flush.scripts).join('')).not.toContain('hello');
      expect(server.requests).toEqual([]);
      flightPage.flushes = flushes;
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("a part that fails: the rest carries the part's error, and the HTML pass renders each <Later>'s fallback", async () => {
    const { chunks, requests } = await flightPayload('fail');
    const [shell, rest] = splitAtPage(chunks);
    expect(rest.join('')).toContain('"part":true');
    expect(requests).toBe(1);
    const server = createDeferServer();
    vi.stubGlobal('fetch', server.fetch);
    try {
      const { tree, feed, feedShell } = await flightTree();
      await feedShell(shell);
      const { flushes, flushed, done } = streamRequest(tree);
      await flushed(1);
      expect(flushes[0]!.html).toContain('Loading comments…');
      for (const chunk of rest) feed.write(chunk);
      feed.end();
      await done;
      const after = flushes
        .slice(1)
        .map((flush) => flush.html)
        .join('');
      expect(after).toContain('Could not load the comments.');
      expect(after).toContain('live failed: ');
      expect(after).toContain('the comments of t1 failed');
      expect(server.requests).toEqual([]);
      Object.assign(flightPage, { failedChunks: chunks, failed: flushes });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('a part that comes in the millisecond of the first part (a fast one): the HTML pass takes it all the same, asking nothing', async () => {
    const [shell, rest] = splitAtPage((await flightPayload('frozen')).chunks);
    const server = createDeferServer();
    vi.stubGlobal('fetch', server.fetch);
    try {
      const { tree, feed, feedShell } = await flightTree();
      await feedShell(shell);
      const { flushes, flushed, done } = streamRequest(tree);
      await flushed(1);
      for (const chunk of rest) feed.write(chunk);
      feed.end();
      await done;
      expect(
        flushes
          .slice(1)
          .map((flush) => flush.html)
          .join(''),
      ).toContain('<b>hello</b>');
      expect(server.requests).toEqual([]);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

/** The page in Preact, which renders on a server with `renderToStringAsync` (no `<Hydrate>` yet). */
function PreactTodoPage({ id }: { id: string }) {
  const data = preactStartQuery(todoPage, { id }) as Data;
  return h(
    'article',
    null,
    h('h1', null, `${data.todo.text};`),
    h(PreactLater as never, {
      pending: h('p', null, 'Loading comments…'),
      fallback: (error: Error) => `failed: ${error.message}`,
      $parts: [
        {
          label: 'TodoPage_Comments',
          of: data.todo,
          has: [
            ['comments', '*', 'body'],
            ['comments', '*', 'id'],
          ],
        },
      ],
      children: h('ul', null, ...data.todo.comments.map((comment) => h('li', { key: comment.body }, comment.body))),
    }),
  );
}

describe('Preact on a server, with stream: true', () => {
  it('renders the complete result (Preact has no <Hydrate> to send each part with its HTML), and says that stream: true is for React', async () => {
    const said = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const server = createDeferServer();
      const comments = gate();
      server.hold = () => comments.promise;
      const { renderToStringAsync } = await import('preact-render-to-string');
      const client = clientOf(server.fetch, true);
      const rendered = Promise.resolve(
        renderToStringAsync(
          h(
            PreactProvider,
            { value: client },
            h(PreactSuspense, { fallback: 'loading' }, h(PreactTodoPage, { id: 't1' })),
          ),
        ),
      );
      await until(() => expect(server.payloads[0]).toHaveLength(1));
      expect(await settled(rendered)).toBe(false);
      comments.release();
      const html = await rendered;
      expect(html).toContain('<h1>first;</h1>');
      expect(html).toContain('<li>hello</li>');
      expect(html).not.toContain('Loading comments');
      expect(server.requests).toHaveLength(1);
      expect(said.mock.calls.map((call) => String(call[0]))).toEqual([
        expect.stringContaining('stream: true is for React only'),
      ]);
    } finally {
      said.mockRestore();
    }
  });
});

describe('in the browser', () => {
  let React: typeof import('react');
  let ReactDOM: typeof import('react-dom/client');

  beforeAll(async () => {
    // The server's renderer leaves the context values of its last render in place: a render without providers takes them back.
    await renderRequest(createElement('p'));
    const { Window } = await import('happy-dom');
    const window = new Window({ url: 'http://localhost/' });
    for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event'] as const) {
      Object.defineProperty(globalThis, key, {
        value: key === 'window' ? window : window[key],
        configurable: true,
        writable: true,
      });
    }
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    React = await import('react');
    ReactDOM = await import('react-dom/client');
  });

  it("hydrates the server's HTML from what it streamed: the comments at once, no request, no pending", async () => {
    expect(streamed.scripts).toBeDefined();
    for (const script of streamed.scripts!) new Function(script)();
    const server = createDeferServer();
    const container = document.createElement('div');
    // The HTML the server sent, as the browser has it, hydrated in place.
    container.innerHTML = streamed.html!;
    const errors: unknown[] = [];
    let root!: ReturnType<typeof ReactDOM.hydrateRoot>;
    await React.act(async () => {
      root = ReactDOM.hydrateRoot(container as unknown as Element, boundary(clientOf(server.fetch)), {
        onRecoverableError: (error) => errors.push(error),
      });
    });
    expect(container.textContent).toBe('first;viewer me;hello');
    expect(server.requests).toEqual([]);
    expect(errors).toEqual([]);
    await React.act(async () => root.unmount());
  });
});

/**
 * What React's streaming runtime does once a boundary's HTML arrived (`$RC`), at once: the
 * segment takes the place of the boundary's fallback, the boundary is marked complete and
 * React told. Its scripts are left out of the page (they only run once, in the browser).
 */
function reveal(container: Element): void {
  for (const script of [...container.querySelectorAll('script')]) script.remove();
  for (const segment of [...container.querySelectorAll('div[hidden][id^="S:"]')]) {
    const boundary = container.querySelector(`template[id="B:${segment.id.slice(2)}"]`);
    segment.remove();
    // React rendered the boundary itself meanwhile: the segment goes, as `$RC` does.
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

describe('in the browser, from a server that streams', () => {
  let React: typeof import('react');
  let ReactDOM: typeof import('react-dom/client');
  let state = 'complete';

  beforeAll(async () => {
    // The server's renderer leaves the context values of its last render in place: a render without providers takes them back.
    await renderRequest(createElement('p'));
    React = await import('react');
    ReactDOM = await import('react-dom/client');
    Object.defineProperty(document, 'readyState', { configurable: true, get: () => state });
  });

  /** Hydrates the page in a container holding `html`, with what a server sent in `results`, counting the requests and React's errors. */
  async function hydrate(
    html: string,
    results: HydrationPayload['results'] = {},
    framed: false | 'under' | 'above' = false,
    Page = TodoPage,
  ) {
    const server = createDeferServer();
    const container = document.createElement('div');
    container.innerHTML = html;
    reveal(container);
    const errors: unknown[] = [];
    const caught: unknown[] = [];
    let root!: ReturnType<typeof ReactDOM.hydrateRoot>;
    await React.act(async () => {
      root = ReactDOM.hydrateRoot(
        container as unknown as Element,
        page_(clientOf(server.fetch), results, framed, Page),
        {
          onRecoverableError: (error) => errors.push(error),
          onCaughtError: (error) => caught.push(error),
        },
      );
    });
    return { server, container, errors, caught, unmount: () => React.act(async () => root.unmount()) };
  }

  it('hydrates the first flush without a request (pending); the next flush brings the part, still without one', async () => {
    const [shell, rest] = flushedPage.flushes!;
    state = 'loading';
    const said = vi.spyOn(console, 'error');
    try {
      for (const script of shell!.scripts) new Function(script)();
      const { server, container, errors, unmount } = await hydrate(shell!.html);
      expect(container.textContent).toBe('first;viewer me;Loading comments…');
      expect(server.requests).toEqual([]);
      // The next flush: its script, then its HTML.
      await React.act(async () => {
        for (const script of rest!.scripts) new Function(script)();
        container.insertAdjacentHTML('beforeend', rest!.html);
        reveal(container);
      });
      expect(container.textContent).toBe('first;viewer me;hello');
      state = 'complete';
      await React.act(async () => void window.dispatchEvent(new Event('load')));
      expect(container.textContent).toBe('first;viewer me;hello');
      expect(server.requests).toEqual([]);
      expect(errors).toEqual([]);
      // (React's own warning that a server renderer rendered the same context providers is no concern here.)
      expect(said.mock.calls.filter((call) => String(call[0]).startsWith('tactiql:'))).toEqual([]);
      await unmount();
    } finally {
      state = 'complete';
      said.mockRestore();
    }
  });

  const FRAMED_FIRST = 'frame first;frame pending;first;viewer me;Loading comments…';
  const FRAMED = 'frame first;frame 1 comments;first;viewer me;hello';

  it('two readers of the query, from a server that does not stream: both hydrate the complete result, without a request', async () => {
    const { html, scripts } = framedPage.complete!;
    for (const script of scripts) new Function(script)();
    const { server, container, errors, unmount } = await hydrate(html, {}, 'under');
    expect(container.textContent).toBe(FRAMED);
    expect(server.requests).toEqual([]);
    expect(errors).toEqual([]);
    await unmount();
  });

  it('two readers of the query, streamed: both hydrate the first flush with the first part, then both the part, without a request', async () => {
    const [shell, ...rest] = framedPage.flushes!;
    state = 'loading';
    const said = vi.spyOn(console, 'error');
    try {
      for (const script of shell!.scripts) new Function(script)();
      const { server, container, errors, unmount } = await hydrate(shell!.html, {}, 'under');
      expect(container.textContent).toBe(FRAMED_FIRST);
      expect(server.requests).toEqual([]);
      await React.act(async () => {
        for (const flush of rest) {
          for (const script of flush.scripts) new Function(script)();
          container.insertAdjacentHTML('beforeend', flush.html);
        }
        reveal(container);
      });
      expect(container.textContent).toBe(FRAMED);
      state = 'complete';
      await React.act(async () => void window.dispatchEvent(new Event('load')));
      expect(container.textContent).toBe(FRAMED);
      expect(server.requests).toEqual([]);
      expect(errors).toEqual([]);
      expect(said.mock.calls.filter((call) => String(call[0]).startsWith('tactiql:'))).toEqual([]);
      await unmount();
    } finally {
      state = 'complete';
      said.mockRestore();
    }
  });

  it('two readers of the query, streamed, whose code loads after the whole stream came: both parts at once, without a request', async () => {
    const flushes = framedPage.flushes!;
    for (const flush of flushes) for (const script of flush.scripts) new Function(script)();
    const { server, container, errors, unmount } = await hydrate(
      flushes.map((flush) => flush.html).join(''),
      {},
      'under',
    );
    expect(container.textContent).toBe(FRAMED);
    expect(server.requests).toEqual([]);
    expect(errors).toEqual([]);
    await unmount();
  });

  it('a reader of the query above the <Hydrate> renders before it gave the tab its results: it asks, once, streamed or not (put the <Hydrate> above it)', async () => {
    for (const flushes of [[framedPage.aboveComplete!], framedPage.above!]) {
      delete (globalThis as Record<symbol, unknown>)[Symbol.for('tactiql.streamed')];
      for (const flush of flushes) for (const script of flush.scripts) new Function(script)();
      const { server, container, errors, unmount } = await hydrate(
        flushes.map((flush) => flush.html).join(''),
        {},
        'above',
      );
      await until(() => expect(container.textContent).toBe(FRAMED));
      expect(server.requests.map((request) => request.operation)).toEqual(['TodoPageQuery']);
      expect(errors).toEqual([]);
      await unmount();
    }
  });

  it('a page whose code loads after the whole stream came hydrates the part at once, without a request', async () => {
    const flushes = flushedPage.flushes!;
    for (const flush of flushes) for (const script of flush.scripts) new Function(script)();
    const { server, container, errors, unmount } = await hydrate(flushes.map((flush) => flush.html).join(''));
    expect(container.textContent).toBe('first;viewer me;hello');
    expect(server.requests).toEqual([]);
    expect(errors).toEqual([]);
    await unmount();
  });

  it("a part that failed shows the <Later>'s fallback after hydration as in the HTML (in place, inside its Suspense), without a request", async () => {
    const flushes = flushedPage.failed!;
    for (const flush of flushes) for (const script of flush.scripts) new Function(script)();
    const { server, container, errors, caught, unmount } = await hydrate(flushes.map((flush) => flush.html).join(''));
    expect(container.textContent).toMatch(/^first;viewer me;failed: .*the comments of t1 failed/);
    expect(server.requests).toEqual([]);
    expect(errors).toEqual([]);
    // Nothing was thrown to the <Later>: the HTML's fallback stays as it is.
    expect(caught).toEqual([]);
    await unmount();
  });

  it('a part that failed on the server, retried in the browser after hydration: the part alone is asked, and the query keeps it', async () => {
    const flushes = flushedPage.alone!;
    for (const flush of flushes) for (const script of flush.scripts) new Function(script)();
    const { server, container, errors, unmount } = await hydrate(
      flushes.map((flush) => flush.html).join(''),
      {},
      false,
      TodoPageAlone,
    );
    expect(container.textContent).toMatch(/^first;viewer me;failed: .*the comments of t1 failed/);
    expect(server.requests).toEqual([]);
    await React.act(async () => void (container.querySelector('button') as unknown as { click(): void }).click());
    await until(() => expect(container.textContent).toBe('first;viewer me;hello'));
    expect(server.requests).toEqual([{ operation: 'TodoPage_Comments_retry', variables: { key_id: 't1' } }]);
    expect(errors).toEqual([]);
    await unmount();
  });

  it('stream: true under renderToString: the page loads without the rest, which is said (with the fix) and asked for, never pending for good', async () => {
    const said = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const { server, container, unmount } = await hydrate(unstreamed.html!, unstreamed.results);
      await until(() => expect(container.textContent).toBe('first;viewer me;hello'));
      expect(server.requests.map((request) => request.operation)).toEqual(['TodoPageQuery']);
      expect(
        said.mock.calls.map((call) => String(call[0])).filter((message) => message.startsWith('tactiql:')),
      ).toEqual([expect.stringContaining('renderToString')]);
      await unmount();
    } finally {
      said.mockRestore();
    }
  });

  /**
   * Hydrates the server components page in a container holding the first flush's HTML, from the
   * payload's chunks up to the page's; then the rest of the payload and the later flushes arrive,
   * and the page loads. Counts the requests and React's errors.
   */
  async function hydrateFlight(chunks: string[], flushes: Flush[]) {
    // The page is loading while its stream comes.
    state = 'loading';
    const [shell, rest] = splitAtPage(chunks);
    const server = createDeferServer();
    vi.stubGlobal('fetch', server.fetch);
    const { tree, feed, feedShell } = await flightTree();
    await feedShell(shell);
    for (const script of flushes[0]!.scripts) new Function(script)();
    const container = document.createElement('div');
    container.innerHTML = flushes[0]!.html;
    reveal(container);
    const errors: unknown[] = [];
    const caught: unknown[] = [];
    // A page load's own client (the tab's client for a config lives as long as this test process): the app's Provider gives it.
    const client = connect({ url: '/graphql', preferGetMethod: false, stream: true }).client;
    let root!: ReturnType<typeof ReactDOM.hydrateRoot>;
    await React.act(async () => {
      root = ReactDOM.hydrateRoot(container as unknown as Element, createElement(Provider, { value: client }, tree), {
        onRecoverableError: (error) => errors.push(error),
        onCaughtError: (error) => caught.push(error),
      });
    });
    const shellText = container.textContent;
    await React.act(async () => {
      for (const chunk of rest) feed.write(chunk);
      feed.end();
      for (const flush of flushes.slice(1)) {
        for (const script of flush.scripts) new Function(script)();
        container.insertAdjacentHTML('beforeend', flush.html);
      }
      reveal(container);
    });
    state = 'complete';
    await React.act(async () => void window.dispatchEvent(new Event('load')));
    return { server, container, shellText, errors, caught, unmount: () => React.act(async () => root.unmount()) };
  }

  it("server components: the shell hydrates from the payload's first part without a request; the rest of the payload and the parts' HTML follow, still without one", async () => {
    const said = vi.spyOn(console, 'error');
    try {
      const { server, container, shellText, errors, caught, unmount } = await hydrateFlight(
        (await flightPayload()).chunks,
        flightPage.flushes!,
      );
      expect(shellText).toBe('first;Loading comments…live first;live pending');
      expect(container.textContent).toBe('first;hellolive first;hello');
      expect(server.requests).toEqual([]);
      expect(errors).toEqual([]);
      expect(caught).toEqual([]);
      expect(said.mock.calls.filter((call) => String(call[0]).startsWith('tactiql:'))).toEqual([]);
      await unmount();
    } finally {
      state = 'complete';
      said.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  /** A soft navigation: the payload rendered in the browser (no HTML), in a transition, the rest arriving `when`. */
  async function navigate(chunks: string[], when: 'after' | 'before') {
    const [shell, rest] = splitAtPage(chunks);
    const server = createDeferServer();
    vi.stubGlobal('fetch', server.fetch);
    const { tree, feed, feedShell } = await flightTree();
    await feedShell(shell);
    if (when === 'before') {
      for (const chunk of rest) feed.write(chunk);
      feed.end();
    }
    const container = document.createElement('div');
    const client = connect({ url: '/graphql', preferGetMethod: false, stream: true }).client;
    const root = ReactDOM.createRoot(container as unknown as Element);
    await React.act(async () =>
      React.startTransition(() => root.render(createElement(Provider, { value: client }, tree))),
    );
    const first = container.textContent;
    if (when === 'after') {
      await React.act(async () => {
        for (const chunk of rest) feed.write(chunk);
        feed.end();
      });
    }
    await until(() => expect(container.textContent).toBe('first;hellolive first;hello'));
    return { server, first, unmount: () => React.act(async () => root.unmount()) };
  }

  it('server components, a navigation: the payload rendered in the browser shows the first part, then the parts, asking nothing', async () => {
    try {
      const { server, first, unmount } = await navigate((await flightPayload()).chunks, 'after');
      expect(first).toBe('first;Loading comments…live first;live pending');
      expect(server.requests).toEqual([]);
      await unmount();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('server components, a navigation whose rest is in before it renders: the parts at once, asking nothing', async () => {
    try {
      const { server, unmount } = await navigate((await flightPayload()).chunks, 'before');
      expect(server.requests).toEqual([]);
      await unmount();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('server components, a navigation whose rest comes after the page rendered and before it committed (a transition held by another part of the page): the parts, asking nothing', async () => {
    try {
      const [shell, rest] = splitAtPage((await flightPayload()).chunks);
      const server = createDeferServer();
      vi.stubGlobal('fetch', server.fetch);
      const { tree, feed, feedShell } = await flightTree();
      await feedShell(shell);
      // Another part of the page the transition waits for: it commits once that is in.
      const held = gate();
      let ready = false;
      void held.promise.then(() => (ready = true));
      function Elsewhere() {
        if (!ready) throw held.promise;
        return null;
      }
      const container = document.createElement('div');
      const client = connect({ url: '/graphql', preferGetMethod: false, stream: true }).client;
      const root = ReactDOM.createRoot(container as unknown as Element);
      await React.act(async () =>
        React.startTransition(() =>
          root.render(createElement(Provider, { value: client }, tree, createElement(Elsewhere))),
        ),
      );
      expect(container.textContent).toBe('');
      await React.act(async () => {
        for (const chunk of rest) feed.write(chunk);
        feed.end();
      });
      await React.act(async () => held.release());
      await until(() => expect(container.textContent).toBe('first;hellolive first;hello'));
      expect(server.requests).toEqual([]);
      await React.act(async () => root.unmount());
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('the rest of a first part that comes while nothing reads it (a render read it and let go, before it committed) is what the read after it gets, asking nothing', async () => {
    try {
      // What the server fetched: the first part, and the response once complete.
      const server = createDeferServer();
      const query = toDocument(todoPage);
      const variables = { id: 't1' };
      const fetched: OperationResult[] = [];
      const complete = gate();
      const fetching = server
        .client(false)
        .query(query, variables)
        .subscribe((result) => {
          fetched.push(result);
          if (!result.hasNext) complete.release();
        });
      await complete.promise;
      fetching.unsubscribe();
      const sent = (result: OperationResult, at: number): SentResult => ({
        data: JSON.stringify(result.data),
        ...(result.hasNext ? { hasNext: true } : {}),
        at,
      });
      const startedAt = now();
      const request = { id: 'navigation', startedAt };
      const { key } = createRequest(query, variables);
      server.requests.length = 0;
      vi.stubGlobal('fetch', server.fetch);
      const client = connect({ url: '/graphql', preferGetMethod: false, stream: true }).client;
      // A navigation's payload: the first part, and the rest on its way (see HydrateClient).
      restore(client, { results: { [key]: sent(fetched[0]!, startedAt) }, sentAt: startedAt, request });
      const rest = gate();
      followRest(
        client,
        rest.promise.then(() => ({ [key]: sent(fetched.at(-1)!, startedAt + 1) })),
        { sentAt: startedAt, request },
      );
      // A render reads it and lets go (urql reads during a render, and subscribes once it committed).
      const first: OperationResult[] = [];
      client
        .query(query, variables)
        .subscribe((result) => first.push(result))
        .unsubscribe();
      expect(first.map((result) => !!result.hasNext)).toEqual([true]);
      rest.release();
      await new Promise((resolve) => setTimeout(resolve, 0));
      // The read once it committed: what the cache has.
      const after: OperationResult[] = [];
      const read = client.query(query, variables).subscribe((result) => after.push(result));
      await until(() => expect(after.at(-1)?.hasNext).toBe(false));
      read.unsubscribe();
      expect((after.at(-1)!.data as Data).todo.comments.map((comment) => comment.body)).toEqual(['hello']);
      expect(server.requests).toEqual([]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it.each(['before', 'after'] as const)(
    'a client that replaces another of the session, %s the rest came: it shows the part too, asking nothing and saying nothing',
    async (when) => {
      const said = vi.spyOn(console, 'error').mockImplementation(() => {});
      try {
        const server = createDeferServer();
        const query = toDocument(todoPage);
        const variables = { id: 't1' };
        const fetched: OperationResult[] = [];
        const complete = gate();
        const fetching = server
          .client(false)
          .query(query, variables)
          .subscribe((result) => {
            fetched.push(result);
            if (!result.hasNext) complete.release();
          });
        await complete.promise;
        fetching.unsubscribe();
        server.requests.length = 0;
        vi.stubGlobal('fetch', server.fetch);
        const { key } = createRequest(query, variables);
        const at = now();
        const sent = (result: OperationResult): Record<string, SentResult> => ({
          [key]: { data: JSON.stringify(result.data), ...(result.hasNext ? { hasNext: true } : {}), at },
        });
        const rest = gate();
        const props = {
          results: sent(fetched[0]!),
          sentAt: at,
          request: { id: 'signed-in', startedAt: at },
          session: 's1',
          config,
          rest: rest.promise.then(() => sent(fetched.at(-1)!)),
        };
        const container = document.createElement('div');
        const root = ReactDOM.createRoot(container as unknown as Element);
        // The same boundary, under a Provider whose client the app makes anew for a new token.
        const show = (client: Client) =>
          React.act(async () =>
            root.render(
              createElement(
                Provider,
                { value: client },
                createElement(HydrateClient, props as never, createElement(TodoPage, { id: 't1' })),
              ),
            ),
          );
        const signedIn = () => connect({ url: '/graphql', preferGetMethod: false, stream: true, session: 's1' }).client;
        const come = () => React.act(async () => rest.release());
        await show(signedIn());
        expect(container.textContent).toContain('Loading comments…');
        if (when === 'after') await come();
        await show(signedIn());
        if (when === 'before') await come();
        await until(() => expect(container.textContent).toContain('hello'));
        expect(server.requests).toEqual([]);
        expect(said.mock.calls.filter(([message]) => String(message).startsWith('tactiql:'))).toEqual([]);
        await React.act(async () => root.unmount());
      } finally {
        said.mockRestore();
        vi.unstubAllGlobals();
      }
    },
  );

  it("server components: a part that failed shows each <Later>'s fallback after hydration as in the HTML, without a request", async () => {
    try {
      const { server, container, errors, caught, unmount } = await hydrateFlight(
        flightPage.failedChunks!,
        flightPage.failed!,
      );
      expect(container.textContent).toMatch(
        /^first;Could not load the comments\.live first;live failed: .*the comments of t1 failed/,
      );
      expect(server.requests).toEqual([]);
      expect(errors).toEqual([]);
      // Its call site is not rendered again while the boundary waits for its part's HTML, so React hydrates the
      // fallback that is in it: nothing is thrown a second time.
      expect(caught).toEqual([]);
      await unmount();
    } finally {
      state = 'complete';
      vi.unstubAllGlobals();
    }
  });
});

describe('in the browser, without a server', () => {
  let React: typeof import('react');
  let ReactDOM: typeof import('react-dom/client');

  beforeAll(async () => {
    await renderRequest(createElement('p'));
    React = await import('react');
    ReactDOM = await import('react-dom/client');
  });

  /** Renders the page from the network, as a page without server rendering does. */
  async function render(server: ReturnType<typeof createDeferServer>, page: ReactNode) {
    const container = document.createElement('div');
    const caught: unknown[] = [];
    let root!: ReturnType<typeof ReactDOM.createRoot>;
    await React.act(async () => {
      root = ReactDOM.createRoot(container as unknown as Element, { onCaughtError: (error) => caught.push(error) });
      root.render(
        createElement(
          Provider,
          { value: clientOf(server.fetch) },
          createElement(Suspense, { fallback: 'loading' }, page),
        ),
      );
    });
    return { container, caught, unmount: () => React.act(async () => root.unmount()) };
  }

  it('a part that fails is thrown to the <Later>, which renders its fallback (with retry) in place of its Suspense, as without streaming', async () => {
    const server = createDeferServer();
    server.failComments = () => true;
    const { container, caught, unmount } = await render(server, createElement(TodoPage, { id: 't1' }));
    await until(() => expect(container.textContent).toMatch(/^first;viewer me;failed: .*the comments of t1 failed/));
    expect(caught.map((error) => String((error as Error).message))).toEqual([
      expect.stringContaining('the comments of t1 failed'),
    ]);
    expect(server.requests).toHaveLength(1);
    await unmount();
  });

  it('nothing is filled in place: the object a component got with the first part stays as it was, and the part comes on new objects', async () => {
    const server = createDeferServer();
    const comments = gate();
    server.hold = () => comments.promise;
    const todos: Data['todo'][] = [];
    function Page() {
      const data = startQuery(todoPage, { id: 't1' }) as Data;
      todos.push(data.todo);
      return createElement(Later, {
        pending: 'pending',
        fallback: 'failed',
        $parts: [
          {
            label: 'TodoPage_Comments',
            of: data.todo,
            has: [
              ['comments', '*', 'body'],
              ['comments', '*', 'id'],
            ],
          },
        ],
        children: createElement(Comments, { todo: data.todo }),
      } as never);
    }
    const { container, unmount } = await render(server, createElement(Page));
    await until(() => expect(container.textContent).toBe('pending'));
    const first = todos.at(-1)!;
    comments.release();
    await until(() => expect(container.textContent).toBe('hello'));
    const last = todos.at(-1)!;
    expect(last).not.toBe(first);
    expect(JSON.parse(JSON.stringify(first))).toEqual({ __typename: 'Todo', id: 't1', text: 'first' });
    await unmount();
  });
});

/** `mutation.renameTodo({ id, text })`, selecting the part's field too (as later/after-first-load.ts's). */
const renameTodoMutation = {
  kind: 'mutation',
  name: 'RenameTodoMutation',
  id: 'RenameTodoMutation',
  document:
    'mutation RenameTodoMutation($id: ID!, $text: String!) { renameTodo(id: $id, text: $text) { __typename id text comments(first: 20) { __typename body id } } }',
  typenames: ['Todo'],
} as const;

/**
 * The browser between the first part's script and the rest's (a server that streams): the rest
 * answers the request the server sent, before anything the tab does after hydrating. The
 * ledger's rules hold there as for a response in parts the tab reads itself (later-rules.md).
 */
describe('in the browser, between the first part and the rest of a server that streams', () => {
  let React: typeof import('react');
  let ReactDOM: typeof import('react-dom/client');
  let state = 'complete';
  const seen: {
    data?: Data;
    mutate?: (artifact: unknown, name: string, variables: object) => Promise<unknown>;
    texts: string[];
  } = { texts: [] };

  /** TodoPage, keeping what the test acts on. */
  function WritablePage({ id }: { id: string }) {
    const data = startQuery(todoPage, { id }) as Data;
    seen.data = data;
    seen.texts.push(data.todo.text);
    return createElement(
      'article',
      null,
      createElement('h1', null, `${data.todo.text};`),
      createElement('span', null, `viewer ${data.viewer.name};`),
      createElement(Later, {
        pending: createElement('p', null, 'Loading comments…'),
        fallback: (error: Error) => `failed: ${error.message}`,
        $parts: [
          {
            label: 'TodoPage_Comments',
            of: data.todo,
            has: [
              ['comments', '*', 'body'],
              ['comments', '*', 'id'],
            ],
          },
        ],
        children: createElement(Comments, { todo: data.todo }),
      } as never),
    );
  }
  /** Renders nothing: the page's mutations. */
  function Mutator() {
    seen.mutate = startMutation() as never;
    return null;
  }

  beforeAll(async () => {
    await renderRequest(createElement('p'));
    React = await import('react');
    ReactDOM = await import('react-dom/client');
    Object.defineProperty(document, 'readyState', { configurable: true, get: () => state });
  });

  /** Hydrates the first flush with an api of its own (its requests counted), the rest's flush left for the test. */
  /** The last page's unmount: a test that failed midway leaves nothing mounted for the next. */
  let leave: (() => Promise<void>) | undefined;
  afterEach(async () => {
    await leave?.();
    leave = undefined;
  });

  /**
   * What a server that streams sent of the page's query, as a navigation's payload has it (server
   * components): the first part, and the rest `<Hydrate>` passes as a promise (see HydrateClient).
   */
  async function navigationPayload() {
    const server = createDeferServer();
    const query = toDocument(todoPage);
    const fetched: OperationResult[] = [];
    const complete = gate();
    const fetching = server
      .client(false)
      .query(query, { id: 't1' })
      .subscribe((result) => {
        fetched.push(result);
        if (!result.hasNext) complete.release();
      });
    await complete.promise;
    fetching.unsubscribe();
    const startedAt = now();
    const sent = (result: OperationResult, at: number): SentResult => ({
      data: JSON.stringify(result.data),
      ...(result.hasNext ? { hasNext: true } : {}),
      at,
    });
    const { key } = createRequest(query, { id: 't1' });
    const restOf = gate<Record<string, SentResult>>();
    return {
      props: {
        results: { [key]: sent(fetched[0]!, startedAt) },
        sentAt: startedAt,
        request: { id: `navigation ${startedAt}`, startedAt },
        rest: restOf.promise,
      },
      rest: () => restOf.release({ [key]: sent(fetched.at(-1)!, startedAt + 1) }),
    };
  }

  /**
   * The page between its first part and the rest, with an api of its own (its requests counted).
   * `script`: the first flush hydrated, the rest's flush left for the test (the page's scripts).
   * `payload`: a soft navigation's payload rendered, the rest a promise the test resolves.
   */
  /** `logFirst`: the request log is made before the page's first render (an app's `requestLog(client, console.log)`), not once it hydrated. */
  async function hydrateShell(
    exchanges: Exchange[] = [cacheExchange],
    via: 'script' | 'payload' = 'script',
    logFirst = false,
  ) {
    const [shell, rest] = flushedPage.flushes!;
    state = 'loading';
    seen.texts = [];
    // What earlier tests' scripts left in the page's list.
    delete (globalThis as Record<symbol, unknown>)[Symbol.for('tactiql.streamed')];
    const payload = via === 'payload' ? await navigationPayload() : undefined;
    if (!payload) for (const script of shell!.scripts) new Function(script)();
    const server = createDeferServer();
    const api = connect({
      url: 'http://localhost/graphql',
      fetch: server.fetch,
      preferGetMethod: false,
      exchanges: [...exchanges, fetchExchange],
    });
    let log!: ReturnType<typeof requestLog>;
    if (logFirst) log = requestLog(api.client);
    const container = document.createElement('div');
    if (!payload) {
      container.innerHTML = shell!.html;
      reveal(container);
    }
    let root!: ReturnType<typeof ReactDOM.hydrateRoot>;
    // A navigation's payload is one object, rendered again as it is; the page's boundary sends nothing more.
    const hydrateProps = () => (payload ? { config, ...payload.props } : { config, results: {}, sentAt: Date.now() });
    const tree = (client: Client, reading = true) =>
      createElement(
        Provider,
        { value: client },
        createElement(
          HydrateClient,
          hydrateProps(),
          reading ? createElement(WritablePage, { id: 't1' }) : null,
          createElement(Mutator),
        ),
      );
    await React.act(async () => {
      if (payload) {
        root = ReactDOM.createRoot(container as unknown as Element);
        React.startTransition(() => root.render(tree(api.client)));
      } else root = ReactDOM.hydrateRoot(container as unknown as Element, tree(api.client));
    });
    /** The app swaps its Provider's client (a sign-out, another account). */
    const switchTo = (client: Client) => React.act(async () => root.render(tree(client)));
    /** The page's reader of the query unmounts (`false`, the route left) or mounts again (`true`). */
    const reading = (mounted: boolean) => React.act(async () => root.render(tree(api.client, mounted)));
    if (!logFirst) log = requestLog(api.client);
    expect({ text: container.textContent, requests: server.requests }).toEqual({
      text: 'first;viewer me;Loading comments…',
      requests: [],
    });
    /** The rest's flush: its scripts, and its HTML unless the page that showed the part is gone (a navigation: its promise). */
    const restCame = (html = true) =>
      React.act(async () => {
        if (payload) return void payload.rest();
        for (const script of rest!.scripts) new Function(script)();
        if (!html) return;
        container.insertAdjacentHTML('beforeend', rest!.html);
        reveal(container);
      });
    let mounted = true;
    const unmount = async () => {
      if (!mounted) return;
      mounted = false;
      state = 'complete';
      log.stop();
      await React.act(async () => root.unmount());
    };
    leave = unmount;
    return { server, api, log, container, restCame, switchTo, reading, unmount };
  }

  const caches = [
    ['document cache', () => [cacheExchange]],
    ['Graphcache', () => [graphcache()]],
    ['Graphcache, afterCacheExchange()', () => [graphcache(), afterCacheExchange()]],
  ] as const;

  /** Each cache, with the rest by the page's script and by a navigation's payload (`<Hydrate>`'s promise). */
  const windows = (['script', 'payload'] as const).flatMap((via) =>
    caches.map(
      ([name, exchanges]) =>
        [`${name}, ${via === 'script' ? "the page's script" : "a navigation's payload"}`, exchanges, via] as const,
    ),
  );

  // The log is made before the page's first render, as an app's is: it hears the reads that
  // hydration answers too. What the server's render sent is no request of this tab.
  it.each(windows)(
    "the request log of a hydrated streamed query: what the server's render sent is `cache` and not in log.sent, before the rest and after it; a refetch() after is `network` and in log.sent (%s)",
    async (_name, exchanges, via) => {
      const { server, log, container, restCame, unmount } = await hydrateShell(exchanges(), via, true);
      const fromServer = () =>
        log.filter((entry) => entry.detail?.includes("sent by the server's render")).map((entry) => entry.outcome);
      expect(log.sent).toEqual([]);
      await restCame();
      await until(() => expect(container.textContent).toBe('first;viewer me;hello'));
      expect({
        sent: log.sent,
        requests: server.requests.length,
        unsettled: log.filter((entry) => entry.outcome === undefined).map(lineOf),
      }).toEqual({ sent: [], requests: 0, unsettled: [] });
      expect(fromServer().length).toBeGreaterThan(0);
      expect(new Set(fromServer())).toEqual(new Set(['cache']));
      // The tab asks for the same query itself: that one went out.
      server.todos[0]!.text = 'newer';
      await React.act(async () => void (await refetch(seen.data!)));
      await until(() => expect(container.textContent).toBe('newer;viewer me;hello'));
      expect({ sent: log.sent, requests: server.requests.map((request) => request.operation) }).toEqual({
        sent: ['query TodoPageQuery (refetch)'],
        requests: ['TodoPageQuery'],
      });
      expect(log.filter((entry) => entry.reason === 'refetch').map((entry) => entry.outcome)).toEqual(['network']);
      await unmount();
    },
  );

  // Graphcache writes the rest into its store (a normalized write, not a document replaced): the
  // rule has another way to fail there.
  it.each(windows)(
    "a mutation between the first part and the rest (%s): the rest, from before it, does not take the mutation's value back",
    async (_name, exchanges, via) => {
      const { server, container, restCame, unmount } = await hydrateShell(exchanges(), via);
      await React.act(
        async () => void (await seen.mutate!(renameTodoMutation, 'renameTodo', { id: 't1', text: 'renamed' })),
      );
      await until(() => expect(container.textContent).toMatch(/^renamed;/));
      const from = seen.texts.length;
      await restCame();
      await until(() => expect(container.textContent).toBe('renamed;viewer me;hello'));
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(container.textContent).toBe('renamed;viewer me;hello');
      expect(seen.texts.slice(from).filter((text) => text !== 'renamed')).toEqual([]);
      expect(server.requests.map((request) => request.operation)).toEqual(['RenameTodoMutation', 'TodoPageQuery']);
      await unmount();
    },
  );

  it.each(windows)(
    'a refetch() between the first part and the rest sends its own request at once and settles, and the rest sends nothing more (%s)',
    async (_name, exchanges, via) => {
      const { server, container, restCame, unmount } = await hydrateShell(exchanges(), via);
      server.todos[0]!.text = 'newer';
      server.todos[0]!.comments = [{ id: 'c1', body: 'fresh' }];
      let settled = 'waiting';
      await React.act(
        async () =>
          void refetch(seen.data!).then(
            () => (settled = 'resolved'),
            (error: Error) => (settled = `rejected: ${error.message}`),
          ),
      );
      await until(() => expect(server.requests.map((request) => request.operation)).toEqual(['TodoPageQuery']));
      await until(() => expect(settled).toBe('resolved'));
      await until(() => expect(container.textContent).toBe('newer;viewer me;fresh'));
      const from = seen.texts.length;
      await restCame();
      await new Promise((resolve) => setTimeout(resolve, 50));
      // The rest answers the server's request, from before the refetch: it does not take its data back.
      expect(container.textContent).toBe('newer;viewer me;fresh');
      expect(seen.texts.slice(from).filter((text) => text !== 'newer')).toEqual([]);
      expect(server.requests.map((request) => request.operation)).toEqual(['TodoPageQuery']);
      await unmount();
    },
  );

  it('api.fetch of the same query between the first part and the rest sends its own request at once and settles, and the rest sends nothing more', async () => {
    const { server, api, container, restCame, unmount } = await hydrateShell();
    const data = (await api.fetch(page, 't1')) as Data;
    expect(data.todo.comments.map((comment) => comment.body)).toEqual(['hello']);
    expect(server.requests.map((request) => request.operation)).toEqual(['TodoPageQuery']);
    await restCame();
    await until(() => expect(container.textContent).toBe('first;viewer me;hello'));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(server.requests.map((request) => request.operation)).toEqual(['TodoPageQuery']);
    await unmount();
  });

  // The rest of a first part that comes while nothing reads its query goes to the client's
  // cache (see `restParts`): an answer the tab got in the window, or a write of its own, is newer,
  // and stays (`holdsNewer`, as `take` asks of a server's result).
  it.each(windows)(
    "a refetch() answered in the window, the reader gone, then the rest (%s): a remount shows the refetch's data, not the older rest",
    async (_name, exchanges, via) => {
      const { server, container, restCame, reading, unmount } = await hydrateShell(exchanges(), via);
      server.todos[0]!.text = 'newer';
      server.todos[0]!.comments = [{ id: 'c1', body: 'fresh' }];
      let settled = 'waiting';
      await React.act(
        async () =>
          void refetch(seen.data!).then(
            () => (settled = 'resolved'),
            (error: Error) => (settled = `rejected: ${error.message}`),
          ),
      );
      await until(() => expect(settled).toBe('resolved'));
      await until(() => expect(container.textContent).toBe('newer;viewer me;fresh'));
      await reading(false);
      await restCame(false);
      await new Promise((resolve) => setTimeout(resolve, 50));
      const from = seen.texts.length;
      await reading(true);
      await until(() => expect(container.textContent).toBe('newer;viewer me;fresh'));
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(container.textContent).toBe('newer;viewer me;fresh');
      expect(seen.texts.slice(from).filter((text) => text !== 'newer')).toEqual([]);
      expect(server.requests.map((request) => request.operation)).toEqual(['TodoPageQuery']);
      await unmount();
    },
  );

  it.each(windows)(
    "a mutation's re-ask answered in the window, the reader gone, then the rest (%s): a remount shows the mutation's value, not the older rest",
    async (_name, exchanges, via) => {
      const { server, container, restCame, reading, unmount } = await hydrateShell(exchanges(), via);
      server.todos[0]!.comments = [{ id: 'c1', body: 'fresh' }];
      await React.act(
        async () => void (await seen.mutate!(renameTodoMutation, 'renameTodo', { id: 't1', text: 'renamed' })),
      );
      await until(() =>
        expect(server.requests.map((request) => request.operation)).toEqual(['RenameTodoMutation', 'TodoPageQuery']),
      );
      await until(() => expect(container.textContent).toBe('renamed;viewer me;fresh'));
      await reading(false);
      await restCame(false);
      await new Promise((resolve) => setTimeout(resolve, 50));
      const from = seen.texts.length;
      await reading(true);
      await until(() => expect(container.textContent).toBe('renamed;viewer me;fresh'));
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(container.textContent).toBe('renamed;viewer me;fresh');
      expect(seen.texts.slice(from).filter((text) => text !== 'renamed')).toEqual([]);
      expect(server.requests.map((request) => request.operation)).toEqual(['RenameTodoMutation', 'TodoPageQuery']);
      await unmount();
    },
  );

  // A page whose rest never came (its navigation's promise pending for good) and that is gone:
  // the next page's query of the same key is its own. Its remount after a write asks once.
  it.each(caches)(
    "a navigation's page left before its rest came, then the next page (%s): a write in its window, the reader gone and back, asks once and shows the part",
    async (_name, exchanges) => {
      const left = await hydrateShell(exchanges(), 'payload');
      await left.unmount();
      resetHydration();
      const { server, container, restCame, reading, unmount } = await hydrateShell(exchanges(), 'script');
      await reading(false);
      await React.act(
        async () => void (await seen.mutate!(renameTodoMutation, 'renameTodo', { id: 't2', text: 'other' })),
      );
      await restCame(false);
      await reading(true);
      await until(() => expect(container.textContent).toBe('first;viewer me;hello'));
      expect(server.requests.map((request) => request.operation)).toEqual(['RenameTodoMutation', 'TodoPageQuery']);
      await unmount();
    },
  );

  // Any write of the tab in the window is newer than the rest, as for every result a server sent
  // (`holdsNewer`): which data a mutation touched is the cache's to know, not the tab's. The cost
  // is at most one request, when a reader mounts and lacks the part.
  it.each(windows)(
    'a write elsewhere in the window, the reader gone, then the rest (%s): the rest is not kept, and a remount asks once and shows the part',
    async (_name, exchanges, via) => {
      const { server, container, restCame, reading, unmount } = await hydrateShell(exchanges(), via);
      await reading(false);
      await React.act(
        async () => void (await seen.mutate!(renameTodoMutation, 'renameTodo', { id: 't2', text: 'other' })),
      );
      await restCame(false);
      await new Promise((resolve) => setTimeout(resolve, 50));
      await reading(true);
      await until(() => expect(container.textContent).toBe('first;viewer me;hello'));
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(server.requests.map((request) => request.operation)).toEqual(['RenameTodoMutation', 'TodoPageQuery']);
      await unmount();
    },
  );

  it.each(windows)(
    'a rest not kept closes the window (%s): a write after it, and the re-ask it makes, are sent as without one',
    async (_name, exchanges, via) => {
      const { server, container, restCame, reading, unmount } = await hydrateShell(exchanges(), via);
      await reading(false);
      await React.act(
        async () => void (await seen.mutate!(renameTodoMutation, 'renameTodo', { id: 't2', text: 'other' })),
      );
      await restCame(false);
      await new Promise((resolve) => setTimeout(resolve, 50));
      await reading(true);
      await until(() => expect(container.textContent).toBe('first;viewer me;hello'));
      server.todos[0]!.comments = [{ id: 'c1', body: 'fresh' }];
      await React.act(
        async () => void (await seen.mutate!(renameTodoMutation, 'renameTodo', { id: 't1', text: 'renamed' })),
      );
      await until(() => expect(container.textContent).toBe('renamed;viewer me;fresh'));
      // The document cache asks the query again after a write of its types; Graphcache writes the mutation's result (text, comments) itself.
      const again = _name.startsWith('document cache') ? ['TodoPageQuery'] : [];
      expect(server.requests.map((request) => request.operation)).toEqual([
        'RenameTodoMutation',
        'TodoPageQuery',
        'RenameTodoMutation',
        ...again,
      ]);
      await unmount();
    },
  );

  it("a navigation's rest not kept leaves nothing awaiting it: the next page's rest of the query reaches that page's reader, asking nothing", async () => {
    const first = await hydrateShell([cacheExchange], 'payload');
    await first.reading(false);
    await React.act(
      async () => void (await seen.mutate!(renameTodoMutation, 'renameTodo', { id: 't2', text: 'other' })),
    );
    await first.restCame(false);
    await new Promise((resolve) => setTimeout(resolve, 50));
    await first.unmount();
    // The next page load, streamed (the tab's boundaries forgotten, as between pages): its rest is its own.
    resetHydration();
    const { server, container, restCame, unmount } = await hydrateShell();
    await restCame();
    await until(() => expect(container.textContent).toBe('first;viewer me;hello'));
    expect(server.requests).toEqual([]);
    await unmount();
  });

  it.each(windows)(
    'a write elsewhere in the window, the reader mounted, then the rest (%s): the reader gets the part, never pending for good',
    async (_name, exchanges, via) => {
      const { server, container, restCame, unmount } = await hydrateShell(exchanges(), via);
      await React.act(
        async () => void (await seen.mutate!(renameTodoMutation, 'renameTodo', { id: 't2', text: 'other' })),
      );
      await restCame();
      await until(() => expect(container.textContent).toBe('first;viewer me;hello'));
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(container.textContent).toBe('first;viewer me;hello');
      // The document cache asks the query again after any write of a type it holds (Todo); Graphcache does not.
      expect(server.requests.filter((request) => request.operation === 'TodoPageQuery').length).toBeLessThanOrEqual(1);
      await unmount();
    },
  );

  it("a client switch between the first part and the rest: the new client asks its own server once, and the rest stays the first client's", async () => {
    const { server, container, restCame, switchTo, unmount } = await hydrateShell();
    const other = createDeferServer();
    other.todos[0]!.text = 'theirs';
    other.todos[0]!.comments = [{ id: 'c9', body: 'their comment' }];
    const next = connect({
      url: 'http://localhost/graphql',
      fetch: other.fetch,
      preferGetMethod: false,
      exchanges: [cacheExchange, fetchExchange],
    });
    await switchTo(next.client);
    await until(() => expect(container.textContent).toBe('theirs;viewer me;their comment'));
    await restCame();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(container.textContent).toBe('theirs;viewer me;their comment');
    expect({ first: server.requests, other: other.requests.map((request) => request.operation) }).toEqual({
      first: [],
      other: ['TodoPageQuery'],
    });
    await unmount();
  });
});
