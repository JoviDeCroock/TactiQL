/**
 * `startQuery(todo)` on the server and through `<Hydrate>`, with a `<Later>` inside the
 * component: the compiler's own output (compiled-project.ts), React's streaming renderer, and
 * graphql-js 17.1 answering `@defer` over `multipart/mixed` (incremental.ts). The todo is asked
 * again by `todo(id:)` (`refetch: { Todo: 'todo' }`: the schema has no `node`). As
 * later-server.test.ts: the HTML pass renders each query's complete result (no pending), its
 * script sends both, and the browser hydrates that HTML from them without asking again. The
 * server half runs first, without a DOM, as a server does.
 */
import { PassThrough } from 'node:stream';
import { rmSync } from 'node:fs';
import { cacheExchange, fetchExchange, type Client } from '@urql/core';
import { createElement, Suspense, type ReactNode } from 'react';
import { renderToPipeableStream } from 'react-dom/server';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import { connect } from '../src/client.ts';
import { HydrateClient } from '../src/hydrate-client.ts';
import type { BrowserClientConfig } from '../src/hydration.ts';
import { Provider } from '../src/react.ts';
import { resetHydration } from '../src/testing.ts';
import { build, scratch } from './compiled-project.ts';
import { createDeferServer, sdl } from './incremental.ts';
import { until } from './scenarios.ts';

afterEach(resetHydration);
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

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

const app = `import { Later, startQuery, type Todo } from './graphql';

function Comments({ todo }: { todo: Todo }) {
  return <ul>{todo.comments({ first: 5 }).map((comment) => <li key={comment.id}>{comment.body}</li>)}</ul>;
}

export function Details({ todo }: { todo: Todo }) {
  const more = startQuery(todo);
  return (
    <section>
      <p>{todo.text}: {more.note};</p>
      <Later pending={<p>Loading comments…</p>}>
        <Comments todo={more} />
      </Later>
    </section>
  );
}

export function Page({ id }: { id: string }) {
  const todo = startQuery().todo({ id });
  return todo ? <Details todo={todo} /> : <p>none</p>;
}
`;

let built: Awaited<ReturnType<typeof build>> | undefined;
const project = async () =>
  (built ??= await build('again-server', 'react', sdl, { 'App.tsx': app }, 'App.tsx', { refetch: { Todo: 'todo' } }));

const config: BrowserClientConfig = { url: '/graphql', serverUrl: 'http://localhost/graphql', preferGetMethod: false };
const clientOf = (fetch: typeof globalThis.fetch): Client =>
  connect({ url: 'http://localhost/graphql', fetch, preferGetMethod: false, exchanges: [cacheExchange, fetchExchange] })
    .client;
const boundary = (client: Client) =>
  createElement(
    Provider,
    { value: client },
    createElement(
      HydrateClient,
      { config, results: {}, sentAt: Date.now() },
      createElement(Suspense, { fallback: 'loading' }, createElement(built!.exports.Page, { id: 't1' })),
    ),
  );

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

describe('on the server', () => {
  it(
    "compiles: the part is in the todo's own query, deferred",
    async () => {
      const { compiled } = await project();
      // The label's line break and escaped quotes are urql's sanitizeDocument, as sent (see later.test.ts).
      expect(compiled['App.tsx']).toMatch(
        /query App_DetailsQuery\(\$id: ID!, \$keyed: Boolean!\) \{\\n {2}todo_\w+: todo\(id: \$id\) @include\(if: \$keyed\) \{(?:(?!query )[\s\S])*\.\.\.App_Comments_todo @defer\(label: (?:\\n)?\\"App_Details_Comments\\"\)/,
      );
    },
    compileLimit(1),
  );

  it(
    "the HTML pass renders the todo's own query complete (no pending), and its script sends that result",
    async () => {
      await project();
      const server = createDeferServer();
      const comments = { release: () => {} };
      server.hold = () => new Promise<void>((resolve) => (comments.release = resolve));
      const rendered = renderRequest(boundary(clientOf(server.fetch)));
      await until(() =>
        expect(server.requests.map((request) => request.operation)).toEqual(['App_PageQuery', 'App_DetailsQuery']),
      );
      await until(() => expect(server.payloads[1]).toHaveLength(1));
      comments.release();
      const { html, scripts } = await rendered;
      expect(html.replace(/<!--.*?-->/g, '')).toContain('<p>first: n1;</p><ul><li>hello</li></ul>');
      expect(html).not.toContain('Loading comments');
      expect(server.requests.map((request) => request.operation)).toEqual(['App_PageQuery', 'App_DetailsQuery']);
      expect(scripts.join('\n')).toContain('hello');
      expect(scripts.join('\n')).toContain('first');
      Object.assign(streamed, { html, scripts });
    },
    compileLimit(1),
  );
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

  it("hydrates the server's HTML from what it streamed: the todo and its comments at once, no request, no pending", async () => {
    expect(streamed.scripts).toBeDefined();
    for (const script of streamed.scripts!) new Function(script)();
    const server = createDeferServer();
    const container = document.createElement('div');
    container.innerHTML = streamed.html!;
    const errors: unknown[] = [];
    let root!: ReturnType<typeof ReactDOM.hydrateRoot>;
    await React.act(async () => {
      root = ReactDOM.hydrateRoot(container as unknown as Element, boundary(clientOf(server.fetch)), {
        onRecoverableError: (error) => errors.push(error),
      });
    });
    expect(container.textContent).toBe('first: n1;hello');
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(server.requests).toEqual([]);
    expect(errors).toEqual([]);
    await React.act(async () => root.unmount());
  });
});
