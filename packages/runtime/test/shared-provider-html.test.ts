/**
 * A urql Provider client made once for the server process (a module-level client in a
 * 'use client' layout) above `<Hydrate>` (QA 7b2, finding 2): the HTML pass restored each
 * request's payload into that one client and rendered the next visitor's client components
 * from its cache, so Grace's HTML held Ada's name while a warning said it could not. From the
 * client's second request on, `<Hydrate>` renders from a client of its own and restores
 * nothing into the shared one; a per-request Provider client is still the one used.
 */
import { PassThrough } from 'node:stream';
import { createElement, Suspense, type ReactNode } from 'react';
import { renderToPipeableStream } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { connect, type CompiledDefinition } from '../src/client.ts';
import { Hydrate } from '../src/hydrate.ts';
import { htmlPassClient, tabClient, visitorsFiled, VISITOR_TTL, fileVisitor, type BrowserClientConfig } from '../src/hydration.ts';
import { Provider, QueryBoundary, startQuery } from '../src/react.ts';
import { resetHydration } from '../src/testing.ts';

// Each test is a new page for <Hydrate> (see resetHydration).
afterEach(resetHydration);

/** The framework's way to insert HTML: one per request, in a context, as Next.js gives it. */
vi.mock('@tactiql/runtime/insert-html', async () => {
  const { createContext, useContext } = await import('react');
  const Inserting = createContext<((render: () => unknown) => void) | undefined>(undefined);
  return { Inserting, useInsertHTML: () => useContext(Inserting) };
});
// @ts-expect-error: only the mock above has it.
const { Inserting } = (await import('@tactiql/runtime/insert-html')) as { Inserting: import('react').Context<((render: () => unknown) => void) | undefined> };

/** The framework's render store and `after()`, as `@tactiql/next` gives them: set by each test's "request". */
const framework = vi.hoisted(() => ({
  scope: undefined as { kind: 'request' | 'prerender' } | undefined,
  /** What `after()` was given: run when the test ends the response. */
  released: [] as (() => void)[],
  hasAfter: true,
}));
vi.mock('@tactiql/runtime/request', () => ({
  currentRender: () => framework.scope,
  requestSignal: () => undefined,
  afterResponse: (release: () => void) => {
    if (!framework.hasAfter) return false;
    framework.released.push(release);
    return true;
  },
}));

const viewer: CompiledDefinition = {
  arity: 0,
  artifact: { kind: 'query', name: 'Me_viewerQuery', id: 'viewer', document: 'query Me_viewerQuery { viewer { __typename id name } }', typenames: ['User'] },
  variables: () => [{}, undefined],
  read: (data) => (data as { viewer: { name: string } }).viewer,
};

/** An API that answers the viewer for a bearer token and rejects a request without one. */
function membersApi(delays: Record<string, number> = {}) {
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
const page = createElement(QueryBoundary, { fallback: createElement('p', { id: 'me' }, 'not signed in') }, createElement(Suspense, { fallback: 'loading' }, createElement(Me)));

/** Renders what `<Hydrate>` returned as the HTML pass of one request: its HTML, the scripts its inserted HTML sent, and the errors React left to the browser. */
function htmlPass(tree: ReactNode): Promise<{ html: string; scripts: string[]; errors: string[] }> {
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

/** One request: `<Hydrate api>` in its server components, then its HTML pass; the response ends after it. */
async function request(api: { client: import('@urql/core').Client }, kind: 'request' | 'prerender' = 'request') {
  framework.scope = { kind };
  const element = await Hydrate({ api, url: '/api/graphql', children: page });
  framework.scope = undefined;
  const props = (element as { props: Record<string, unknown> }).props;
  const out = await htmlPass(element as ReactNode);
  return { ...out, props, end: () => framework.released.splice(0).forEach((release) => release()) };
}

/** A visitor's api, made per request from their token (as `cache(async () => connect(...))` reading cookies() does). */
const visitorApi = (fetch: typeof globalThis.fetch, token: string, flag = true) =>
  connect({ url: 'http://localhost/api/graphql', fetch, preferGetMethod: false, fetchOptions: { headers: { authorization: `Bearer ${token}` } }, ...(flag ? { clientComponentsAsVisitor: true } : {}) });

let fetchBefore: typeof globalThis.fetch;
beforeEach(() => {
  fetchBefore = globalThis.fetch;
  framework.released.length = 0;
  framework.hasAfter = true;
});
afterEach(() => {
  globalThis.fetch = fetchBefore;
  framework.scope = undefined;
  (globalThis as unknown as Record<symbol, Map<string, unknown> | undefined>)[Symbol.for('tactiql.visitors')]?.clear();
  vi.restoreAllMocks();
});


const other: CompiledDefinition = {
  arity: 0,
  artifact: { kind: 'query', name: 'Me_notesQuery', id: 'notes', document: 'query Me_notesQuery { viewer { __typename id name } }', typenames: ['User'] },
  variables: () => [{}, undefined],
  read: (data) => (data as { viewer: { name: string } }).viewer,
};
function Notes() {
  const me = startQuery(other) as { name: string };
  return createElement('p', { id: 'notes' }, `notes of ${me.name}`);
}
const boundaryOf = (child: ReactNode, id: string) =>
  createElement(QueryBoundary, { fallback: createElement('p', { id }, 'not signed in') }, createElement(Suspense, { fallback: 'loading' }, child));

/** `<Hydrate api>` as a server component renders it, in a request. */
async function hydrate(api: { client: import('@urql/core').Client }, children: ReactNode, kind: 'request' | 'prerender' = 'request') {
  framework.scope = { kind };
  const element = await Hydrate({ api, url: '/api/graphql', children });
  framework.scope = undefined;
  return element as ReactNode;
}
const end = () => framework.released.splice(0).forEach((release) => release());
const everything = (out: { html: string; scripts: string[] }, element: unknown) => out.html + out.scripts.join() + JSON.stringify(element, (key, value) => (key === '_owner' || key === '_store' || typeof value === 'function' || typeof value === 'symbol' ? undefined : value));


describe('a Provider client the server shares between requests', () => {
  it('the second visitor\'s HTML holds the first visitor\'s data (her page preloads nothing; the client component reads the shared cache)', async () => {
    const server = membersApi();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    // A 'use client' layout's module-level client: one for the server process.
    const provided = connect({ url: 'http://localhost/api/graphql', fetch: server.fetch, preferGetMethod: false }).client;
    const adaApi = visitorApi(server.fetch, 'tok-ada');
    await adaApi.preload(viewer);
    const adaElement = await hydrate(adaApi, page);
    const ada = await htmlPass(createElement(Provider, { value: provided }, adaElement));
    expect(ada.html).toContain('<p id="me">Ada</p>');
    const graceApi = visitorApi(server.fetch, 'tok-grace');
    const graceElement = await hydrate(graceApi, page);
    const grace = await htmlPass(createElement(Provider, { value: provided }, graceElement));
    end();
    // A flagged boundary renders from its own api's client: the Provider's is not used for it at all.
    expect(warn).not.toHaveBeenCalled();
    expect(grace.html).not.toContain('Ada');
    expect(grace.html).toContain('<p id="me">Grace</p>');
    expect(everything(grace, graceElement)).not.toContain('Ada');
  });

  it('both pages preload their own viewer, rendered interleaved (Grace\'s server components first, her HTML pass last): Grace\'s HTML holds Ada', async () => {
    const server = membersApi();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const provided = connect({ url: 'http://localhost/api/graphql', fetch: server.fetch, preferGetMethod: false }).client;
    const graceApi = visitorApi(server.fetch, 'tok-grace');
    await graceApi.preload(viewer);
    const graceElement = await hydrate(graceApi, page);
    await new Promise((resolve) => setTimeout(resolve, 5));
    const adaApi = visitorApi(server.fetch, 'tok-ada');
    await adaApi.preload(viewer);
    const adaElement = await hydrate(adaApi, page);
    const ada = await htmlPass(createElement(Provider, { value: provided }, adaElement));
    expect(ada.html).toContain('<p id="me">Ada</p>');
    const grace = await htmlPass(createElement(Provider, { value: provided }, graceElement));
    end();
    // Grace's own payload, not what the shared client holds (her payload counted as older than Ada's).
    expect(grace.html).toBe(ada.html.replace('Ada', 'Grace'));
  });

  it('a Provider client made per request (each render its own) is the one the HTML pass uses, with nothing said', async () => {
    const server = membersApi();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    for (const [token, name] of [['tok-ada', 'Ada'], ['tok-grace', 'Grace']] as const) {
      const own = connect({ url: 'http://localhost/api/graphql', fetch: server.fetch, preferGetMethod: false, fetchOptions: { headers: { authorization: `Bearer ${token}` } } });
      const element = await hydrate(visitorApi(server.fetch, token, false), page);
      const out = await htmlPass(createElement(Provider, { value: own.client }, element));
      expect(out.html).toContain(`<p id="me">${name}</p>`);
    }
    end();
    expect(warn).not.toHaveBeenCalled();
  });

  it('apis without the flag (the Provider\'s client is the HTML pass\'s): from its second request on <Hydrate> renders from a client of its own, and says so once', async () => {
    const server = membersApi();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const provided = connect({ url: 'http://localhost/api/graphql', fetch: server.fetch, preferGetMethod: false }).client;
    const adaApi = visitorApi(server.fetch, 'tok-ada', false);
    await adaApi.preload(viewer);
    const ada = await htmlPass(createElement(Provider, { value: provided }, await hydrate(adaApi, page)));
    expect(ada.html).toContain('<p id="me">Ada</p>');
    for (const token of ['tok-grace', 'tok-service']) {
      const element = await hydrate(visitorApi(server.fetch, token, false), page);
      const out = await htmlPass(createElement(Provider, { value: provided }, element));
      // Nothing preloaded and no flag: the HTML pass is anonymous, and leaves the query to the browser.
      expect(everything(out, element)).not.toContain('Ada');
    }
    end();
    expect(warn.mock.calls.map((call) => String(call[0])).filter((said) => said.includes('serves more than one server request'))).toHaveLength(1);
  });
});
