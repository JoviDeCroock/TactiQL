/**
 * A mutation while a response in parts is coming (later-rules.md, "A mutation while a response
 * in parts is coming"), with the compiler's own artifacts (a page with a `<Later>`, a rename
 * mutation), against graphql-js 17.1 answering `@defer` (test/incremental.ts), on both caches
 * and both bindings, and the request log against what the server saw. From QA11 (findings 2, 4, 5
 * and 14).
 */
import { rmSync } from 'node:fs';
import { cacheExchange as documentCache, composeExchanges, type Client } from '@urql/core';
import { normalizedCache as graphcache } from '../src/graphcache.ts';
import { Window } from 'happy-dom';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { afterCacheExchange } from '../src/index.ts';
import { requestLog } from '../src/testing.ts';
import { createDeferServer, gate, sdl } from './incremental.ts';
import { until } from './scenarios.ts';
import { lookUntil } from '../../../vitest.shared.ts';
import { build, scratch, viewOf, type Framework } from './compiled-project.ts';

const window = new Window({ url: 'http://localhost/' });
for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event'] as const) {
  Object.defineProperty(globalThis, key, {
    value: key === 'window' ? window : window[key],
    configurable: true,
    writable: true,
  });
}
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const app = `import { Later, refetch, startMutation, startQuery, type Todo } from './graphql';

export const handles: {
  refetch?: () => Promise<void>;
  rename?: (text: string) => Promise<unknown>;
  renameQuiet?: (text: string) => Promise<unknown>;
  renameRow?: (id: string, text: string) => Promise<unknown>;
} = {};

function Comments({ todo }: { todo: Todo }) {
  return <ul>{todo.comments({ first: 20 }).map((comment) => <li key={comment.id}>{comment.body}</li>)}</ul>;
}

export function TodoPage({ id, poll }: { id: string; poll?: number }) {
  const query = startQuery({ pollInterval: poll });
  const todo = query.todo({ id });
  const mutation = startMutation();
  handles.refetch = () => refetch(query);
  handles.rename = (text) => mutation.renameTodo({ id, text }).then((renamed) => renamed?.text);
  handles.renameQuiet = (text) => mutation.renameTodo({ id, text }, { refetch: false }).then((renamed) => renamed?.text);
  if (!todo) return <p>Not found</p>;
  return (
    <article>
      <h1>{todo.text};</h1>
      <Later pending={<p>Loading comments…</p>} fallback={(error, retry) => <button onClick={retry}>failed: {error.message}</button>}>
        <Comments todo={todo} />
      </Later>
    </article>
  );
}

export function PlainPage({ id }: { id: string }) {
  const query = startQuery();
  const todo = query.todo({ id });
  const mutation = startMutation();
  handles.refetch = () => refetch(query);
  handles.rename = (text) => mutation.renameTodo({ id, text }).then((renamed) => renamed?.text);
  if (!todo) return <p>Not found</p>;
  return (
    <article>
      <h1>{todo.text};</h1>
      <Comments todo={todo} />
    </article>
  );
}

function Row({ todo }: { todo: Todo }) {
  return (
    <li>
      {todo.text}:
      <Later pending="…" fallback={(error) => <span>failed: {error.message}</span>}>
        <Comments todo={todo} />
      </Later>
      ;
    </li>
  );
}

export function Todos() {
  const query = startQuery();
  const mutation = startMutation();
  handles.renameRow = (id, text) => mutation.renameTodo({ id, text }).then((renamed) => renamed?.text);
  return <ul>{query.todos.map((todo) => <Row key={todo.id} todo={todo} />)}</ul>;
}
`;

/** Holds a response (by request number, from 0) until released: it comes after later ones. */
function heldResponses(server: ReturnType<typeof createDeferServer>) {
  let count = 0;
  const holds = new Map<number, ReturnType<typeof gate>>();
  const hold = (request: number) => {
    let held = holds.get(request);
    if (!held) holds.set(request, (held = gate()));
    return held;
  };
  const held = new Set<number>();
  const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const number = count++;
    const response = await server.fetch(input, init);
    if (held.has(number)) await hold(number).promise;
    return response;
  }) as typeof globalThis.fetch;
  return {
    fetch,
    holdResponse: (request: number) => void held.add(request),
    release: (request: number) => hold(request).release(undefined),
  };
}

const CACHES = ['document cache', 'Graphcache'] as const;
/** A task: what a first load set going runs. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const task = () => new Promise((resolve) => setTimeout(resolve, 0));
const tasks = async (count = 5) => {
  for (let round = 0; round < count; round++) await task();
};

describe.each<Framework>(['react', 'preact'])('a mutation while a response in parts is coming (%s)', (framework) => {
  let built: Awaited<ReturnType<typeof build>> | undefined;
  const project = async () => (built ??= await build('later-mutation', framework, sdl, { 'App.tsx': app }, 'App.tsx'));
  type Server = ReturnType<typeof createDeferServer>;
  const clientOf = (server: Server, cache: (typeof CACHES)[number], fetch?: typeof globalThis.fetch): Client => {
    const real = server.fetch;
    if (fetch) server.fetch = fetch as typeof server.fetch;
    try {
      return server.client(
        composeExchanges([
          cache === 'Graphcache' ? graphcache(built!.exports.graphcache ?? {}) : documentCache,
          afterCacheExchange(),
        ]),
      );
    } finally {
      server.fetch = real;
    }
  };
  const mount = async (client: Client, component: string, props: Record<string, unknown> = {}) => {
    const view = await viewOf(framework, window as never);
    const { Provider, QueryBoundary } = view.bindings;
    const tree = () =>
      view.h(
        Provider,
        { value: client },
        view.h(
          QueryBoundary,
          { pending: 'loading page', fallback: (error: Error) => `page failed: ${error.message}` },
          view.h(built!.exports[component], props),
        ),
      );
    view.render(tree());
    return { ...view, again: () => view.render(tree()) };
  };

  beforeAll(project);

  describe.each(CACHES)('%s', (cache) => {
    it('refetch() after a mutation that settled while the first load is in parts: sends a request and resolves', async () => {
      const { exports } = await project();
      const server = createDeferServer();
      const comments = gate();
      server.hold = (request) => (request === 0 ? comments.promise : undefined);
      const client = clientOf(server, cache);
      const log = requestLog(client);
      const view = await mount(client, 'TodoPage', { id: 't1' });
      try {
        await until(() => expect(view.text()).toBe('first;Loading comments…'));
        await exports.handles.renameQuiet('renamed');
        await tasks();
        const before = server.requests.length;
        let settled = 'waiting';
        void exports.handles.refetch().then(
          () => (settled = 'resolved'),
          (error: Error) => (settled = `rejected: ${error.message}`),
        );
        await tasks(10);
        const sentByRefetch = server.requests.length - before;
        comments.release();
        // A refetch that never settles shows as 'waiting' with the log, not as the test's timeout; one that settles
        // late on a busy machine still counts: lookUntil gives up after 1.5 s and 150 looks.
        await lookUntil(
          () => settled,
          (now) => now !== 'waiting',
          { timeout: 1_500, every: 10 },
        );
        const lines = log.lines.join(' | ');
        expect([settled, sentByRefetch], `${lines}; screen ${view.text()}`).toEqual(['resolved', 1]);
        await until(() => expect(view.text()).toBe('renamed;hello'));
      } finally {
        log.stop();
        view.unmount();
      }
    });

    it("a mutation between the parts: its text shows and stays, the page ends on the server's text and the part", async () => {
      const { exports } = await project();
      const server = createDeferServer();
      const comments = gate();
      server.hold = (request) => (request === 0 ? comments.promise : undefined);
      const client = clientOf(server, cache);
      const log = requestLog(client);
      const view = await mount(client, 'TodoPage', { id: 't1' });
      try {
        await until(() => expect(view.text()).toBe('first;Loading comments…'));
        await exports.handles.rename('renamed');
        // Its text shows; from then on, what the screen shows: the re-ask after it goes out at once
        // and may bring the part before the first load's does (ledger.ts, rule 2).
        await until(() => expect(view.text()).toMatch(/^renamed;/));
        const shown = new Set<string>([view.text()]);
        const watching = setInterval(() => shown.add(view.text()), 0);
        await tasks(10);
        comments.release();
        await tasks(30);
        clearInterval(watching);
        shown.add(view.text());
        const lines = `${log.lines.join(' | ')}; server saw ${server.requests.map((request) => request.operation).join(',')}`;
        expect(
          [...shown].filter((text) => !text.startsWith('renamed;')),
          lines,
        ).toEqual([]);
        expect(view.text(), lines).toBe('renamed;hello');
      } finally {
        log.stop();
        view.unmount();
      }
    });

    // Graphcache writes the first load's older answer (urql merges each part into the whole data,
    // text "first" too) over the edit as its last part lands: the page is asked again, and its
    // parts come with that request. The document cache keeps the edit over that answer itself.
    it(`an edit with refetch: false between the parts ${cache === 'Graphcache' ? "asks the page again once, and the first load's older text never replaces it" : "sends no request, and the first load's older text never replaces it"}`, async () => {
      const { exports } = await project();
      const server = createDeferServer();
      const comments = gate();
      server.hold = (request) => (request === 0 ? comments.promise : undefined);
      const client = clientOf(server, cache);
      const log = requestLog(client);
      const view = await mount(client, 'TodoPage', { id: 't1' });
      const sent = () => server.requests.map((request) => request.operation);
      const lines = () => `${log.lines.join(' | ')}; server saw ${sent().join(',')}; screen ${view.text()}`;
      try {
        await until(() => expect(view.text()).toBe('first;Loading comments…'));
        await exports.handles.renameQuiet('renamed');
        await until(() => expect(view.text(), lines()).toMatch(/^renamed;/));
        comments.release();
        await until(() => expect(view.text(), lines()).toBe('renamed;hello'));
        await tasks(30);
        expect([sent(), view.text()], lines()).toEqual([
          [
            'App_TodoPageQuery',
            'App_renameQuiet_renameTodoMutation',
            ...(cache === 'Graphcache' ? ['App_TodoPageQuery'] : []),
          ],
          'renamed;hello',
        ]);
      } finally {
        log.stop();
        view.unmount();
      }
    });

    it('an older response in parts that arrives after a newer answer replaces nothing, on screen or in the cache', async () => {
      const { exports } = await project();
      const server = createDeferServer();
      const responses = heldResponses(server);
      const client = clientOf(server, cache, responses.fetch);
      const log = requestLog(client);
      const view = await mount(client, 'TodoPage', { id: 't1' });
      try {
        await until(() => expect(view.text()).toBe('first;hello'));
        await settle();
        // Request 1: a refetch the server computes now (text "first"); its response is late.
        responses.holdResponse(1);
        const refetched = exports.handles.refetch().catch(() => {});
        await until(() => expect(server.requests).toHaveLength(2));
        // The mutation, and (document cache) the query asked again after it.
        await exports.handles.rename('renamed');
        await until(() => expect(view.text()).toBe('renamed;hello'));
        await tasks(10);
        const operations = server.requests.map((request) => request.operation).join(',');
        // The old response arrives now: its first payload (text "first"), then its part.
        responses.release(1);
        await Promise.race([refetched, new Promise((resolve) => setTimeout(resolve, 1000))]);
        await tasks(20);
        const soon = view.text();
        await new Promise((resolve) => setTimeout(resolve, 300));
        const settled = view.text();
        const lines = `${log.lines.join(' | ')}; server saw ${operations}, then ${server.requests
          .slice(operations.split(',').length)
          .map((request) => request.operation)
          .join(',')}`;
        expect([soon, settled], lines).toEqual(['renamed;hello', 'renamed;hello']);
        // Left and mounted again: what the cache kept is the newer answer, shown without a request.
        const before = server.requests.length;
        view.render(view.h('p', null, 'away'));
        await until(() => expect(view.text()).toBe('away'));
        await tasks(2);
        view.again();
        await new Promise((resolve) => setTimeout(resolve, 1500));
        expect([view.text(), server.requests.length - before], `${log.lines.join(' | ')}`).toEqual([
          'renamed;hello',
          0,
        ]);
      } finally {
        log.stop();
        view.unmount();
      }
    });

    it.each(['PlainPage', 'TodoPage'])(
      'the request log against the server (%s): each request the server saw has a line, and each line of log.sent is a request (QA11 14)',
      async (component) => {
        const { exports } = await project();
        const server = createDeferServer();
        const responses = heldResponses(server);
        const client = clientOf(server, cache, responses.fetch);
        const log = requestLog(client);
        const view = await mount(client, component, { id: 't1' });
        const seen: string[] = [];
        const check = (step: string) => {
          const sent = log.sent.length;
          if (sent !== server.requests.length)
            seen.push(
              `${step}: log.sent has ${sent}, the server saw ${server.requests.length} (${server.requests.map((request) => request.operation.replace(/^App_/, '')).join(',')}); lines: ${log.lines.join(' | ')}`,
            );
        };
        try {
          await until(() => expect(view.text()).toBe('first;hello'));
          await settle();
          await tasks(10);
          check('after the first load');
          await exports.handles.refetch();
          await tasks(10);
          check('after a refetch');
          await exports.handles.rename('renamed');
          await until(() => expect(view.text()).toBe('renamed;hello'));
          await tasks(20);
          check('after a mutation');
          // A refetch whose response is late, a mutation, then the late response.
          const late = server.requests.length;
          responses.holdResponse(late);
          const refetched = exports.handles.refetch().catch(() => {});
          await until(() => expect(server.requests).toHaveLength(late + 1));
          await exports.handles.rename('again');
          await until(() => expect(view.text()).toBe('again;hello'));
          await tasks(20);
          responses.release(late);
          await Promise.race([refetched, new Promise((resolve) => setTimeout(resolve, 500))]);
          await tasks(20);
          check('after a refetch answered after a mutation');
          expect(seen.join('\n')).toBe('');
        } finally {
          log.stop();
          view.unmount();
        }
      },
    );
  });
});
