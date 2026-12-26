/**
 * Signed-in apps: what client components fetch while a server renders them to HTML goes out
 * with the visitor's options only when the api says they are the visitor's
 * (`connect({ ..., clientComponentsAsVisitor: true })`). `<Hydrate>` files those options
 * (never the client) under a random handle on `globalThis`, the HTML pass makes its client
 * from them, and the entry is gone when the response ended. Without the flag the HTML pass
 * is anonymous, as before, and development says so for an api with options of its own.
 * An api that cannot be a visitor's (a prerender, one api for every request) is refused.
 * The server half runs without a DOM, as a server does.
 */
import { PassThrough } from 'node:stream';
import { createElement, Suspense, type ReactNode } from 'react';
import { renderToPipeableStream } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { connect, type CompiledDefinition } from '../src/client.ts';
import { Hydrate } from '../src/hydrate.ts';
import {
  htmlPassClient,
  tabClient,
  visitorsFiled,
  VISITOR_TTL,
  fileVisitor,
  type BrowserClientConfig,
} from '../src/hydration.ts';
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
const { Inserting } = (await import('@tactiql/runtime/insert-html')) as {
  Inserting: import('react').Context<((render: () => unknown) => void) | undefined>;
};

/** The framework's render store and `after()`, as `@tactiql/next` gives them: set by each test's "request". */
const framework = vi.hoisted(() => ({
  scope: undefined as { kind: 'request' | 'private' | 'prerender' | 'cache'; name?: string } | undefined,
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

/**
 * An HTML pass that a framework stops (a prerender's, aborted once its shell is in): what it
 * rendered by then.
 */
function stoppedPass(tree: ReactNode, after = 50): Promise<string> {
  const insert = () => {};
  return new Promise((resolve, reject) => {
    const sink = new PassThrough();
    let html = '';
    sink.setEncoding('utf8');
    sink.on('data', (text: string) => (html += text));
    sink.on('end', () => resolve(html));
    const stream = renderToPipeableStream(createElement(Inserting.Provider, { value: insert }, tree), {
      onShellReady: () => {
        stream.pipe(sink);
        setTimeout(() => stream.abort(), after);
      },
      onError: () => {},
      onShellError: reject,
    });
  });
}

/** One request: `<Hydrate api>` in its server components, then its HTML pass; the response ends after it. */
async function request(
  api: { client: import('@urql/core').Client },
  kind: 'request' | 'private' | 'prerender' | 'cache' = 'request',
) {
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

/** The HTML, the scripts and the props one request sent the browser. */
const everything = (out: { html: string; scripts: string[]; props: Record<string, unknown> }) =>
  out.html + out.scripts.join() + JSON.stringify(out.props, (key, value) => (key === 'children' ? undefined : value));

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

describe('the HTML pass of a signed-in page', () => {
  it("with clientComponentsAsVisitor: a client component's query goes out with the api's options, and its answer is in the HTML", async () => {
    const server = membersApi();
    const { html, scripts, props, end } = await request(visitorApi(server.fetch, 'tok-ada'));
    expect(html).toContain('<p id="me">Ada</p>');
    expect(server.requests).toEqual([{ operation: 'Me_viewerQuery', authorization: 'Bearer tok-ada', cookie: null }]);
    // The browser gets the answer (streamed) and a handle: never the token or the options.
    expect(scripts.join()).toContain('Ada');
    expect(JSON.stringify(props)).not.toContain('tok-ada');
    expect(String(props.visitor)).toMatch(/^[0-9a-f]{32}$/);
    expect(html + scripts.join()).not.toContain('tok-ada');
    expect(visitorsFiled()).toBe(1);
    end();
    expect(visitorsFiled()).toBe(0);
  });

  it("without the flag: the HTML pass sends the query without the api's options, as before, files nothing, and development says so once per query", async () => {
    const server = membersApi();
    globalThis.fetch = server.fetch as typeof fetch;
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const first = await request(visitorApi(server.fetch, 'tok-ada', false));
    expect(first.html).not.toContain('Ada');
    expect(first.errors.join()).toContain('Not signed in');
    expect(server.requests).toEqual([{ operation: 'Me_viewerQuery', authorization: null, cookie: null }]);
    expect(first.props.visitor).toBeUndefined();
    // Only that the api has options the HTML pass goes without: not their names (they would be in the page).
    expect(first.props.withheld).toBe(true);
    expect(visitorsFiled()).toBe(0);
    const notes = warn.mock.calls.map((call) => String(call[0])).filter((message) => message.includes('HTML pass'));
    expect(notes).toHaveLength(1);
    expect(notes[0]).toContain("Me_viewerQuery was sent by the server's HTML pass");
    expect(notes[0]).toContain('the api of http://localhost/api/graphql, with fetchOptions, fetch or exchanges');
    expect(notes[0]).toContain('clientComponentsAsVisitor: true');
    expect(notes[0]).toContain("never for an api that holds the server's own token");
    expect(notes[0]).toContain('void api.preload(definition, arg)');
    first.end();
    // Once per query.
    await request(visitorApi(server.fetch, 'tok-grace', false)).then((done) => done.end());
    expect(warn.mock.calls.filter((call) => String(call[0]).includes('HTML pass'))).toHaveLength(1);
  });

  it('an api with only a url (nothing of its own to go without): no note', async () => {
    const server = membersApi();
    globalThis.fetch = server.fetch as typeof fetch;
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const done = await request(connect({ url: 'http://localhost/api/graphql', preferGetMethod: false }));
    expect(done.props.withheld).toBeUndefined();
    done.end();
    expect(warn).not.toHaveBeenCalled();
  });

  it('two requests at once with two tokens, one of them slow: each HTML pass sends its own token and holds its own data', async () => {
    const server = membersApi({ 'tok-ada': 150 });
    const ada = request(visitorApi(server.fetch, 'tok-ada'));
    const grace = request(visitorApi(server.fetch, 'tok-grace'));
    const [one, two] = await Promise.all([ada, grace]);
    expect(one.html).toContain('<p id="me">Ada</p>');
    expect(two.html).toContain('<p id="me">Grace</p>');
    expect(one.html + one.scripts.join()).not.toContain('Grace');
    expect(two.html + two.scripts.join()).not.toContain('Ada');
    expect(server.requests.map((sent) => sent.authorization).sort()).toEqual(['Bearer tok-ada', 'Bearer tok-grace']);
    one.end();
    two.end();
    expect(visitorsFiled()).toBe(0);
  });

  it("streaming, interleaved by hand: the first visitor's HTML pass suspended on its query while a second request runs from start to end, then the first one's answer arrives: no crossing", async () => {
    const server = membersApi();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let adaAsked!: () => void;
    const asked = new Promise<void>((resolve) => (adaAsked = resolve));
    // Ada's query waits at the gate; Grace's goes straight through.
    const gated: typeof fetch = async (url, init) => {
      if (new Headers(init?.headers).get('authorization') === 'Bearer tok-ada') {
        adaAsked();
        await gate;
      }
      return server.fetch(url, init);
    };
    const ada = request(visitorApi(gated, 'tok-ada'));
    await asked;
    const grace = await request(visitorApi(gated, 'tok-grace'));
    expect(grace.html).toContain('<p id="me">Grace</p>');
    expect(everything(grace)).not.toContain('Ada');
    grace.end();
    release();
    const one = await ada;
    expect(one.html).toContain('<p id="me">Ada</p>');
    expect(everything(one)).not.toContain('Grace');
    expect(everything(one) + everything(grace)).not.toContain('tok-');
    one.end();
    expect(visitorsFiled()).toBe(0);
  });

  it("connect() hands urql's options to the client (fetchOptions as a function too, called per request, in the HTML pass as well); the browser's config has url, preferGetMethod and requestPolicy only", async () => {
    const server = membersApi();
    let calls = 0;
    const api = connect({
      url: 'http://localhost/api/graphql',
      fetch: server.fetch,
      preferGetMethod: false,
      requestPolicy: 'cache-and-network',
      fetchOptions: () => (calls++, { headers: { authorization: 'Bearer tok-grace' } }),
      clientComponentsAsVisitor: true,
    });
    const { html, props, end } = await request(api);
    expect(html).toContain('<p id="me">Grace</p>');
    expect(calls).toBeGreaterThan(0);
    expect(props.config).toEqual({
      url: '/api/graphql',
      serverUrl: 'http://localhost/api/graphql',
      preferGetMethod: false,
      requestPolicy: 'cache-and-network',
    });
    end();
  });

  it('ten thousand requests leave the registry empty', async () => {
    const server = membersApi();
    for (let index = 0; index < 10_000; index++) {
      framework.scope = { kind: 'request' };
      await Hydrate({ api: visitorApi(server.fetch, 'tok-ada'), children: null });
      framework.released.splice(0).forEach((release) => release());
    }
    framework.scope = undefined;
    expect(visitorsFiled()).toBe(0);
  });

  it('where nothing runs after the response (no after()), an entry expires by age when the next one is filed', () => {
    framework.hasAfter = false;
    const server = membersApi();
    const now = Date.now();
    fileVisitor(visitorApi(server.fetch, 'tok-ada').client, () => false, now);
    fileVisitor(visitorApi(server.fetch, 'tok-grace').client, () => false, now + 1000);
    expect(visitorsFiled()).toBe(2);
    fileVisitor(visitorApi(server.fetch, 'tok-ada').client, () => false, now + VISITOR_TTL + 1001);
    expect(visitorsFiled()).toBe(1);
    // (Expires with the next filing.)
    fileVisitor(visitorApi(server.fetch, 'tok-ada').client, () => false, now + 3 * VISITOR_TTL);
    expect(visitorsFiled()).toBe(1);
    fileVisitor(visitorApi(server.fetch, 'tok-ada').client, () => false, now + 5 * VISITOR_TTL);
    // Leave nothing for the next test.
    (globalThis as unknown as Record<symbol, Map<string, unknown>>)[Symbol.for('tactiql.visitors')]!.clear();
  });

  it('a handle that finds nothing (released already: an aborted request) is the url-only client, silently', async () => {
    const server = membersApi();
    globalThis.fetch = server.fetch as typeof fetch;
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    framework.scope = { kind: 'request' };
    const element = await Hydrate({ api: visitorApi(server.fetch, 'tok-ada'), url: '/api/graphql', children: page });
    framework.scope = undefined;
    // The response ended before the boundary's HTML was rendered.
    framework.released.splice(0).forEach((release) => release());
    const { html, errors } = await htmlPass(element as ReactNode);
    expect(html).not.toContain('Ada');
    expect(errors.join()).toContain('Not signed in');
    expect(server.requests).toEqual([{ operation: 'Me_viewerQuery', authorization: null, cookie: null }]);
    expect(warn).not.toHaveBeenCalled();
  });

  it("an HTML pass that is no visitor's request (Next.js renders the request's payload again as a prerender: in development, its validation of every page) sends nothing: what the payload holds renders, the rest waits", async () => {
    const server = membersApi();
    globalThis.fetch = server.fetch as typeof fetch;
    const api = visitorApi(server.fetch, 'tok-ada');
    framework.scope = { kind: 'request' };
    const element = await Hydrate({ api, url: '/api/graphql', children: page });
    const fetched = await (async () => {
      const ada = visitorApi(server.fetch, 'tok-ada');
      await ada.fetch(viewer);
      return Hydrate({ api: ada, url: '/api/graphql', children: page });
    })();
    framework.scope = undefined;
    expect(server.requests).toHaveLength(1);
    // While the request's entry is filed, and once the response ended and released it.
    for (const released of [false, true]) {
      if (released) framework.released.splice(0).forEach((release) => release());
      framework.scope = { kind: 'prerender' };
      try {
        const waiting = await stoppedPass(element as ReactNode);
        expect(waiting, `released: ${released}`).toContain('loading');
        expect(waiting).not.toContain('Ada');
        expect(await stoppedPass(fetched as ReactNode), `released: ${released}`).toContain('<p id="me">Ada</p>');
      } finally {
        framework.scope = undefined;
      }
      expect(server.requests, `released: ${released}`).toEqual([
        { operation: 'Me_viewerQuery', authorization: 'Bearer tok-ada', cookie: null },
      ]);
    }
  });

  it("the browser never looks a handle up: its client is the tab's for the config", () => {
    const server = membersApi();
    const config: BrowserClientConfig = {
      url: '/api/graphql',
      serverUrl: 'http://localhost/api/graphql',
      preferGetMethod: false,
    };
    const handle = fileVisitor(visitorApi(server.fetch, 'tok-ada').client, () => true)!;
    const window = {};
    Object.defineProperty(globalThis, 'window', { value: window, configurable: true });
    try {
      expect(htmlPassClient(config, handle, undefined)).toBe(tabClient(config));
    } finally {
      delete (globalThis as { window?: unknown }).window;
      (globalThis as unknown as Record<symbol, Map<string, unknown>>)[Symbol.for('tactiql.visitors')]!.clear();
    }
  });

  it("a flagged api's <Hydrate> under a urql Provider (a client layout giving a session's client) renders as the visitor: the boundary's api decides, not the client above it", async () => {
    const server = membersApi();
    // What a 'use client' layout renders on the server when it provides a client of its own
    // (a connect(signal) session's, say): one client for the server process, with no token.
    const provided = connect({
      url: 'http://localhost/api/graphql',
      fetch: server.fetch,
      preferGetMethod: false,
    }).client;
    framework.scope = { kind: 'request' };
    const element = await Hydrate({ api: visitorApi(server.fetch, 'tok-ada'), url: '/api/graphql', children: page });
    framework.scope = undefined;
    const { html } = await htmlPass(createElement(Provider, { value: provided }, element as ReactNode));
    expect(server.requests).toEqual([{ operation: 'Me_viewerQuery', authorization: 'Bearer tok-ada', cookie: null }]);
    expect(html).toContain('<p id="me">Ada</p>');
    framework.released.splice(0).forEach((release) => release());
  });
});

describe("an api that cannot be a visitor's", () => {
  it("in a prerender (or a 'use cache' scope): refused, and said once; client components render as an anonymous visitor", async () => {
    const server = membersApi();
    globalThis.fetch = server.fetch as typeof fetch;
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const service = connect({
      url: 'http://localhost/api/graphql',
      fetch: server.fetch,
      preferGetMethod: false,
      fetchOptions: { headers: { authorization: 'Bearer tok-service' } },
      clientComponentsAsVisitor: true,
    });
    const built = await request(service, 'prerender');
    expect(built.props.visitor).toBeUndefined();
    expect(built.html).not.toContain('Service');
    expect(built.errors.join()).toContain('Not signed in');
    expect(server.requests.map((sent) => sent.authorization)).toEqual([null]);
    expect(visitorsFiled()).toBe(0);
    expect(error).toHaveBeenCalledTimes(1);
    expect(String(error.mock.calls[0]![0])).toContain('in a render whose output serves other visitors');
    await request(service, 'prerender');
    expect(error).toHaveBeenCalledTimes(1);
  });

  it.each(['prerender-runtime', 'private-cache'])(
    "a render for one visitor that is not the response (Next.js's %s: a runtime prefetch, 'use cache: private') renders as the visitor, unrefused",
    async (name) => {
      const server = membersApi();
      globalThis.fetch = server.fetch as typeof fetch;
      const error = vi.spyOn(console, 'error').mockImplementation(() => {});
      framework.scope = { kind: 'private', name };
      const element = await Hydrate({ api: visitorApi(server.fetch, 'tok-ada'), url: '/api/graphql', children: page });
      framework.scope = undefined;
      expect((element as { props: { visitor?: string } }).props.visitor).toMatch(/^[0-9a-f]{32}$/);
      const { html } = await htmlPass(element as ReactNode);
      expect(html).toContain('<p id="me">Ada</p>');
      expect(server.requests.map((sent) => sent.authorization)).toEqual(['Bearer tok-ada']);
      expect(error).not.toHaveBeenCalled();
      framework.released.splice(0).forEach((release) => release());
    },
  );

  it.each([
    ['cache', "a 'use cache' function or component"],
    ['unstable-cache', 'unstable_cache()'],
  ])(
    "in a cache shared by every visitor (Next.js's %s), a visitor's api is refused where it is made, fetches or preloads; <Hydrate> refuses it; an api without the flag goes on",
    async (name, where) => {
      const server = membersApi();
      globalThis.fetch = server.fetch as typeof fetch;
      const error = vi.spyOn(console, 'error').mockImplementation(() => {});
      const outside = visitorApi(server.fetch, 'tok-ada');
      const service = visitorApi(server.fetch, 'tok-service', false);
      framework.scope = { kind: 'cache', name };
      try {
        expect(() => visitorApi(server.fetch, 'tok-ada')).toThrow(
          `tactiql: an api with clientComponentsAsVisitor: true was made inside ${where}`,
        );
        await expect(outside.fetch(viewer)).rejects.toThrow(
          `fetched Me_viewerQuery inside ${where}, whose result is kept for every visitor`,
        );
        expect(() => outside.preload(viewer)).toThrow("Mark it 'use cache: private'");
        expect(await service.fetch(viewer)).toMatchObject({ name: 'Service' });
        const element = await Hydrate({ api: outside, url: '/api/graphql', children: page });
        expect((element as { props: { visitor?: string } }).props.visitor).toBeUndefined();
      } finally {
        framework.scope = undefined;
      }
      expect(String(error.mock.calls[0]![0])).toContain(`(Next.js's ${name}:`);
      expect(server.requests.map((sent) => sent.authorization)).toEqual(['Bearer tok-service']);
    },
  );

  it('one api for every request: the first request files it, from the second on it is refused, and said once', async () => {
    const server = membersApi();
    globalThis.fetch = server.fetch as typeof fetch;
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const everyone = visitorApi(server.fetch, 'tok-ada');
    const first = await request(everyone);
    expect(first.html).toContain('Ada');
    first.end();
    const second = await request(everyone);
    expect(second.props.visitor).toBeUndefined();
    expect(second.html).not.toContain('Ada');
    second.end();
    await request(everyone).then((done) => done.end());
    expect(error).toHaveBeenCalledTimes(1);
    expect(String(error.mock.calls[0]![0])).toContain('in two requests');
  });

  it("a visitor's api made per request but kept in a module-level Map by member: the member's second request is refused, and the message names the fix", async () => {
    const server = membersApi();
    globalThis.fetch = server.fetch as typeof fetch;
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    // The mistake as an app writes it: getApi reads the session (no TACTIQL1270), but keeps each member's api.
    const kept = new Map<string, ReturnType<typeof visitorApi>>();
    const getApi = (token: string) => {
      let api = kept.get(token);
      if (!api) kept.set(token, (api = visitorApi(server.fetch, token)));
      return api;
    };
    const first = await request(getApi('tok-ada'));
    expect(first.html).toContain('<p id="me">Ada</p>');
    first.end();
    const grace = await request(getApi('tok-grace'));
    expect(grace.html).toContain('<p id="me">Grace</p>');
    grace.end();
    const again = await request(getApi('tok-ada'));
    expect(again.props.visitor).toBeUndefined();
    again.end();
    const said = error.mock.calls.map((call) => String(call[0]));
    expect(said).toHaveLength(1);
    expect(said[0]).toContain('in two requests');
    expect(said[0]).toContain('cache(async () => connect({ url, fetchOptions, clientComponentsAsVisitor: true }))');
  });

  it('connect() with clientComponentsAsVisitor and shared throws', () => {
    expect(() =>
      connect({ url: 'http://localhost/api/graphql', clientComponentsAsVisitor: true, shared: true }),
    ).toThrow(/no visitor's/);
  });
});

describe('a prerender (Next.js Cache Components)', () => {
  it('connect(), a fetch, <Hydrate> and the HTML pass read neither Date.now() nor Math.random() on a server: Next.js stops a prerender that does', async () => {
    const server = membersApi();
    globalThis.fetch = server.fetch as typeof fetch;
    const service = connect({
      url: 'http://localhost/api/graphql',
      fetch: server.fetch,
      preferGetMethod: false,
      fetchOptions: { headers: { authorization: 'Bearer tok-service' } },
    });
    // Calls from tactiql's code and urql's.
    const ours: string[] = [];
    const record = (what: string, real: () => number) => () => {
      const caller = new Error()
        .stack!.split('\n')
        .slice(2)
        .find((frame) => !/visitor\.test\.ts|vitest|tinyspy/.test(frame));
      if (caller && /\/runtime\/src\/|urql/.test(caller)) ours.push(`${what} at ${caller.trim()}`);
      return real();
    };
    const [realNow, realRandom] = [Date.now.bind(Date), Math.random.bind(Math)];
    const now = vi.spyOn(Date, 'now').mockImplementation(record('Date.now()', realNow));
    const random = vi.spyOn(Math, 'random').mockImplementation(record('Math.random()', realRandom));
    try {
      framework.scope = { kind: 'prerender' };
      expect(await service.fetch(viewer)).toEqual({ __typename: 'User', id: 'u-Service', name: 'Service' });
      const element = await Hydrate({ api: service, url: '/api/graphql', children: page });
      framework.scope = undefined;
      // The client component reads what the server component fetched: no request, no fallback.
      const { html, errors } = await htmlPass(element as ReactNode);
      expect(errors).toEqual([]);
      expect(html).toContain('<p id="me">Service</p>');
    } finally {
      now.mockRestore();
      random.mockRestore();
    }
    expect(ours).toEqual([]);
  });
});

describe('shared: true is the same for every visitor (development checks what it can see)', () => {
  it("fetchOptions as a function that differs from one request to the next (a visitor's header read per request): said once, as an error", async () => {
    const server = membersApi();
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    let token = 'tok-ada';
    const shared = connect({
      url: 'http://localhost/shared-fn',
      fetch: server.fetch,
      preferGetMethod: false,
      shared: true,
      fetchOptions: () => ({ headers: { authorization: `Bearer ${token}` } }),
    });
    await shared.fetch(viewer);
    expect(error).not.toHaveBeenCalled();
    token = 'tok-grace';
    await shared.client.query(viewer.artifact.document as never, {}, { requestPolicy: 'network-only' }).toPromise();
    token = 'tok-service';
    await shared.client.query(viewer.artifact.document as never, {}, { requestPolicy: 'network-only' }).toPromise();
    const said = error.mock.calls.map((call) => String(call[0]));
    expect(said).toHaveLength(1);
    expect(said[0]).toContain('shared: true');
    expect(said[0]).toContain('fetchOptions that differ from one request to the next');
    expect(said[0]).toContain('cache(async () => connect({ url, fetchOptions }))');
  });

  it("made per request with each visitor's options (they come back: Ada, Grace, Ada): said once; made again with the same options: nothing", () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const same = () =>
      connect({ url: 'http://localhost/shared-same', shared: true, fetchOptions: { headers: { 'x-app': 'notes' } } });
    same();
    same();
    expect(error).not.toHaveBeenCalled();
    const as = (token: string) =>
      connect({
        url: 'http://localhost/shared-other',
        shared: true,
        fetchOptions: { headers: { authorization: `Bearer ${token}` } },
      });
    as('tok-ada');
    as('tok-grace');
    expect(error).not.toHaveBeenCalled();
    as('tok-ada');
    as('tok-grace');
    const said = error.mock.calls.map((call) => String(call[0]));
    expect(said).toHaveLength(1);
    expect(said[0]).toContain('was made again with options it had before');
  });

  it('a hot reload in development makes the shared api again with new options, edit after edit: nothing said', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    // Each edit of the module that makes it evaluates it again with the options as they now are.
    for (const version of ['v1', 'v2', 'v3'])
      connect({ url: 'http://localhost/shared-reload', shared: true, fetchOptions: { headers: { 'x-app': version } } });
    // The same module evaluated again without an edit (a reload of something it imports).
    connect({ url: 'http://localhost/shared-reload', shared: true, fetchOptions: { headers: { 'x-app': 'v3' } } });
    expect(error).not.toHaveBeenCalled();
  });

  it("in production nothing is checked (the promise is the app's)", () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.stubEnv('NODE_ENV', 'production');
    try {
      connect({
        url: 'http://localhost/shared-prod',
        shared: true,
        fetchOptions: { headers: { authorization: 'Bearer tok-ada' } },
      });
      connect({
        url: 'http://localhost/shared-prod',
        shared: true,
        fetchOptions: { headers: { authorization: 'Bearer tok-grace' } },
      });
    } finally {
      vi.unstubAllEnvs();
    }
    expect(error).not.toHaveBeenCalled();
  });
});

describe('one api given to <Hydrate> in two requests', () => {
  it('development says so once, naming the fix; an api that says shared: true is left alone', async () => {
    const server = membersApi();
    globalThis.fetch = server.fetch as typeof fetch;
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const module = connect({ url: 'http://localhost/api/graphql', preferGetMethod: false });
    await request(module).then((done) => done.end());
    expect(warn.mock.calls.filter((call) => String(call[0]).includes('two requests'))).toHaveLength(0);
    await request(module).then((done) => done.end());
    await request(module).then((done) => done.end());
    const said = warn.mock.calls.map((call) => String(call[0])).filter((message) => message.includes('two requests'));
    expect(said).toHaveLength(1);
    expect(said[0]).toContain('cache(() => connect({ url }))');
    expect(said[0]).toContain('shared: true');
    const shared = connect({ url: 'http://localhost/api/graphql', preferGetMethod: false, shared: true });
    await request(shared).then((done) => done.end());
    await request(shared).then((done) => done.end());
    expect(warn.mock.calls.filter((call) => String(call[0]).includes('two requests'))).toHaveLength(1);
  });

  it("what it does today: the second request's <Hydrate> sends nothing it sent before, and a preload hands the second visitor the first one's data", async () => {
    const server = membersApi();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    let token = 'tok-ada';
    // One api for every request, whose options read "the current visitor" from somewhere global.
    const everyone = connect({
      url: 'http://localhost/api/graphql',
      fetch: (url, init) => server.fetch(url, { ...init, headers: { authorization: `Bearer ${token}` } }),
      preferGetMethod: false,
    });
    framework.scope = { kind: 'request' };
    await everyone.preload(viewer);
    const first = (await Hydrate({ api: everyone, children: null })) as {
      props: { results: Record<string, { data: string }> };
    };
    expect(
      Object.values(first.props.results)
        .map((result) => result.data)
        .join(),
    ).toContain('Ada');
    token = 'tok-grace';
    framework.scope = { kind: 'request' };
    await everyone.preload(viewer);
    const second = (await Hydrate({ api: everyone, children: null })) as {
      props: { results: Record<string, unknown> };
    };
    framework.scope = undefined;
    // Grace's preload was answered from the cache with Ada's data, and nothing is sent to Grace's page.
    expect(server.requests).toHaveLength(1);
    expect((await everyone.fetch(viewer).catch(() => undefined)) as { name: string } | undefined).toMatchObject({
      name: 'Grace',
    });
    expect(second.props.results).toEqual({});
  });
});
