/**
 * `<Later>`: one response delivered in parts (`@defer`). The same scenarios run in React and
 * Preact (`react-later.test.ts`, `preact-later.test.ts`), behind graphql-js 17.1's incremental
 * delivery in a real multipart `Response` (see `incremental.ts`). Every wait is for an event:
 * a part is held at the server until the test releases it.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { OperationArtifact } from '../src/index.ts';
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

export function laterScenarios(view: View, bindings: any, memo: (component: any) => any) {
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
          $parts: [{ label: 'TodoPage_Comments', of: todo, has: ['comments'] }],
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
      log.stop();
    });

    it('a server that answers in one piece: <Later> never shows pending', async () => {
      reset();
      const server = createDeferServer({ format: 'single' });
      view.render(page(server.client()));
      await until(() => expect(view.text()).toBe('first;viewer me;hello'));
      expect(renders.pending).toBe(0);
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
      await until(() => expect(view.text()).toBe('first;viewer me;failed: [GraphQL] the comments of t1 failed'));
      click();
      // Asked again: what is on screen stays, and the part shows once the response is complete.
      await until(() => expect(server.requests).toHaveLength(2));
      expect(view.text()).toBe('first;viewer me;Loading comments…');
      again.release();
      await until(() => expect(view.text()).toBe('first;viewer me;hello'));
      expect(log.sent).toEqual(['query TodoPageQuery (mount)', 'query TodoPageQuery (refetch: retry)']);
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
    it('unmounted mid-stream and mounted again on the document cache: what the cache kept of it is no answer, and one request is sent (stale, parts)', async () => {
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
      // The request is torn down with its last reader.
      await until(() => expect(server.aborted).toEqual([0]));
      view.render(page(client));
      await until(() => expect(server.requests).toHaveLength(2));
      second.release();
      await until(() => expect(view.text()).toBe('first;viewer me;hello'));
      // The first request is `network`: its first part answered it.
      expect(log.sent).toEqual(['query TodoPageQuery (mount)', 'query TodoPageQuery (stale: parts)']);
      first.release();
      log.stop();
    });

    it('a refetch shows what it brings once its response is complete: the comments on screen stay, no pending', async () => {
      reset();
      const server = createDeferServer();
      const refetched = gate();
      server.hold = (request) => (request === 1 ? refetched.promise : undefined);
      view.render(page(server.client()));
      await until(() => expect(view.text()).toBe('first;viewer me;hello'));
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
      expect(renders.pending).toBe(0);
    });
  });
}
