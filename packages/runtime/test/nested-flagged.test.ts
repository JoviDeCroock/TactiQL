/**
 * Each `<Hydrate>`'s HTML pass is its own api's (QA 7b2, finding 3). A layout's `<Hydrate>`
 * of the server's own api with a page's `<Hydrate>` of the visitor's api inside it is the
 * ordinary app-router shape: the page's client components render as the visitor (the inner
 * boundary used the outer one's client, so they went out anonymously, and the development
 * note said to add the flag the page's api had; added to the layout's api, it rendered the
 * service account into the visitor's page). A boundary without the flag inside a flagged
 * one keeps the outer client, as in the browser, where one client serves the tab.
 */
import { PassThrough } from 'node:stream';
import { createElement, Suspense, type ReactNode } from 'react';
import { renderToPipeableStream } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { connect, type CompiledDefinition } from '../src/client.ts';
import { Hydrate } from '../src/hydrate.ts';
import { QueryBoundary, startQuery } from '../src/react.ts';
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
const { Inserting } = (await import('@tactiql/runtime/insert-html')) as {
  Inserting: import('react').Context<((render: () => unknown) => void) | undefined>;
};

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
const page = createElement(
  QueryBoundary,
  { fallback: createElement('p', { id: 'me' }, 'not signed in') },
  createElement(Suspense, { fallback: 'loading' }, createElement(Me)),
);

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
  connect({
    url: 'http://localhost/api/graphql',
    fetch,
    preferGetMethod: false,
    fetchOptions: { headers: { authorization: `Bearer ${token}` } },
    ...(flag ? { clientComponentsAsVisitor: true } : {}),
  });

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
  artifact: {
    kind: 'query',
    name: 'Me_notesQuery',
    id: 'notes',
    document: 'query Me_notesQuery { viewer { __typename id name } }',
    typenames: ['User'],
  },
  variables: () => [{}, undefined],
  read: (data) => (data as { viewer: { name: string } }).viewer,
};
function Notes() {
  const me = startQuery(other) as { name: string };
  return createElement('p', { id: 'notes' }, `notes of ${me.name}`);
}
const boundaryOf = (child: ReactNode, id: string) =>
  createElement(
    QueryBoundary,
    { fallback: createElement('p', { id }, 'not signed in') },
    createElement(Suspense, { fallback: 'loading' }, child),
  );

/** `<Hydrate api>` as a server component renders it, in a request. */
async function hydrate(
  api: { client: import('@urql/core').Client },
  children: ReactNode,
  kind: 'request' | 'prerender' = 'request',
) {
  framework.scope = { kind };
  const element = await Hydrate({ api, url: '/api/graphql', children });
  framework.scope = undefined;
  return element as ReactNode;
}
const end = () => framework.released.splice(0).forEach((release) => release());
const everything = (out: { html: string; scripts: string[] }, element: unknown) =>
  out.html +
  out.scripts.join() +
  JSON.stringify(element, (key, value) =>
    key === '_owner' || key === '_store' || typeof value === 'function' || typeof value === 'symbol'
      ? undefined
      : value,
  );

describe('a flagged <Hydrate> inside another <Hydrate>', () => {
  it("the page's flagged <Hydrate> inside a layout's <Hydrate> of the service api: its client components are rendered as the visitor, and nothing is said", async () => {
    const server = membersApi();
    globalThis.fetch = server.fetch as typeof fetch;
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    // The guide, "Signed-in apps": the server's own api for what is the same for everyone (a layout), the visitor's per request (the page).
    const service = connect({
      url: 'http://localhost/api/graphql',
      fetch: server.fetch,
      preferGetMethod: false,
      fetchOptions: { headers: { authorization: 'Bearer tok-service' } },
    });
    const visitor = visitorApi(server.fetch, 'tok-ada');
    const inner = await hydrate(visitor, page);
    expect(String((inner as unknown as { props: { visitor: string } }).props.visitor)).toMatch(/^[0-9a-f]{32}$/);
    const outer = await hydrate(service, inner);
    const out = await htmlPass(outer);
    end();
    // It went out without the visitor's token, and the note said to add the flag the page's api has.
    expect({
      html: out.html.includes('<p id="me">Ada</p>'),
      sent: server.requests.map((sent) => sent.authorization),
      said: [...warn.mock.calls, ...error.mock.calls].map((call) => String(call[0])),
    }).toEqual({ html: true, sent: ['Bearer tok-ada'], said: [] });
  });

  it("control: the same page without the layout's <Hydrate> is rendered as the visitor", async () => {
    const server = membersApi();
    const out = await request(visitorApi(server.fetch, 'tok-ada'));
    out.end();
    expect(out.html).toContain('<p id="me">Ada</p>');
    expect(server.requests.map((sent) => sent.authorization)).toEqual(['Bearer tok-ada']);
  });

  it("the flag on the layout's service api as well (what the old note led to): the page's components are still the visitor's", async () => {
    const server = membersApi();
    globalThis.fetch = server.fetch as typeof fetch;
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const service = connect({
      url: 'http://localhost/api/graphql',
      fetch: server.fetch,
      preferGetMethod: false,
      fetchOptions: { headers: { authorization: 'Bearer tok-service' } },
      clientComponentsAsVisitor: true,
    });
    const visitor = visitorApi(server.fetch, 'tok-ada');
    const inner = await hydrate(visitor, page);
    const outer = await hydrate(service, inner);
    const out = await htmlPass(outer);
    end();
    expect(out.html).toContain('<p id="me">Ada</p>');
    expect(out.html).not.toContain('Service');
  });

  /** A layout with a client component of its own (Notes) and the page (Me) inside a nested Suspense boundary. */
  const layoutWith = (pageElement: ReactNode) =>
    createElement(
      'main',
      null,
      boundaryOf(createElement(Notes), 'notes'),
      boundaryOf(createElement('section', null, pageElement), 'page'),
    );

  it("layout of the service api, page of the visitor's api: the page as the visitor; the layout's component without the service token, and the note names the api it went without", async () => {
    const server = membersApi();
    globalThis.fetch = server.fetch as typeof fetch;
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const service = connect({
      url: 'http://localhost/api/graphql',
      fetch: server.fetch,
      preferGetMethod: false,
      fetchOptions: { headers: { authorization: 'Bearer tok-service' } },
    });
    const visitor = visitorApi(server.fetch, 'tok-ada');
    const inner = await hydrate(visitor, page);
    const outer = await hydrate(service, layoutWith(inner));
    const out = await htmlPass(outer);
    end();
    expect(out.html).toContain('<p id="me">Ada</p>');
    expect(out.html).not.toContain('Service');
    const sent = Object.fromEntries(server.requests.map((each) => [each.operation, each.authorization]));
    expect(sent).toEqual({ Me_viewerQuery: 'Bearer tok-ada', Me_notesQuery: null });
    const said = warn.mock.calls.map((call) => String(call[0])).join('\n');
    expect(said).toContain("Me_notesQuery was sent by the server's HTML pass");
    expect(said).toContain('the api of http://localhost/api/graphql');
    expect(said).not.toContain('Me_viewerQuery');
  });

  it("layout of the visitor's api, page of the service api: both as the visitor (the inner boundary keeps the outer client, as the browser does); the service token is never sent", async () => {
    const server = membersApi();
    globalThis.fetch = server.fetch as typeof fetch;
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const service = connect({
      url: 'http://localhost/api/graphql',
      fetch: server.fetch,
      preferGetMethod: false,
      fetchOptions: { headers: { authorization: 'Bearer tok-service' } },
    });
    const visitor = visitorApi(server.fetch, 'tok-ada');
    const inner = await hydrate(service, page);
    const outer = await hydrate(visitor, layoutWith(inner));
    const out = await htmlPass(outer);
    end();
    expect(out.html).toContain('<p id="me">Ada</p>');
    expect(out.html).toContain('<p id="notes">notes of Ada</p>');
    expect(server.requests.map((each) => each.authorization)).toEqual(['Bearer tok-ada', 'Bearer tok-ada']);
    expect(everything(out, outer)).not.toContain('tok-');
  });
});
