/**
 * `<Later>`: one response delivered in parts (`@defer`). The same scenarios run in React and
 * Preact (`react-later.test.ts`, `preact-later.test.ts`), behind graphql-js 17.1's incremental
 * delivery in a real multipart `Response` (see `incremental.ts`). Every wait is for an event:
 * a part is held at the server until the test releases it.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { toDocument, type OperationArtifact } from '../src/index.ts';
import { requestLog } from '../src/testing.ts';
import { createDeferServer, gate, type Format } from './incremental.ts';
import { type View, until } from './scenarios.ts';

export const todoPage: OperationArtifact = {
  kind: 'query',
  id: 'todo-page',
  name: 'TodoPageQuery',
  document: `query TodoPageQuery($id: ID!) { viewer { __typename id name } todo(id: $id) { __typename id text ...Comments_todo @defer(label: "TodoPage_Comments") } }
    fragment Comments_todo on Todo { comments(first: 20) { __typename body id } id }`,
  parts: [{ label: 'TodoPage_Comments', fragment: 'Comments_todo', path: ['todo'] }],
};

/** A task: what was queued before it ran. */
const task = () => new Promise((resolve) => setTimeout(resolve, 0));

/**
 * `readsToEnd`: urql's own Suspense hook (React) reads a response in parts to its end, also
 * once the page that started it unmounted (it subscribes while rendering, until `hasNext` is
 * false): nothing tears that stream down. Preact's hook lets go with its component.
 */
export function laterScenarios(view: View, bindings: any, memo: (component: any) => any, { readsToEnd }: { readsToEnd: boolean }) {
  const { h } = view;
  afterEach(() => view.unmount());
  const renders = { page: 0, sibling: 0, comments: 0, pending: 0 };
  const reset = () => Object.assign(renders, { page: 0, sibling: 0, comments: 0, pending: 0 });
  /** What the page shows, for a check that it did. */
  let shown: { data?: unknown; refetch?: () => Promise<void> } = {};

  const Sibling = memo(function Sibling({ viewer }: { viewer: { name: string } }) {
    renders.sibling++;
    return h('span', null, `viewer ${viewer.name};`);
  });
  function Pending() {
    renders.pending++;
    return h('p', null, 'Loading comments…');
  }
  function Comments({ todo }: { todo: { comments: { body: string }[] } }) {
    renders.comments++;
    return h('ul', null, ...todo.comments.map((comment) => h('li', null, comment.body)));
  }
  function TodoPage({ id }: { id: string }) {
    renders.page++;
    const data = bindings.startQuery(todoPage, { id });
    shown = { data, refetch: () => bindings.refetch(data) };
    const todo = data.todo;
    return h(
      'article',
      null,
      h('h1', null, `${todo.text};`),
      h(Sibling, { viewer: data.viewer }),
      h(
        bindings.Later,
        {
          pending: h(Pending, null),
          fallback: (error: Error, retry: () => void) => h('button', { onClick: retry }, `failed: ${error.message}`),
          $parts: [{ label: 'TodoPage_Comments', of: todo, has: [['comments', '*', 'body'], ['comments', '*', 'id']] }],
        },
        h(Comments, { todo }),
      ),
    );
  }
  const page = (client: unknown, id = 't1') =>
    h(bindings.Provider, { value: client }, h(bindings.QueryBoundary, { pending: h('p', null, 'loading page'), fallback: (error: Error) => `page failed: ${error.message}` }, h(TodoPage, { id })));
  /** Clicks the fallback's retry. */
  const click = () => view.reset();

  describe('a first load in parts', () => {
    it.each(['incremental', 'legacy'] as Format[])('shows the first part, then the comments: one request, siblings off the path render once (%s)', async (format) => {
      reset();
      const server = createDeferServer({ format });
      const comments = gate();
      server.hold = () => comments.promise;
      const client = server.client();
      const log = requestLog(client);
      view.render(page(client));
      await until(() => expect(view.text()).toBe('first;viewer me;Loading comments…'));
      expect(renders.comments).toBe(0);
      comments.release();
      await until(() => expect(view.text()).toBe('first;viewer me;hello'));
      expect(renders.sibling).toBe(1);
      expect(server.requests).toHaveLength(1);
      expect(log.sent).toEqual(['query TodoPageQuery (mount)']);
      expect(log.parts).toEqual(['query TodoPageQuery: first part', 'query TodoPageQuery: TodoPage_Comments at todo', 'query TodoPageQuery: complete']);
      expect(log.find((entry) => entry.outcome === 'network')!.parts).toEqual([{ label: 'TodoPage_Comments', path: ['todo'], outcome: 'arrived' }]);
      log.stop();
    });

    it('a server that answers in one piece: <Later> never shows pending', async () => {
      reset();
      const server = createDeferServer({ format: 'single' });
      const client = server.client();
      const log = requestLog(client);
      view.render(page(client));
      await until(() => expect(view.text()).toBe('first;viewer me;hello'));
      expect(renders.pending).toBe(0);
      expect(log.parts).toEqual([]);
      log.stop();
    });

    it('a part that never comes: pending stays, and nothing else is asked', async () => {
      reset();
      const server = createDeferServer();
      server.hold = () => new Promise<void>(() => {});
      view.render(page(server.client()));
      await until(() => expect(view.text()).toBe('first;viewer me;Loading comments…'));
      for (let round = 0; round < 3; round++) await task();
      expect(view.text()).toBe('first;viewer me;Loading comments…');
      expect(server.requests).toHaveLength(1);
    });
  });

  describe('the development guard', () => {
    it('a read of a part\'s field outside <Later> before the part came: says the part has not come, not that the operation does not select it', async () => {
      reset();
      const server = createDeferServer();
      const comments = gate();
      server.hold = () => comments.promise;
      function Peek({ id }: { id: string }) {
        const data = bindings.startQuery(todoPage, { id });
        return h('p', null, `${data.todo.comments.length} comments`);
      }
      view.render(h(bindings.Provider, { value: server.client() }, h(bindings.QueryBoundary, { pending: h('p', null, 'loading page'), fallback: (error: Error) => `page failed: ${error.message}` }, h(Peek, { id: 't1' }))));
      await until(() => expect(view.text()).toContain('page failed'));
      expect(view.text()).toBe(
        'page failed: nogql: "comments" was read from the data of TodoPageQuery at todo before it came: it arrives with the part TodoPage_Comments, ' +
          'which has not come yet. Read it in a component rendered inside <Later>, which renders it once the part is in.',
      );
      comments.release();
    });
  });

  describe('a part that does not arrive', () => {
    it.each(['incremental', 'legacy'] as Format[])('fails: its <Later> shows the fallback with the error, the rest stays; retry asks again and shows it when complete (%s)', async (format) => {
      reset();
      const server = createDeferServer({ format });
      server.failComments = (request) => request === 0;
      const again = gate();
      server.hold = (request) => (request === 1 ? again.promise : undefined);
      const client = server.client();
      const log = requestLog(client);
      view.render(page(client));
      await until(() => expect(view.text()).toBe('first;viewer me;failed: TodoPageQuery failed at todo.comments: the comments of t1 failed'));
      click();
      // Asked again: what is on screen stays, and the part shows once the response is complete.
      await until(() => expect(server.requests).toHaveLength(2));
      expect(view.text()).toBe('first;viewer me;Loading comments…');
      again.release();
      await until(() => expect(view.text()).toBe('first;viewer me;hello'));
      expect(log.sent).toEqual(['query TodoPageQuery (mount)', 'query TodoPageQuery (refetch: retry)']);
      expect(log.parts).toEqual([
        'query TodoPageQuery: first part', 'query TodoPageQuery: TodoPage_Comments at todo failed', 'query TodoPageQuery: complete',
        'query TodoPageQuery: first part', 'query TodoPageQuery: TodoPage_Comments at todo', 'query TodoPageQuery: complete',
      ]);
      log.stop();
    });

    it('the response ends without it (the stream is cut): the fallback says the part did not arrive', async () => {
      reset();
      const server = createDeferServer();
      server.cutAfter = (request) => (request === 0 ? 1 : undefined);
      view.render(page(server.client()));
      await until(() => expect(view.text()).toBe('first;viewer me;failed: the part TodoPage_Comments did not arrive'));
      click();
      await until(() => expect(view.text()).toBe('first;viewer me;hello'));
      expect(server.requests).toHaveLength(2);
    });
  });

  describe('after the first load', () => {
    it(readsToEnd
      ? 'unmounted mid-stream: urql\'s Suspense hook reads the response to its end; mounted again meanwhile, the page reads it: one request'
      : 'unmounted mid-stream: the request is torn down; mounted again on the document cache, what the cache kept of it is no answer: one request (stale, parts)', async () => {
      reset();
      const server = createDeferServer();
      const first = gate();
      const second = gate();
      server.hold = (request) => (request === 0 ? first.promise : second.promise);
      const client = server.client();
      const log = requestLog(client);
      view.render(page(client));
      await until(() => expect(view.text()).toBe('first;viewer me;Loading comments…'));
      view.render(h('p', null, 'away'));
      await until(() => expect(view.text()).toBe('away'));
      if (!readsToEnd) await until(() => expect(server.aborted).toEqual([0]));
      view.render(page(client));
      if (readsToEnd) {
        await until(() => expect(view.text()).toBe('first;viewer me;Loading comments…'));
        first.release();
        await until(() => expect(view.text()).toBe('first;viewer me;hello'));
        expect(server.requests).toHaveLength(1);
        expect(server.aborted).toEqual([]);
        expect(log.sent).toEqual(['query TodoPageQuery (mount)']);
      } else {
        await until(() => expect(server.requests).toHaveLength(2));
        second.release();
        await until(() => expect(view.text()).toBe('first;viewer me;hello'));
        // The first request is `network`: its first part answered it.
        expect(log.sent).toEqual(['query TodoPageQuery (mount)', 'query TodoPageQuery (stale: parts)']);
        first.release();
      }
      log.stop();
    });

    it('the document cache keeps the first payload of a response another reader tore down: mounting asks once (stale, parts), never shows it as an answer', async () => {
      reset();
      const server = createDeferServer();
      const first = gate();
      server.hold = (request) => (request === 0 ? first.promise : undefined);
      const client = server.client();
      // An app's own reader of the same query lets go after the first payload: urql tears the request down.
      await new Promise<void>((resolve) => {
        const subscription = client.query(toDocument(todoPage), { id: 't1' }).subscribe((result) => {
          if (!result.data) return;
          queueMicrotask(() => subscription.unsubscribe());
          resolve();
        });
      });
      await until(() => expect(server.aborted).toEqual([0]));
      const log = requestLog(client);
      view.render(page(client));
      await until(() => expect(view.text()).toBe('first;viewer me;hello'));
      expect(server.requests).toHaveLength(2);
      expect(log.sent).toEqual(['query TodoPageQuery (stale: parts)']);
      log.stop();
    });

    it('a refetch shows what it brings once its response is complete: the comments on screen stay, no pending', async () => {
      reset();
      const server = createDeferServer();
      const refetched = gate();
      server.hold = (request) => (request === 1 ? refetched.promise : undefined);
      view.render(page(server.client()));
      await until(() => expect(view.text()).toBe('first;viewer me;hello'));
      // The first load may have shown its pending (its first payload rendered before the comments came).
      const pending = renders.pending;
      server.todos[0]!.text = 'renamed';
      server.todos[0]!.comments = [{ id: 'c9', body: 'new' }];
      const done = shown.refetch!();
      await until(() => expect(server.requests).toHaveLength(2));
      // The first part of the refetch is in (its text): nothing of it shows yet.
      await until(() => expect(server.payloads[1]).toHaveLength(1));
      await task();
      expect(view.text()).toBe('first;viewer me;hello');
      refetched.release();
      await done;
      await until(() => expect(view.text()).toBe('renamed;viewer me;new'));
      expect(renders.pending).toBe(pending);
    });
  });
}
