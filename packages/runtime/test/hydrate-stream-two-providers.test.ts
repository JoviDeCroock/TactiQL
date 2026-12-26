/**
 * Two urql Providers on one page (a layout's client and a widget's, of the same account and
 * endpoint), a `<Hydrate>` under each, with what client components fetch while the server renders
 * them sent in the HTML it streams (Next.js's `useServerInsertedHTML`, see hydrate-stream.test.ts).
 * In the browser each boundary's client reads what the server rendered under it: no request,
 * nothing said. hydrate-two-providers.test.ts has the same page with the payloads as props.
 * The server half runs first, without a DOM, as a server does.
 */
import { PassThrough } from 'node:stream';
import { cacheExchange, fetchExchange, type Client } from '@urql/core';
import { createElement, Suspense, type ReactNode } from 'react';
import { renderToPipeableStream } from 'react-dom/server';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { connect, type CompiledDefinition } from '../src/client.ts';
import { HydrateClient } from '../src/hydrate-client.ts';
import type { BrowserClientConfig } from '../src/hydration.ts';
import { Provider, startQuery } from '../src/react.ts';
import { resetHydration } from '../src/testing.ts';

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

const definition = (name: string, field: string): CompiledDefinition => ({
  arity: 0,
  artifact: {
    kind: 'query',
    name,
    id: name,
    document: `query ${name} { ${field} { __typename id name } }`,
    typenames: ['User'],
  },
  variables: () => [{}, undefined],
  read: (data) => (data as Record<string, { name: string }>)[field]!.name,
});
const viewer = definition('StreamTwoViewerQuery', 'viewer');
const friend = definition('StreamTwoFriendQuery', 'friend');
const Viewer = () => createElement('span', null, startQuery(viewer) as string);
const Friend = () => createElement('span', null, startQuery(friend) as string);

const config: BrowserClientConfig = {
  url: '/graphql',
  serverUrl: 'http://localhost/graphql-stream-two',
  preferGetMethod: false,
};
const user = (name: string) => ({ __typename: 'User', id: name, name });
/** A client of the account: each request named by the client that sent it, answered with `answer`'s users. */
const client = (name: string, answer: string, requests: string[]): Client =>
  connect({
    url: 'http://localhost/graphql-stream-two',
    preferGetMethod: false,
    exchanges: [cacheExchange, fetchExchange],
    fetch: async (_url: unknown, init?: RequestInit) => {
      requests.push(`${name}:${(JSON.parse(String(init?.body)) as { operationName: string }).operationName}`);
      return Response.json({ data: { viewer: user(`viewer (${answer})`), friend: user(`friend (${answer})`) } });
    },
  }).client;

const side = (of: Client, child: ReactNode) =>
  createElement(
    Provider,
    { value: of },
    createElement(
      HydrateClient,
      { config, results: {}, sentAt: Date.now() },
      createElement(Suspense, { fallback: 'loading' }, child),
    ),
  );
const page = (shell: Client, widget: Client) =>
  createElement('main', null, side(shell, createElement(Viewer)), side(widget, createElement(Friend)));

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

/** What the server half sent, for the browser half. */
const streamed: { html?: string; scripts?: string[] } = {};

describe('on the server', () => {
  it("each Provider's client streams what was rendered under its boundary", async () => {
    const requests: string[] = [];
    const { html, scripts } = await renderRequest(
      page(client('shell', 'server', requests), client('widget', 'server', requests)),
    );
    expect(html).toContain('viewer (server)');
    expect(html).toContain('friend (server)');
    expect(requests.sort()).toEqual(['shell:StreamTwoViewerQuery', 'widget:StreamTwoFriendQuery']);
    expect(scripts.join('\n')).toContain('viewer (server)');
    expect(scripts.join('\n')).toContain('friend (server)');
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

  it("each boundary's client reads what the server streamed for what is under it: the server's data, no request, nothing said", async () => {
    expect(streamed.scripts?.length).toBeGreaterThan(0);
    for (const script of streamed.scripts!) new Function(script)();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const requests: string[] = [];
    const container = document.createElement('div');
    container.innerHTML = streamed.html!;
    const errors: unknown[] = [];
    let root!: ReturnType<typeof ReactDOM.hydrateRoot>;
    try {
      await React.act(async () => {
        root = ReactDOM.hydrateRoot(
          container as unknown as Element,
          page(client('shell', 'browser', requests), client('widget', 'browser', requests)),
          {
            onRecoverableError: (error) => errors.push(error),
          },
        );
      });
      await React.act(async () => {});
      expect({
        shown: container.textContent,
        requests,
        errors,
        said: warn.mock.calls.map((call) => String(call[0])),
      }).toEqual({
        shown: 'viewer (server)friend (server)',
        requests: [],
        errors: [],
        said: [],
      });
    } finally {
      await React.act(async () => root.unmount());
      warn.mockRestore();
    }
  });
});
