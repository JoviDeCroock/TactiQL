/**
 * QA13: what a server that streams (`connect({ stream: true })`) sends for pages
 * `later-server.test.ts` does not render: two parts and a part inside a part, thirty rows with a
 * part each, the upstream formats, two `<Hydrate>` on one page, a page request that is aborted;
 * and that a browser which ran every script hydrates each without a request.
 */
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { cacheExchange, type Exchange, type OperationResult } from '@urql/core';
import { normalizedCache as graphcache } from '../../src/graphcache.ts';
import { createElement, Suspense, type ReactNode } from 'react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { filter, onEnd, pipe, subscribe, take, toPromise } from 'wonka';
import { HydrateClient } from '../../src/hydrate-client.ts';
import { Later, Provider, startQuery } from '../../src/react.ts';
import { afterCacheExchange } from '../../src/reasons.ts';
import { resetHydration } from '../../src/testing.ts';
import { createDeferServer, gate, type Format } from '../incremental.ts';
import { todoPage, todosPage, twoParts } from '../later.ts';
import { until } from '../scenarios.ts';

vi.mock('@tactiql/runtime/insert-html', async () => {
  const { createContext, useContext } = await import('react');
  const Inserting = createContext<((render: () => unknown) => void) | undefined>(undefined);
  return { Inserting, useInsertHTML: () => useContext(Inserting) };
});
/** The render the framework says this is (`@tactiql/next` reads Next.js's): a visitor's request unless a test says otherwise. */
const framework = vi.hoisted(() => ({
  scope: undefined as { kind: 'request' | 'private' | 'prerender' | 'cache'; name?: string } | undefined,
  /** The signal of the visitor's response, as `@tactiql/next` gives Next.js's. */
  signal: undefined as AbortSignal | undefined,
}));
vi.mock('@tactiql/runtime/request', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  currentRender: () => framework.scope,
  requestSignal: () => framework.signal,
}));
const {
  COMMENTS,
  TodoPage,
  apiOf,
  asServer,
  config,
  installDOM,
  newPage,
  tactiqlLines,
  pageState,
  reveal,
  runScripts,
  streamRequest,
  under,
} = await import('./harness.ts');
type Flush = import('./harness.ts').Flush;
type ConnectOptions = import('../../src/hydration.ts').ConnectOptions;
type Todo = { id: string; text: string; comments: { body: string }[]; note?: string | null };

afterEach(resetHydration);

const caches: [string, () => Exchange[]][] = [
  ['document cache', () => [cacheExchange]],
  ['Graphcache', () => [graphcache()]],
  ['Graphcache, afterCacheExchange()', () => [graphcache(), afterCacheExchange()]],
];

setFlagsFromString('--expose-gc');
const collectGarbage = runInNewContext('gc') as () => void;

const quiet = (ms = 50) => new Promise((resolve) => setTimeout(resolve, ms));

const Comments = ({ todo }: { todo: Todo }) =>
  createElement('i', null, todo.comments.map((comment) => comment.body).join(','), ';');
const Note = ({ todo }: { todo: Todo }) => createElement('b', null, `note ${todo.note};`);
const later = (label: string, todo: Todo, has: string[][], pending: string, children: ReactNode) =>
  createElement(Later, {
    pending,
    fallback: (error: Error) => `${label} failed: ${error.message};`,
    $parts: [{ label, of: todo, has }],
    children,
  } as never);

/** A todo with two parts: its comments and its note, side by side or the note inside the comments' `<Later>`. */
function Two({ id, nested }: { id: string; nested?: boolean }) {
  const { todo } = startQuery(twoParts, { id }) as { todo: Todo };
  const note = later('Two_Note', todo, [['note']], 'note…;', createElement(Note, { todo }));
  return createElement(
    'article',
    null,
    `${todo.text};`,
    later('Two_Comments', todo, COMMENTS, 'comments…;', [
      createElement(Comments, { key: 'comments', todo }),
      nested ? createElement('span', { key: 'note' }, note) : null,
    ]),
    nested ? null : note,
  );
}

/** Every todo, a part under each row. */
function Rows() {
  const { todos } = startQuery(todosPage, {}) as { todos: Todo[] };
  return createElement(
    'ul',
    null,
    todos.map((todo) =>
      createElement(
        'li',
        { key: todo.id },
        `${todo.text}:`,
        later('Todos_Row_Comments', todo, COMMENTS, '…;', createElement(Comments, { todo })),
      ),
    ),
  );
}

/** The bytes of the scripts of each flush, and whether each says more comes. */
const scriptsOf = (flushes: Flush[]) => flushes.map((flush) => flush.scripts.map((script) => script.length));
const text = (html: string) =>
  html
    .replace(/<script[\s\S]*?<\/script>/g, '')
    .replace(/<template[^>]*><\/template>/g, '')
    .replace(/<[^>]+>/g, '');

describe('a server that streams', () => {
  let React: typeof import('react');
  let ReactDOM: typeof import('react-dom/client');
  let leave: (() => Promise<void>) | undefined;

  beforeAll(async () => {
    await installDOM();
    React = await import('react');
    ReactDOM = await import('react-dom/client');
  });
  afterEach(async () => {
    const said = vi.spyOn(console, 'error').mockImplementation(() => {});
    pageState.ready = 'complete';
    await React.act(async () => void window.dispatchEvent(new Event('load')));
    await React.act(async () => void (await quiet(20)));
    said.mockRestore();
    await leave?.();
    leave = undefined;
  });

  /** A browser that ran every script and has all the HTML hydrates `tree`. */
  async function hydrateWhole(
    flushes: Flush[],
    tree: (client: import('@urql/core').Client) => ReactNode,
    exchanges: Exchange[] = [cacheExchange],
  ) {
    newPage();
    pageState.ready = 'loading';
    for (const flush of flushes) runScripts(flush);
    const server = createDeferServer();
    const api = apiOf((input, init) => server.fetch(input, init), { exchanges });
    const container = document.createElement('div');
    container.innerHTML = flushes.map((flush) => flush.html).join('');
    reveal(container);
    const errors: unknown[] = [];
    const said = vi.spyOn(console, 'error').mockImplementation(() => {});
    let root!: ReturnType<typeof ReactDOM.hydrateRoot>;
    await React.act(async () => {
      root = ReactDOM.hydrateRoot(container as unknown as Element, tree(api.client), {
        onRecoverableError: (error) => errors.push(error),
      });
    });
    pageState.ready = 'complete';
    await React.act(async () => void window.dispatchEvent(new Event('load')));
    await quiet();
    const lines = tactiqlLines(said);
    said.mockRestore();
    leave = async () => void (await React.act(async () => root.unmount()));
    return {
      text: container.textContent,
      requests: server.requests.map((request) => request.operation),
      errors: errors.map(String),
      said: lines,
    };
  }

  it.each([[false], [true]])(
    'two parts (the second inside the first: %s): one request, each part in a script ahead of its HTML, and the browser hydrates without one',
    async (nested) => {
      const upstream = createDeferServer();
      const comments = gate();
      upstream.hold = () => comments.promise;
      const tree = (client: import('@urql/core').Client) =>
        under(client, createElement(Suspense, { fallback: 'loading page;' }, createElement(Two, { id: 't1', nested })));
      const flushes = await asServer(async () => {
        const { flushes, flushed, done } = streamRequest(tree(apiOf(upstream.fetch, { stream: true }).client));
        await flushed(1);
        comments.release();
        await done;
        return flushes;
      });
      if (process.env.QA13_TRACE)
        console.log(
          'TWO',
          nested,
          JSON.stringify({
            scripts: scriptsOf(flushes),
            html: flushes.map((flush) => text(flush.html)),
            payloads: upstream.payloads[0]?.length,
            requests: upstream.requests.length,
          }),
        );
      expect(upstream.requests).toHaveLength(1);
      for (const [name, exchanges] of caches) {
        const browser = await hydrateWhole(flushes, tree, exchanges());
        expect({ name, ...browser }).toEqual({
          name,
          text: 'first;hello;note n1;',
          requests: [],
          errors: [],
          said: [],
        });
        await leave?.();
        leave = undefined;
        resetHydration();
        // The next page runs the same scripts: that the last page's client is gone does not refuse them.
        await quiet(0);
        collectGarbage();
      }
    },
  );

  for (const how of ['at once', 'one by one'])
    it(`thirty rows with a part each, the parts ${how}: one request, the browser hydrates without one, and the scripts weigh no more than twice the response`, async () => {
      const upstream = createDeferServer();
      upstream.todos = Array.from({ length: 30 }, (_, index) => ({
        id: `t${index}`,
        text: `todo ${index}`,
        comments: [{ id: `c${index}`, body: `comment ${index}` }],
        note: null,
      }));
      const gates = new Map(upstream.todos.map((todo) => [todo.id, gate()]));
      upstream.hold = (_request, todo) => gates.get(todo)!.promise;
      const tree = (client: import('@urql/core').Client) =>
        under(client, createElement(Suspense, { fallback: 'loading page;' }, createElement(Rows)));
      const flushes = await asServer(async () => {
        const { flushes, flushed, done } = streamRequest(tree(apiOf(upstream.fetch, { stream: true }).client));
        await flushed(1);
        if (how === 'at once') for (const each of gates.values()) each.release();
        else {
          let count = 1;
          for (const each of gates.values()) {
            each.release();
            // Each part's flush, before the next part is let go.
            await flushed(++count).catch(() => {});
          }
        }
        await done;
        return flushes;
      });
      const sizes = scriptsOf(flushes).flat();
      const data = JSON.stringify(upstream.payloads[0]).length;
      if (process.env.QA13_TRACE)
        console.log(
          'ROWS',
          how,
          JSON.stringify({
            flushes: flushes.length,
            scripts: sizes.length,
            scriptBytes: sizes.reduce((sum, size) => sum + size, 0),
            largest: Math.max(...sizes),
            payloads: upstream.payloads[0]?.length,
            payloadBytes: data,
            htmlBytes: flushes.reduce((sum, flush) => sum + flush.html.length, 0),
            requests: upstream.requests.length,
          }),
        );
      expect(upstream.requests).toHaveLength(1);
      const browser = await hydrateWhole(flushes, tree);
      expect({ ...browser, text: browser.text?.slice(0, 34) }).toEqual({
        text: 'todo 0:comment 0;todo 1:comment 1;',
        requests: [],
        errors: [],
        said: [],
      });
      // Each part is sent once: the scripts weigh about what the response did (twice, to be generous), however many flushes brought them.
      const scriptBytes = sizes.reduce((sum, size) => sum + size, 0);
      expect({
        scripts: sizes.length,
        scriptBytes,
        twiceTheResponse: 2 * data,
        within: scriptBytes <= 2 * data,
      }).toEqual({ scripts: sizes.length, scriptBytes, twiceTheResponse: 2 * data, within: true });
    });

  it.each([['incremental'], ['legacy'], ['event-stream'], ['single']] as [Format][])(
    'an upstream that answers as %s: one request, and the browser hydrates without one',
    async (format) => {
      const upstream = createDeferServer({ format });
      const comments = gate();
      upstream.hold = () => comments.promise;
      const tree = (client: import('@urql/core').Client) =>
        under(client, createElement(Suspense, { fallback: 'loading page;' }, createElement(TodoPage, { id: 't1' })));
      const flushes = await asServer(async () => {
        const { flushes, flushed, done } = streamRequest(tree(apiOf(upstream.fetch, { stream: true }).client));
        // A server that never splits answers once its comments resolved: nothing is flushed before.
        if (format === 'single') comments.release();
        await flushed(1);
        comments.release();
        await done;
        return flushes;
      });
      if (process.env.QA13_TRACE)
        console.log(
          'FORMAT',
          format,
          JSON.stringify({
            scripts: scriptsOf(flushes),
            html: flushes.map((flush) => text(flush.html)),
            requests: upstream.requests.length,
          }),
        );
      expect(upstream.requests).toHaveLength(1);
      for (const [name, exchanges] of caches) {
        const browser = await hydrateWhole(flushes, tree, exchanges());
        expect({ name, ...browser }).toEqual({
          name,
          text: 'first;viewer me;hello',
          requests: [],
          errors: [],
          said: [],
        });
        await leave?.();
        leave = undefined;
        resetHydration();
      }
    },
  );

  it.each([
    ['the same todo', 't1', 1],
    ['another todo', 't2', 2],
  ] as const)(
    'two <Hydrate> on one page that read the query for %s: %i request(s) in all, and the browser hydrates without one',
    async (_what, second, requests) => {
      const upstream = createDeferServer();
      const comments = gate();
      upstream.hold = () => comments.promise;
      const boundary = (key: string, id: string) =>
        createElement(
          HydrateClient,
          { key, config, results: {}, sentAt: Date.now() } as never,
          createElement(Suspense, { fallback: 'loading page;' }, createElement(TodoPage, { id })),
        );
      const tree = (client: import('@urql/core').Client) =>
        createElement(Provider, { value: client }, boundary('a', 't1'), '|', boundary('b', second));
      const flushes = await asServer(async () => {
        const { flushes, flushed, done } = streamRequest(tree(apiOf(upstream.fetch, { stream: true }).client));
        await flushed(1);
        comments.release();
        await done;
        return flushes;
      });
      if (process.env.QA13_TRACE)
        console.log(
          'TWO-HYDRATE',
          second,
          JSON.stringify({
            scripts: scriptsOf(flushes),
            html: flushes.map((flush) => text(flush.html)),
            requests: upstream.requests.length,
          }),
        );
      expect(upstream.requests).toHaveLength(requests);
      const browser = await hydrateWhole(flushes, tree);
      expect(browser).toEqual({
        text:
          second === 't1'
            ? 'first;viewer me;hello|first;viewer me;hello'
            : 'first;viewer me;hello|second;viewer me;hiyo',
        requests: [],
        errors: [],
        said: [],
      });
    },
  );

  for (const [what, stream] of [
    ['streams', true],
    ['does not stream', false],
  ] as const)
    it(`a part that fails on a server that ${what}: the HTML holds the <Later> fallback beside the rest of the page, one request, and the browser hydrates it without one`, async () => {
      const upstream = createDeferServer();
      upstream.failComments = () => true;
      const tree = (client: import('@urql/core').Client) =>
        under(client, createElement(Suspense, { fallback: 'loading page;' }, createElement(TodoPage, { id: 't1' })));
      const server = await asServer(async () => {
        const { flushes, done, errors } = streamRequest(tree(apiOf(upstream.fetch, { stream }).client));
        await done;
        return { flushes, errors: errors.map((error) => String((error as Error).message ?? error)) };
      });
      const html = text(server.flushes.map((flush) => flush.html).join(''));
      expect
        .soft({
          html: html.replace('Loading comments…', ''),
          errors: server.errors,
          requests: upstream.requests.length,
        })
        .toEqual({
          html: expect.stringMatching(/^first;viewer me;failed: TodoPageQuery failed at todo\.comments/),
          errors: [],
          requests: 1,
        });
      const browser = await hydrateWhole(server.flushes, tree);
      expect(browser).toEqual({
        text: expect.stringMatching(/^first;viewer me;failed: TodoPageQuery failed at todo\.comments/),
        requests: [],
        errors: [],
        said: [],
      });
    });

  it("a part that fails in a render whose output serves other visitors (a prerender, a 'use cache' scope): the query fails, so no cache keeps the failure", async () => {
    const upstream = createDeferServer();
    upstream.failComments = () => true;
    const tree = (client: import('@urql/core').Client) =>
      under(client, createElement(Suspense, { fallback: 'loading page;' }, createElement(TodoPage, { id: 't1' })));
    for (const kind of ['prerender', 'cache'] as const) {
      framework.scope = { kind };
      try {
        const server = await asServer(async () => {
          const { flushes, done, errors } = streamRequest(tree(apiOf(upstream.fetch, { stream: false }).client));
          await done;
          return { flushes, errors: errors.map((error) => String((error as Error).message ?? error)) };
        });
        expect({ kind, html: text(server.flushes.map((flush) => flush.html).join('')), errors: server.errors }).toEqual(
          { kind, html: 'loading page;', errors: [expect.stringMatching(/^TodoPageQuery failed at todo\.comments/)] },
        );
      } finally {
        framework.scope = undefined;
      }
    }
  });

  describe('the page request is aborted while a part is awaited (the visitor left, a redirect or a not-found page answered early): the request to the GraphQL server is aborted too', () => {
    const tree = (client: import('@urql/core').Client) =>
      under(client, createElement(Suspense, { fallback: 'loading page;' }, createElement(TodoPage, { id: 't1' })));
    const leave = async (signal: ConnectOptions['signal'], controller: AbortController) => {
      const upstream = createDeferServer();
      upstream.hold = () => new Promise(() => {});
      await asServer(async () => {
        const { flushed, done, abort } = streamRequest(tree(apiOf(upstream.fetch, { stream: true, signal }).client));
        await flushed(1);
        abort(new Error('the visitor left'));
        controller.abort();
        await done;
        await until(() =>
          expect({ requests: upstream.requests.length, aborted: upstream.aborted }).toEqual({
            requests: 1,
            aborted: [0],
          }),
        );
      });
    };

    it('connect({ signal }), the signal of the response', async () => {
      const controller = new AbortController();
      await leave(controller.signal, controller);
    });

    it("the framework's signal, without the option", async () => {
      const controller = new AbortController();
      framework.signal = controller.signal;
      try {
        await leave(undefined, controller);
      } finally {
        framework.signal = undefined;
      }
    });

    it('without a signal, the request runs on (no framework gives one)', async () => {
      const upstream = createDeferServer();
      let release = () => {};
      upstream.hold = () => new Promise<void>((resolve) => (release = resolve));
      await asServer(async () => {
        const { flushed, done, abort } = streamRequest(tree(apiOf(upstream.fetch, { stream: true }).client));
        await flushed(1);
        abort(new Error('the visitor left'));
        await done;
        await quiet();
        expect({ requests: upstream.requests.length, aborted: upstream.aborted }).toEqual({ requests: 1, aborted: [] });
        release();
      });
    });

    // urql gives a reader the request already on its way for the same query and variables: a
    // request of another response may read the one this response's render sent.
    it('an api made once, two responses reading the same query: the first ends while the second still waits, and the second gets its data from the one request', async () => {
      const upstream = createDeferServer();
      const part = gate();
      upstream.hold = () => part.promise;
      const a = new AbortController();
      const b = new AbortController();
      let current = a;
      const { client } = apiOf(upstream.fetch, { stream: true, signal: () => current.signal });
      const document = todoPage.document!;
      await asServer(async () => {
        const first: OperationResult[] = [];
        pipe(
          client.query(document, { id: 't1' }),
          subscribe((result) => void first.push(result)),
        );
        await until(() => expect(first.map((result) => result.hasNext)).toEqual([true]));
        current = b;
        const second = pipe(
          client.query(document, { id: 't1' }),
          filter((result) => !result.hasNext),
          take(1),
          toPromise,
        );
        a.abort();
        part.release();
        const answer = await second;
        expect({
          requests: upstream.requests.length,
          aborted: upstream.aborted,
          comments: (answer.data as { todo: Todo }).todo.comments.length > 0,
        }).toEqual({ requests: 1, aborted: [], comments: true });
        b.abort();
      });
    });

    it('an api made once, two responses reading the same query: both end before the part, and the one request is aborted', async () => {
      const upstream = createDeferServer();
      upstream.hold = () => new Promise(() => {});
      const a = new AbortController();
      const b = new AbortController();
      let current = a;
      const { client } = apiOf(upstream.fetch, { stream: true, signal: () => current.signal });
      const document = todoPage.document!;
      await asServer(async () => {
        const results: OperationResult[] = [];
        pipe(
          client.query(document, { id: 't1' }),
          subscribe((result) => void results.push(result)),
        );
        await until(() => expect(results.map((result) => result.hasNext)).toEqual([true]));
        current = b;
        let ended = false;
        pipe(
          client.query(document, { id: 't1' }),
          onEnd(() => (ended = true)),
          subscribe(() => {}),
        );
        a.abort();
        // The second still reads it: nothing is aborted until its response ends too.
        expect(upstream.aborted).toEqual([]);
        b.abort();
        await until(() =>
          expect({ ended, requests: upstream.requests.length, aborted: upstream.aborted }).toEqual({
            ended: true,
            requests: 1,
            aborted: [0],
          }),
        );
      });
    });

    it('an api made once at module level, its signal a function of the request: after one request is aborted, the client holds nothing of it, and the next request asks again', async () => {
      const upstream = createDeferServer();
      upstream.hold = (request) => (request === 0 ? new Promise(() => {}) : undefined);
      let current = new AbortController();
      const { client } = apiOf(upstream.fetch, { stream: true, signal: () => current.signal });
      const document = todoPage.document!;
      await asServer(async () => {
        const first: { hasNext?: boolean }[] = [];
        let ended = false;
        pipe(
          client.query(document, { id: 't1' }),
          onEnd(() => (ended = true)),
          subscribe((result) => void first.push(result)),
        );
        await until(() => expect(first.map((result) => result.hasNext)).toEqual([true]));
        current.abort();
        await until(() => expect({ ended, aborted: upstream.aborted }).toEqual({ ended: true, aborted: [0] }));
        current = new AbortController();
        // The aborted list as the last part arrives: the reader's own leave aborts request 1 after it.
        let aborted: number[] = [];
        const last = (result: OperationResult) => !result.hasNext && !!(aborted = [...upstream.aborted]);
        const second = await pipe(
          client.query(document, { id: 't1' }, { requestPolicy: 'network-only' }),
          filter(last),
          take(1),
          toPromise,
        );
        expect({
          requests: upstream.requests.length,
          aborted,
          comments: (second.data as { todo: Todo }).todo.comments.length > 0,
        }).toEqual({ requests: 2, aborted: [0], comments: true });
      });
    });
  });
});
