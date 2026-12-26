/**
 * `<Later>` over `api.live()` data: a Preact component reads a live query whose definition
 * defers a fragment, behind graphql-js 17.1 answering `@defer` in parts (`incremental.ts`). A
 * first load shows its first payload and each part as it comes; a refetch shows what it
 * brings once complete; a part that failed shows the `<Later>`'s fallback, and its retry asks
 * again. On urql's document cache, without a cache and on Graphcache. Every wait is for an
 * event: a part is held at the server until the test releases it.
 */
import { composeExchanges } from '@urql/core';
import { normalizedCache as graphcache } from '../src/graphcache.ts';
import { Window } from 'happy-dom';
import { afterEach, describe, expect, it } from 'vitest';
import type { CompiledDefinition } from '../src/client.ts';
import { afterCacheExchange } from '../src/index.ts';
import { requestLog } from '../src/testing.ts';
import { createDeferServer, gate, type Format } from './incremental.ts';
import { todoPage } from './later.ts';
import { until } from './scenarios.ts';

const window = new Window({ url: 'http://localhost/' });
for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event'] as const) {
  Object.defineProperty(globalThis, key, {
    value: key === 'window' ? window : window[key],
    configurable: true,
    writable: true,
  });
}

const { h, render } = await import('preact');
const { act } = await import('preact/test-utils');
const { signal } = await import('@preact/signals');
const { connect, refetch } = await import('../src/signals.ts');
const { Later } = await import('../src/preact.ts');

interface Todo {
  text: string;
  comments: { body: string }[];
}

/** `defineQuery((query, id: string) => query.todo({ id }))`: the page's query, its comments deferred. */
const todoById: CompiledDefinition = {
  artifact: todoPage,
  arity: 1,
  variables: (id) => [{ id }, id],
  read: (data) => (data as { todo: Todo }).todo,
};

const CACHES = {
  'document cache': (server: ReturnType<typeof createDeferServer>) => server.client(true),
  'no cache': (server: ReturnType<typeof createDeferServer>) => server.client(false),
  Graphcache: (server: ReturnType<typeof createDeferServer>) =>
    server.client(composeExchanges([graphcache(), afterCacheExchange()])),
};

let root: Element | undefined;
afterEach(async () => {
  if (root) await act(() => render(null, root as never));
  root = undefined;
});

/** The page: the todo's text, its comments in a `<Later>`. `renders` lists each render's todo text, and whether its comments were in. */
async function mount(live: {
  data: { value: unknown };
  loading: { value: boolean };
  error: { value: Error | undefined };
}) {
  function Comments({ todo }: { todo: Todo }) {
    return h('span', null, todo.comments.map((comment) => comment.body).join(','));
  }
  const renders: string[] = [];
  function Page() {
    if (live.error.value) return h('p', null, `failed: ${live.error.value.message}`);
    const todo = live.data.value as Todo | undefined;
    if (!todo) return h('p', null, 'loading');
    renders.push(`${todo.text}${'comments' in todo ? '' : ' (no comments yet)'}`);
    return h(
      'article',
      null,
      `${todo.text};`,
      h(
        Later,
        {
          pending: h('span', null, 'Loading comments…'),
          fallback: (error: Error, retry: () => void) => h('button', { onClick: retry }, `failed: ${error.message}`),
          $parts: [
            {
              label: 'TodoPage_Comments',
              of: todo,
              has: [
                ['comments', '*', 'body'],
                ['comments', '*', 'id'],
              ],
            },
          ],
        } as never,
        h(Comments, { todo }),
      ),
    );
  }
  root = document.createElement('div') as unknown as Element;
  document.body.appendChild(root as never);
  await act(() => render(h(Page, null), root as never));
  return {
    renders,
    text: () => root!.textContent,
    click: () => (root!.querySelector('button') as unknown as { click(): void }).click(),
  };
}

describe.each(Object.keys(CACHES) as (keyof typeof CACHES)[])('<Later> over api.live() data (%s)', (cache) => {
  it.each(['incremental', 'event-stream'] as Format[])(
    'a first load shows its first payload, then the part: one request (%s)',
    async (format) => {
      const server = createDeferServer({ format });
      const comments = gate();
      server.hold = () => comments.promise;
      const client = CACHES[cache](server);
      const log = requestLog(client);
      const live = connect(client).live(todoById, signal('t1'));
      const page = await mount(live);
      await until(() => expect(page.text()).toBe('first;Loading comments…'));
      comments.release();
      await until(() => expect(page.text()).toBe('first;hello'));
      expect(server.requests).toHaveLength(1);
      expect(log.parts).toEqual([
        'query TodoPageQuery: first part',
        'query TodoPageQuery: TodoPage_Comments at todo',
        'query TodoPageQuery: complete',
      ]);
      log.stop();
    },
  );

  it('a refetch shows what it brings once complete: the comments on screen stay, no pending', async () => {
    const server = createDeferServer();
    const refetched = gate();
    server.hold = (request) => (request === 1 ? refetched.promise : undefined);
    const live = connect(CACHES[cache](server)).live(todoById, signal('t1'));
    const page = await mount(live);
    await until(() => expect(page.text()).toBe('first;hello'));
    server.todos[0]!.text = 'renamed';
    server.todos[0]!.comments = [{ id: 'c9', body: 'new' }];
    const done = refetch(live);
    await until(() => expect(server.payloads[1]).toHaveLength(1));
    expect(page.text()).toBe('first;hello');
    refetched.release();
    await done;
    await until(() => expect(page.text()).toBe('renamed;new'));
    // Its first payload came before the rest (the stream is in order): never rendered.
    expect(page.renders.filter((text) => text.startsWith('renamed'))).not.toContain('renamed (no comments yet)');
    expect(server.requests).toHaveLength(2);
  });

  it('a part that failed: the fallback with its error, the rest stays; retry sends one request, which shows the part', async () => {
    const server = createDeferServer();
    server.failComments = (request) => request === 0;
    const client = CACHES[cache](server);
    const log = requestLog(client);
    const live = connect(client).live(todoById, signal('t1'));
    const page = await mount(live);
    await until(() =>
      expect(page.text()).toBe('first;failed: TodoPageQuery failed at todo.comments: the comments of t1 failed'),
    );
    page.click();
    await until(() => expect(page.text()).toBe('first;hello'));
    expect(server.requests).toHaveLength(2);
    expect(log.sent).toEqual(['query TodoPageQuery (mount)', 'query TodoPageQuery (refetch: retry)']);
    log.stop();
  });
});
