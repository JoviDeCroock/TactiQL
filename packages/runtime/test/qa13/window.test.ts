/**
 * QA13: the browser between the first part's script and the rest's (a server that streams), for
 * what `later-server.test.ts` does not cover: the reader gone and back before the rest, StrictMode,
 * variables changed and changed back, a failed optimistic mutation, a rest that fails after a
 * refetch, and what the request log says of it all.
 */
import { cacheExchange, type Exchange } from '@urql/core';
import { normalizedCache as graphcache } from '../../src/graphcache.ts';
import { createElement, StrictMode, Suspense, type ReactNode } from 'react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { afterCacheExchange } from '../../src/reasons.ts';
import { refetch } from '../../src/react.ts';
import { lineOf, requestLog, resetHydration } from '../../src/testing.ts';
import { createDeferServer, gate } from '../incremental.ts';
import { until } from '../scenarios.ts';
import { untilSteady } from '../../../../vitest.shared.ts';

vi.mock('@tactiql/runtime/insert-html', async () => {
  const { createContext, useContext } = await import('react');
  const Inserting = createContext<((render: () => unknown) => void) | undefined>(undefined);
  return { Inserting, useInsertHTML: () => useContext(Inserting) };
});
const {
  Mutator,
  TodoPage,
  apiOf,
  asServer,
  installDOM,
  newPage,
  tactiqlLines,
  pageState,
  reveal,
  runScripts,
  seen,
  streamRequest,
  under,
} = await import('./harness.ts');
type Flush = import('./harness.ts').Flush;

afterEach(resetHydration);

const caches: [string, () => Exchange[]][] = [
  ['document cache', () => [cacheExchange]],
  ['Graphcache', () => [graphcache()]],
  ['Graphcache, afterCacheExchange()', () => [graphcache(), afterCacheExchange()]],
];

/** `mutation.renameTodo({ id, text })`, as later/after-first-load.ts's: with what an optimistic value needs. */
const renameTodo = {
  kind: 'mutation',
  name: 'RenameTodoMutation',
  id: 'RenameTodoMutation',
  document:
    'mutation RenameTodoMutation($id: ID!, $text: String!) { renameTodo(id: $id, text: $text) { __typename id text } }',
  typenames: ['Todo'],
  optimistic: { keys: { Todo: ['id'] } },
} as const;

const quiet = (ms = 50) => new Promise((resolve) => setTimeout(resolve, ms));

/** `mutation.renameTodo({ id, text })` selecting the part's field too (as later-server.test.ts's): in the window, every cache asks the page's query again for it. */
const renameWithComments = {
  ...renameTodo,
  document:
    'mutation RenameTodoMutation($id: ID!, $text: String!) { renameTodo(id: $id, text: $text) { __typename id text comments(first: 20) { __typename body id } } }',
} as const;

/**
 * What the page shows, on the server and in the browser: the todo `id` (none: the reader is gone),
 * under the page's own Suspense; in the browser, a second reader of a todo after it (`reading.second`).
 */
const pageTree = (client: import('@urql/core').Client, id: string | undefined) =>
  under(client, [
    id
      ? createElement(
          Suspense,
          { key: 'page', fallback: 'loading page;' },
          createElement(TodoPage, { id, options: reading.options }),
        )
      : null,
    createElement(Mutator, { key: 'mutator' }),
    ...(reading.second
      ? [
          createElement(
            'section',
            { key: 'second' },
            createElement(Suspense, { fallback: 'loading second;' }, createElement(TodoPage, { id: reading.second })),
          ),
        ]
      : []),
  ]);
/** The options of the page's `startQuery` in the browser (a server renders without: a poll is the browser's), and a second reader's todo. */
const reading: { options?: object; second?: string } = {};

describe.each(caches)('between the first part and the rest, on %s', (cache, exchanges) => {
  let React: typeof import('react');
  let ReactDOM: typeof import('react-dom/client');
  let leave: (() => Promise<void>) | undefined;

  beforeAll(async () => {
    await installDOM();
    React = await import('react');
    ReactDOM = await import('react-dom/client');
  });
  /** Looks until `check` passes, letting React work between looks, then checks again after a quiet `ms` (untilSteady). */
  const steady = (check: () => void, ms = 50) =>
    untilSteady(check, {
      timeout: 5_000,
      turn: () => React.act(async () => void (await quiet(2))),
      quiet: () => React.act(async () => void (await quiet(ms))),
    });
  afterEach(async () => {
    // A client a test left between its first part and the rest would take the next test's rest
    // (the tab's clients share what the page streams): the page loads, which ends its wait.
    const said = vi.spyOn(console, 'error').mockImplementation(() => {});
    pageState.ready = 'complete';
    await React.act(async () => void window.dispatchEvent(new Event('load')));
    await React.act(async () => void (await quiet(20)));
    said.mockRestore();
    await leave?.();
    leave = undefined;
  });

  /** The page as a server that streams sends it, a request of its own per test: the shell with the first part, then the part (`failed`: it failed). */
  async function served(kind: 'ok' | 'failed'): Promise<Flush[]> {
    const upstream = createDeferServer();
    const comments = gate();
    upstream.hold = () => comments.promise;
    if (kind === 'failed') upstream.failComments = () => true;
    const flushes = await asServer(async () => {
      const { flushes, flushed, done } = streamRequest(pageTree(apiOf(upstream.fetch, { stream: true }).client, 't1'));
      await flushed(1);
      comments.release();
      await done;
      return flushes;
    });
    expect(flushes.map((flush) => flush.scripts.length)).toEqual([1, 1]);
    return flushes;
  }

  /** The shell hydrated with an api of its own, the rest's flush left to the test. `wrap`: around the page (StrictMode). */
  async function hydrateShell(kind: 'ok' | 'failed' = 'ok', wrap: (page: ReactNode) => ReactNode = (page) => page) {
    const [shell, ...rest] = await served(kind);
    newPage();
    pageState.ready = 'loading';
    runScripts(shell!);
    const server = createDeferServer();
    // Through the server's `fetch` as it is at the time of a request: a test may replace it.
    const api = apiOf((input, init) => server.fetch(input, init), { exchanges: exchanges() });
    // From before the page's first render: every request of the page is in it.
    const log = requestLog(api.client);
    const container = document.createElement('div');
    container.innerHTML = shell!.html;
    reveal(container);
    const errors: unknown[] = [];
    const tree = (id: string | undefined) => wrap(pageTree(api.client, id));
    let root!: ReturnType<typeof ReactDOM.hydrateRoot>;
    await React.act(async () => {
      root = ReactDOM.hydrateRoot(container as unknown as Element, tree('t1'), {
        onRecoverableError: (error) => errors.push(error),
      });
    });
    const show = (id: string | undefined) => React.act(async () => root.render(tree(id)));
    const restCame = (html = true) =>
      React.act(async () => {
        for (const flush of rest) {
          runScripts(flush);
          if (html) container.insertAdjacentHTML('beforeend', flush.html);
        }
        if (html) reveal(container);
      });
    const loaded = async () => {
      pageState.ready = 'complete';
      await React.act(async () => void window.dispatchEvent(new Event('load')));
    };
    leave = async () => {
      log.stop();
      await React.act(async () => root.unmount());
    };
    return { server, api, log, container, errors, show, restCame, loaded };
  }
  const sentTo = (server: ReturnType<typeof createDeferServer>) =>
    server.requests.map((request) => `${request.operation} ${JSON.stringify(request.variables)}`);
  const trace = (
    step: string,
    server: ReturnType<typeof createDeferServer>,
    container: { textContent: string | null },
    log?: { sent: string[] },
  ) =>
    process.env.QA13_TRACE &&
    console.log(
      `TRACE ${step}: ${container.textContent} | ${sentTo(server).join(', ')} | ${JSON.stringify(log?.sent)}`,
    );

  // QA13 finding 4.
  it('the request log, kept from before the first render: nothing was sent for the hydrated query, before the rest and after it', async () => {
    const { server, log, container, restCame, loaded } = await hydrateShell();
    expect(container.textContent).toBe('first;viewer me;Loading comments…');
    const dump = (step: string) =>
      process.env.QA13_TRACE &&
      console.log(
        `LOG ${step}`,
        JSON.stringify(log.map((entry) => [entry.id, lineOf(entry), entry.outcome, entry.detail])),
        JSON.stringify(log.parts),
      );
    dump('shell');
    expect({ sent: log.sent, network: log.filter((entry) => entry.outcome === 'network').map(lineOf) }).toEqual({
      sent: [],
      network: [],
    });
    await restCame();
    await loaded();
    expect(container.textContent).toBe('first;viewer me;hello');
    dump('rest');
    expect({
      sent: log.sent,
      network: log.filter((entry) => entry.outcome === 'network').map(lineOf),
      requests: sentTo(server),
    }).toEqual({ sent: [], network: [], requests: [] });
    // Every entry has an outcome.
    expect(log.filter((entry) => entry.outcome === undefined).map(lineOf)).toEqual([]);
  });

  it('StrictMode: the shell hydrates without a request, then the part, without one', async () => {
    const { server, container, errors, restCame, loaded } = await hydrateShell('ok', (page) =>
      createElement(StrictMode, null, page),
    );
    expect({ text: container.textContent, requests: sentTo(server) }).toEqual({
      text: 'first;viewer me;Loading comments…',
      requests: [],
    });
    await restCame();
    await loaded();
    await steady(() =>
      expect({ text: container.textContent, requests: sentTo(server), errors }).toEqual({
        text: 'first;viewer me;hello',
        requests: [],
        errors: [],
      }),
    );
  });

  it('the reader gone and back before the rest: the first part shows again (it is in the tab), nothing is asked, and the rest brings the part', async () => {
    const { server, log, container, show, restCame, loaded } = await hydrateShell();
    await show(undefined);
    expect(container.textContent).toBe('');
    await show('t1');
    await quiet();
    trace('back', server, container, log);
    // The tab holds the first part: the page shows it, its <Later> pending, as before the reader left.
    expect({ text: container.textContent, requests: sentTo(server) }).toEqual({
      text: 'first;viewer me;Loading comments…',
      requests: [],
    });
    await restCame(false);
    await loaded();
    await until(() => expect(container.textContent).toBe('first;viewer me;hello'));
    expect(sentTo(server)).toEqual([]);
  });

  it('the reader gone and back before the rest, then the rest: the part, and nothing asked', async () => {
    const { server, container, show, restCame, loaded } = await hydrateShell();
    await show(undefined);
    await show('t1');
    await restCame(false);
    await loaded();
    await until(() => expect(container.textContent).toBe('first;viewer me;hello'));
    await quiet();
    expect(sentTo(server)).toEqual([]);
  });

  it('the reader gone and back before the rest, and the rest never comes: once the page loaded the query is asked once and the part shows', async () => {
    const { server, container, show, loaded } = await hydrateShell();
    await show(undefined);
    await show('t1');
    await quiet();
    const before = sentTo(server).length;
    const said = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      await loaded();
      await until(() => expect(container.textContent).toBe('first;viewer me;hello'));
      await quiet(300);
      // One request in all: on the way back (Graphcache asks then) or once the page loaded, not both.
      expect({ beforeLoad: before, inAll: sentTo(server).length, said: tactiqlLines(said).length }).toEqual({
        beforeLoad: expect.any(Number),
        inAll: 1,
        said: expect.any(Number),
      });
    } finally {
      said.mockRestore();
    }
  });

  // The page's reader left (a navigation) before the page loaded without the rest: nothing
  // shows the first part, so nothing is asked for it; a reader that shows it again asks.
  it('the reader gone, and the page loads without the rest: nothing is asked while nothing reads the query; a reader back asks once and the part shows', async () => {
    const { server, container, show, loaded } = await hydrateShell();
    await show(undefined);
    const said = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      await loaded();
      await quiet();
      expect(sentTo(server)).toEqual([]);
      await show('t1');
      await until(() => expect(container.textContent).toBe('first;viewer me;hello'));
      expect(sentTo(server).map((request) => request.split(' ')[0])).toEqual(['TodoPageQuery']);
    } finally {
      said.mockRestore();
    }
  });

  it("the browser's own response, its reader gone before the part and back: the first part the cache kept shows with its <Later> pending, never the Suspense fallback, also when the new first part replaces it; the query is asked once more, and its part shows", async () => {
    newPage();
    pageState.ready = 'complete';
    const server = createDeferServer();
    const held = [gate(), gate()];
    server.hold = (request) => held[request]?.promise;
    const api = apiOf((input, init) => server.fetch(input, init), { exchanges: exchanges() });
    let fallbacks = 0;
    const Fallback = () => {
      fallbacks++;
      return 'loading page;';
    };
    const tree = (id: string | undefined) =>
      under(
        api.client,
        id ? createElement(Suspense, { fallback: createElement(Fallback) }, createElement(TodoPage, { id })) : null,
      );
    const container = document.createElement('div');
    const root = ReactDOM.createRoot(container as unknown as Element);
    leave = async () => {
      held.forEach((each) => each.release());
      await React.act(async () => root.unmount());
    };
    const show = (id: string | undefined) => React.act(async () => root.render(tree(id)));
    await show('t1');
    await until(() => expect(container.textContent).toBe('first;viewer me;Loading comments…'));
    await show(undefined);
    await until(() => expect(server.aborted).toEqual([0]));
    const before = fallbacks;
    await show('t1');
    // What the cache kept of the response that ended with its reader: the first part, pending.
    expect({ text: container.textContent, requests: sentTo(server).length }).toEqual({
      text: 'first;viewer me;Loading comments…',
      requests: 2,
    });
    await until(() => expect(server.payloads[1]).toHaveLength(1));
    await React.act(async () => void (await quiet()));
    expect(container.textContent).toBe('first;viewer me;Loading comments…');
    held[1]!.release();
    await until(() => expect(container.textContent).toBe('first;viewer me;hello'));
    await quiet();
    expect({ fallbacks: fallbacks - before, requests: sentTo(server) }).toEqual({
      fallbacks: 0,
      requests: ['TodoPageQuery {"id":"t1"}', 'TodoPageQuery {"id":"t1"}'],
    });
  });

  // A second reader that mounts while the query's ask for a mutation is on its way waits on that
  // ask (`waits` in reasons.ts) before `stillComing` in hydration.ts could hand it the server's
  // first part: that answer is newer than the rest, which then takes nothing back and asks nothing.
  it("a mutation's ask on its way in the window, the rest still coming, a second reader mounts: it waits on that ask (one request in all), both show its answer, and the rest takes nothing back, asks nothing, says nothing", async () => {
    const { server, container, show, restCame, loaded } = await hydrateShell();
    const held = gate();
    // The query's requests, as the client sends them: the server counts one only once it is let through.
    const asked: string[] = [];
    const original = server.fetch;
    server.fetch = async (input, init) => {
      const body = JSON.parse(String(init?.body)) as { operationName?: string; variables?: object };
      if (body.operationName === 'TodoPageQuery') {
        asked.push(`${body.operationName} ${JSON.stringify(body.variables)}`);
        await held.promise;
      }
      return original(input, init);
    };
    server.todos[0]!.comments = [{ id: 'c9', body: 'fresh' }];
    const said = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      await React.act(
        async () => void (await seen.mutate!(renameWithComments, 'renameTodo', { id: 't1', text: 'renamed' })),
      );
      await until(() => expect(asked).toEqual(['TodoPageQuery {"id":"t1"}']));
      reading.second = 't1';
      await show('t1');
      await React.act(async () => void (await quiet()));
      const page = () => container.querySelector('article')?.textContent;
      const second = () => container.querySelector('section')?.textContent;
      // Waiting on the mutation's ask: its own fallback, or what the first reader shows (urql hands
      // a query's results out by key), and no request of its own.
      expect({ second: [page(), 'loading second;'].includes(second()), asked }).toEqual({
        second: true,
        asked: ['TodoPageQuery {"id":"t1"}'],
      });
      await React.act(async () => held.release());
      await until(() =>
        expect({ page: page(), second: second() }).toEqual({
          page: 'renamed;viewer me;fresh',
          second: 'renamed;viewer me;fresh',
        }),
      );
      const from = seen.texts.length;
      await restCame();
      await loaded();
      await React.act(async () => void (await quiet(300)));
      expect({
        page: page(),
        second: second(),
        shownSince: seen.texts.slice(from).filter((text) => text !== 'renamed'),
        asked,
        requests: sentTo(server),
        said: tactiqlLines(said),
      }).toEqual({
        page: 'renamed;viewer me;fresh',
        second: 'renamed;viewer me;fresh',
        shownSince: [],
        asked: ['TodoPageQuery {"id":"t1"}'],
        requests: ['RenameTodoMutation {"id":"t1","text":"renamed"}', 'TodoPageQuery {"id":"t1"}'],
        said: [],
      });
    } finally {
      held.release();
      said.mockRestore();
      reading.second = undefined;
    }
  });

  it('the reader gone before the rest, back after it: the part at once, nothing asked', async () => {
    const { server, container, show, restCame, loaded } = await hydrateShell();
    await show(undefined);
    await restCame(false);
    await loaded();
    await quiet();
    await show('t1');
    await until(() => expect(container.textContent).toBe('first;viewer me;hello'));
    await quiet();
    expect(sentTo(server)).toEqual([]);
  });

  it('variables changed and changed back before the rest: one request, for the other todo; back on the first, its first part, then the part from the rest', async () => {
    const { server, container, show, restCame, loaded } = await hydrateShell();
    await show('t2');
    await until(() => expect(container.textContent).toBe('second;viewer me;hiyo'));
    expect(sentTo(server)).toEqual(['TodoPageQuery {"id":"t2"}']);
    await show('t1');
    await steady(() =>
      expect({ text: container.textContent, requests: sentTo(server) }).toEqual({
        text: 'first;viewer me;Loading comments…',
        requests: ['TodoPageQuery {"id":"t2"}'],
      }),
    );
    await restCame(false);
    await loaded();
    await until(() => expect(container.textContent).toBe('first;viewer me;hello'));
    await quiet();
    expect(sentTo(server)).toEqual(['TodoPageQuery {"id":"t2"}']);
  });

  it('variables changed before the rest, the rest comes, then changed back: the part at once, one request in all (the other todo)', async () => {
    const { server, container, show, restCame, loaded } = await hydrateShell();
    await show('t2');
    await until(() => expect(container.textContent).toBe('second;viewer me;hiyo'));
    await restCame(false);
    await loaded();
    await quiet();
    await show('t1');
    await until(() => expect(container.textContent).toBe('first;viewer me;hello'));
    await quiet();
    expect(sentTo(server)).toEqual(['TodoPageQuery {"id":"t2"}']);
  });

  it('an optimistic mutation that fails in the window: its value shows, is taken back, the rest takes nothing back, and the query was asked at most once', async () => {
    const { server, log, container, restCame, loaded } = await hydrateShell();
    const refuse = gate();
    const original = server.fetch;
    // The mutation's request fails once the test has seen its optimistic value.
    const failing: typeof fetch = async (input, init) => {
      if (String(init?.body).includes('RenameTodoMutation')) {
        server.requests.push({ operation: 'RenameTodoMutation', variables: {} });
        await refuse.promise;
        return Response.json({ errors: [{ message: 'not allowed' }] });
      }
      return original(input, init);
    };
    server.fetch = failing;
    let outcome = 'waiting';
    await React.act(async () => {
      void seen.mutate!(
        renameTodo,
        'renameTodo',
        { id: 't1', text: 'renamed' },
        { optimistic: { __typename: 'Todo', id: 't1', text: 'renamed' } },
      ).then(
        () => (outcome = 'resolved'),
        () => (outcome = 'rejected'),
      );
    });
    await until(() => expect(container.textContent).toMatch(/^renamed;viewer me;/));
    trace('optimistic', server, container, log);
    await React.act(async () => refuse.release());
    await until(() => expect(outcome).not.toBe('waiting'));
    await until(() => expect(container.textContent).toMatch(/^first;viewer me;/));
    trace('taken back', server, container, log);
    const from = seen.texts.length;
    await restCame();
    await loaded();
    await until(() => expect(container.textContent).toBe('first;viewer me;hello'));
    await quiet();
    expect({
      outcome,
      text: container.textContent,
      shownSince: [...new Set(seen.texts.slice(from).map((text) => text.split(' ')[0]))],
      asked: server.requests.map((request) => request.operation),
    }).toEqual({
      outcome: 'rejected',
      text: 'first;viewer me;hello',
      shownSince: ['first'],
      asked: expect.arrayContaining(['RenameTodoMutation']),
    });
    expect(server.requests.filter((request) => request.operation === 'TodoPageQuery').length).toBeLessThanOrEqual(1);
  });

  it('a refetch() answered in the window with newer data, then the rest (older): the newer data stays, nothing more is asked', async () => {
    const { server, container, restCame, loaded } = await hydrateShell();
    server.todos[0]!.text = 'newer';
    server.todos[0]!.comments = [{ id: 'c9', body: 'newest' }];
    let settled = 'waiting';
    await React.act(
      async () =>
        void refetch(seen.data!).then(
          () => (settled = 'resolved'),
          (error: Error) => (settled = `rejected: ${error.message}`),
        ),
    );
    await until(() => expect(settled).toBe('resolved'));
    await until(() => expect(container.textContent).toBe('newer;viewer me;newest'));
    const from = seen.texts.length;
    await restCame();
    await loaded();
    await steady(() =>
      expect({
        text: container.textContent,
        shownSince: [...new Set(seen.texts.slice(from))],
        requests: sentTo(server),
      }).toEqual({
        text: 'newer;viewer me;newest',
        shownSince: expect.not.arrayContaining(['first']),
        requests: ['TodoPageQuery {"id":"t1"}'],
      }),
    );
  });

  it('a poll in the window: its answer shows complete, the rest (older) takes nothing back, and only polls were asked', async () => {
    reading.options = { pollInterval: 40 };
    try {
      const { server, log, container, restCame, loaded } = await hydrateShell();
      server.todos[0]!.text = 'polled';
      await until(() => expect(container.textContent).toBe('polled;viewer me;hello'));
      // The mounts were answered with what the server's render sent: this tab sent no request for them,
      // also once the rest of that response, older than the poll's answer, is dropped.
      const mounts = () => log.sent.filter((line) => line.endsWith('(mount)'));
      expect(mounts()).toEqual([]);
      // Counted by entry: what came after the last entry at this read (an entry's outcome can change later).
      const last = log.at(-1)?.id ?? 0;
      const from = seen.texts.length;
      const opened = performance.now();
      await restCame();
      await loaded();
      await steady(
        () =>
          expect({
            text: container.textContent,
            first: seen.texts.slice(from).filter((text) => text.startsWith('first')),
            said: 0,
          }).toEqual({ text: 'polled;viewer me;hello', first: [], said: 0 }),
        100,
      );
      // The rest asked nothing by itself: the request log says why each request since was sent, and
      // every one is a poll, at most one per interval of the time the window took (a slow machine
      // stretches it, and polls with it).
      expect(mounts(), log.lines.join('\n')).toEqual([]);
      const lines = log.lines;
      const since = lines.filter((line, index) => log[index]!.id > last && !/\[(cache[^\]]*|cancelled)\]$/.test(line));
      expect(since.filter((line) => line !== 'query TodoPageQuery (refetch: poll)')).toEqual([]);
      expect(since.length).toBeLessThanOrEqual(Math.floor((performance.now() - opened) / 40) + 1);
      expect(new Set(sentTo(server))).toEqual(new Set(['TodoPageQuery {"id":"t1"}']));
    } finally {
      reading.options = undefined;
    }
  });

  it("a refetch() answered in the window, then a rest whose part failed: the refetch's data and its part stay, no fallback, nothing more is asked", async () => {
    const { server, container, restCame, loaded } = await hydrateShell('failed');
    server.todos[0]!.text = 'newer';
    let settled = 'waiting';
    await React.act(
      async () =>
        void refetch(seen.data!).then(
          () => (settled = 'resolved'),
          (error: Error) => (settled = `rejected: ${error.message}`),
        ),
    );
    await until(() => expect(settled).toBe('resolved'));
    await until(() => expect(container.textContent).toBe('newer;viewer me;hello'));
    await restCame();
    await loaded();
    await steady(() =>
      expect({ text: container.textContent, requests: sentTo(server) }).toEqual({
        text: 'newer;viewer me;hello',
        requests: ['TodoPageQuery {"id":"t1"}'],
      }),
    );
  });

  it("a refetch() answered in the window, then the page loads without the rest: the refetch's answer is complete, nothing more is asked, nothing said", async () => {
    const { server, container, loaded } = await hydrateShell();
    let settled = 'waiting';
    await React.act(
      async () =>
        void refetch(seen.data!).then(
          () => (settled = 'resolved'),
          (error: Error) => (settled = `rejected: ${error.message}`),
        ),
    );
    await until(() => expect(settled).toBe('resolved'));
    await until(() => expect(container.textContent).toBe('first;viewer me;hello'));
    const said = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      await loaded();
      await steady(
        () =>
          expect({ text: container.textContent, requests: sentTo(server), said: tactiqlLines(said) }).toEqual({
            text: 'first;viewer me;hello',
            requests: ['TodoPageQuery {"id":"t1"}'],
            said: [],
          }),
        300,
      );
    } finally {
      said.mockRestore();
    }
  });

  it('the page loads and the rest never came (the response ended after the shell): said once, the query is asked once, the part shows, and refetch() works after', async () => {
    const { server, container, loaded } = await hydrateShell();
    const said = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      await loaded();
      await until(() => expect(container.textContent).toBe('first;viewer me;hello'));
      expect({ requests: sentTo(server), said: tactiqlLines(said).length }).toEqual({
        requests: ['TodoPageQuery {"id":"t1"}'],
        said: 1,
      });
      let settled = 'waiting';
      await React.act(
        async () =>
          void refetch(seen.data!).then(
            () => (settled = 'resolved'),
            (error: Error) => (settled = `rejected: ${error.message}`),
          ),
      );
      await until(() => expect(settled).toBe('resolved'));
      expect(sentTo(server)).toHaveLength(2);
    } finally {
      said.mockRestore();
    }
  });
});
