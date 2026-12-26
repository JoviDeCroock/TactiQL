/**
 * What the tests of a signed-in page share: an API that answers for a bearer token, the page, and the
 * HTML pass of what `<Hydrate>` returned. A test file that imports this mocks
 * `@tactiql/runtime/insert-html` with insert-html-mock.ts and `@tactiql/runtime/request` with request-mock.ts.
 */
import { PassThrough } from 'node:stream';
import type { Client } from '@urql/core';
import { createElement, Suspense, type ReactNode } from 'react';
import { renderToPipeableStream } from 'react-dom/server';
import { afterEach, beforeEach, vi } from 'vitest';
import { connect, type CompiledDefinition } from '../src/client.ts';
import { Hydrate } from '../src/hydrate.ts';
import { QueryBoundary, startQuery } from '../src/react.ts';
import { resetHydration } from '../src/testing.ts';
import { Inserting } from './insert-html-mock.ts';
import { framework } from './request-mock.ts';

let fetchBefore: typeof globalThis.fetch;
beforeEach(() => {
  fetchBefore = globalThis.fetch;
  framework.released.length = 0;
  framework.hasAfter = true;
});
afterEach(() => {
  // Each test is a new page for <Hydrate> (see resetHydration).
  resetHydration();
  globalThis.fetch = fetchBefore;
  framework.scope = undefined;
  (globalThis as unknown as Record<symbol, Map<string, unknown> | undefined>)[Symbol.for('tactiql.visitors')]?.clear();
  vi.restoreAllMocks();
});

export const viewer: CompiledDefinition = {
  arity: 0,
  artifact: {
    kind: 'query',
    name: 'Me_viewerQuery',
    id: 'viewer',
    document: 'query Me_viewerQuery { viewer { __typename id name } }',
    typenames: ['User'],
  },
  variables: () => [{}, undefined],
  read: (data) => (data as { viewer: { name: string } }).viewer,
};

/** An API that answers the viewer for a bearer token and rejects a request without one. */
export function membersApi(delays: Record<string, number> = {}) {
  const members: Record<string, string> = { 'tok-ada': 'Ada', 'tok-grace': 'Grace', 'tok-service': 'Service' };
  const requests: { operation: string; authorization: string | null; cookie: string | null }[] = [];
  const fetch = async (_url: unknown, init?: RequestInit): Promise<Response> => {
    const headers = new Headers(init?.headers);
    const authorization = headers.get('authorization');
    const body = JSON.parse(String(init?.body)) as { operationName: string };
    requests.push({ operation: body.operationName, authorization, cookie: headers.get('cookie') });
    const token = authorization?.replace(/^Bearer /, '') ?? '';
    await new Promise((resolve) => setTimeout(resolve, delays[token] ?? 2));
    const name = members[token];
    if (!name) return Response.json({ errors: [{ message: 'Not signed in' }], data: null });
    return Response.json({ data: { viewer: { __typename: 'User', id: `u-${name}`, name } } });
  };
  return { requests, fetch };
}

function Me() {
  const me = startQuery(viewer) as { name: string };
  return createElement('p', { id: 'me' }, me.name);
}

/**
 * A server renders a query that failed as its Suspense fallback and leaves it to the browser
 * (React's onError gets the error), so an anonymous visitor's page holds "loading".
 */
export const page = createElement(
  QueryBoundary,
  { fallback: createElement('p', { id: 'me' }, 'not signed in') },
  createElement(Suspense, { fallback: 'loading' }, createElement(Me)),
);

/** Renders what `<Hydrate>` returned as the HTML pass of one request: its HTML, the scripts its inserted HTML sent, and the errors React left to the browser. */
export function htmlPass(tree: ReactNode): Promise<{ html: string; scripts: string[]; errors: string[] }> {
  const renders: (() => unknown)[] = [];
  const insert = (render: () => unknown) => void renders.push(render);
  return new Promise((resolve, reject) => {
    const sink = new PassThrough();
    let html = '';
    const scripts: string[] = [];
    const errors: string[] = [];
    sink.setEncoding('utf8');
    sink.on('data', (text: string) => (html += text));
    sink.on('end', () => resolve({ html, scripts, errors }));
    const stream = renderToPipeableStream(createElement(Inserting.Provider, { value: insert }, tree), {
      onAllReady: () => {
        // A throw here rejects the render: the stream is never piped, and nothing else would.
        try {
          for (const render of renders) {
            const element = render() as { props: { dangerouslySetInnerHTML: { __html: string } } } | null;
            if (element) scripts.push(element.props.dangerouslySetInnerHTML.__html);
          }
          stream.pipe(sink);
        } catch (error) {
          reject(error);
        }
      },
      onError: (error) => void errors.push(String(error)),
      onShellError: reject,
    });
  });
}

/** `<Hydrate api>` as a server component renders it, in a request. */
export async function hydrate(
  api: { client: Client },
  children: ReactNode,
  kind: NonNullable<typeof framework.scope>['kind'] = 'request',
) {
  framework.scope = { kind };
  const element = await Hydrate({ api, url: '/api/graphql', children });
  framework.scope = undefined;
  return element as ReactNode;
}
/** The response ended: what `after()` was given runs. */
export const end = () => framework.released.splice(0).forEach((release) => release());

/** One request: `<Hydrate api>` around the page in its server components, then its HTML pass; the response ends after it. */
export async function request(api: { client: Client }, kind?: NonNullable<typeof framework.scope>['kind']) {
  const element = await hydrate(api, page, kind);
  const { props } = element as unknown as { props: Record<string, unknown> };
  return { ...(await htmlPass(element)), props, end };
}

/** A visitor's api, made per request from their token (as `cache(async () => connect(...))` reading cookies() does). */
export const visitorApi = (fetch: typeof globalThis.fetch, token: string, flag = true) =>
  connect({
    url: 'http://localhost/api/graphql',
    fetch,
    preferGetMethod: false,
    fetchOptions: { headers: { authorization: `Bearer ${token}` } },
    ...(flag ? { clientComponentsAsVisitor: true } : {}),
  });

/** The HTML, the scripts and the element one request sent the browser. */
export const everything = (out: { html: string; scripts: string[] }, element: unknown) =>
  out.html +
  out.scripts.join() +
  JSON.stringify(element, (key, value) =>
    key === '_owner' || key === '_store' || typeof value === 'function' || typeof value === 'symbol'
      ? undefined
      : value,
  );
