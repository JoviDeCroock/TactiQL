/**
 * `<Later>` on the server: a server renders the complete result, never a first part. What
 * `api.fetch` and `api.preload` give, and what the HTML pass streams for `<Hydrate>` (the
 * script ahead of the HTML, as Next.js's `useServerInsertedHTML` inserts it), is the response
 * once complete; the browser hydrates that HTML from it without asking again. The server half
 * runs first, without a DOM, as a server does (see hydrate-stream.test.ts).
 */
import { PassThrough } from 'node:stream';
import { cacheExchange, fetchExchange, type Client } from '@urql/core';
import { createElement, Suspense, type ReactNode } from 'react';
import { renderToPipeableStream } from 'react-dom/server';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { connect, type CompiledDefinition } from '../src/client.ts';
import { HydrateClient } from '../src/hydrate-client.ts';
import type { BrowserClientConfig } from '../src/hydration.ts';
import { Later, Provider, startQuery } from '../src/react.ts';
import { resetHydration } from '../src/testing.ts';
import { createDeferServer, gate } from './incremental.ts';
import { todoPage } from './later.ts';
import { until } from './scenarios.ts';

afterEach(resetHydration);

/** The framework's way to insert HTML: one per request, in a context, as Next.js gives it (`ServerInsertedHTMLContext`). */
vi.mock('@nogql/runtime/insert-html', async () => {
  const { createContext, useContext } = await import('react');
  const Inserting = createContext<((render: () => unknown) => void) | undefined>(undefined);
  return { Inserting, useInsertHTML: () => useContext(Inserting) };
});
// @ts-expect-error: only the mock above has it.
const { Inserting } = (await import('@nogql/runtime/insert-html')) as { Inserting: import('react').Context<((render: () => unknown) => void) | undefined> };

/** `defineQuery((query, id: string) => query.todo({ id }))` over the page's operation, for `api.fetch` and `api.preload`. */
const page: CompiledDefinition = {
  arity: 1,
  artifact: todoPage,
  variables: (id) => [{ id }, id],
  read: (data) => data,
};

type Data = { todo: { text: string; comments: { body: string }[] }; viewer: { name: string } };

function Comments({ todo }: { todo: Data['todo'] }) {
  return createElement('ul', null, ...todo.comments.map((comment) => createElement('li', { key: comment.body }, comment.body)));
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
      $parts: [{ label: 'TodoPage_Comments', of: data.todo, has: [['comments', '*', 'body'], ['comments', '*', 'id']] }],
      children: createElement(Comments, { todo: data.todo }),
    } as never),
  );
}

const config: BrowserClientConfig = { url: '/graphql', serverUrl: 'http://localhost/graphql', preferGetMethod: false };
const clientOf = (fetch: typeof globalThis.fetch): Client => connect({ url: 'http://localhost/graphql', fetch, preferGetMethod: false, exchanges: [cacheExchange, fetchExchange] }).client;
const boundary = (client: Client) =>
  createElement(Provider, { value: client }, createElement(HydrateClient, { config, results: {}, sentAt: Date.now() }, createElement(Suspense, { fallback: 'loading' }, createElement(TodoPage, { id: 't1' }))));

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

/** What the HTML pass sent, for the browser half. */
const streamed: { html?: string; scripts?: string[] } = {};
/** Whether a promise settled by now. */
const settled = async (promise: Promise<unknown>) => {
  let done = false;
  void promise.then(() => (done = true), () => (done = true));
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
      Object.defineProperty(globalThis, key, { value: key === 'window' ? window : window[key], configurable: true, writable: true });
    }
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    React = await import('react');
    ReactDOM = await import('react-dom/client');
  });

  it('hydrates the server\'s HTML from what it streamed: the comments at once, no request, no pending', async () => {
    expect(streamed.scripts).toBeDefined();
    for (const script of streamed.scripts!) new Function(script)();
    const server = createDeferServer();
    const container = document.createElement('div');
    // The HTML the server sent, as the browser has it, hydrated in place.
    container.innerHTML = streamed.html!;
    const errors: unknown[] = [];
    let root!: ReturnType<typeof ReactDOM.hydrateRoot>;
    await React.act(async () => {
      root = ReactDOM.hydrateRoot(container as unknown as Element, boundary(clientOf(server.fetch)), { onRecoverableError: (error) => errors.push(error) });
    });
    expect(container.textContent).toBe('first;viewer me;hello');
    expect(server.requests).toEqual([]);
    expect(errors).toEqual([]);
    await React.act(async () => root.unmount());
  });
});
