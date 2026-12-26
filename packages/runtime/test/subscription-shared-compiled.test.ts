/**
 * Calls of one subscription field with the same arguments in one component, compiled: one operation, sent once. Each
 * call keeps its reducer and its options: each gets every event, a paused call leaves the others subscribed, and the
 * call with `insert` puts each event's row in its list once. On urql's subscription exchange (the streams the server
 * sees) and on the fixture client (the request log devtools read), on both bindings: the hook is the binding's.
 */
import { rmSync } from 'node:fs';
import { Window } from 'happy-dom';
import { Client, subscriptionExchange, type ExecutionResult } from '@urql/core';
import { buildSchema, executeSync, parse } from 'graphql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SchemaModel, schemaTable } from '../../compiler/src/index.ts';
import type { SchemaTable } from '../src/mock-client.ts';
import { mockClientOf, requestLog } from '../src/testing.ts';
import { until } from './scenarios.ts';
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

const sdl = `
type Query { thread(id: ID!): Thread }
type Thread { id: ID! replies(first: Int): [Reply!]! }
type Reply { id: ID! body: String! author: User! }
type User { id: ID! name: String! }
type Subscription { replyAdded(thread: ID!): Reply! }
`;

const app = `import { startSubscription, type Thread } from './graphql';

export function Replies({ thread, paused }: { thread: Thread; paused: boolean }) {
  const subscription = startSubscription();
  // Each event's reply at the end of the list on screen; how many came; the latest one's author, unless paused.
  subscription.replyAdded({ thread: thread.id }, { insert: { into: thread.replies({ first: 50 }), at: 'end' } });
  const count = subscription.replyAdded({ thread: thread.id }, (n: number = 0) => n + 1);
  const latest = subscription.replyAdded({ thread: thread.id }, { pause: paused });
  return (
    <p>
      {count ?? 0} new, latest by {latest?.author.name ?? 'nobody'}: {thread.replies({ first: 50 }).map((reply) => reply.body).join(', ')}
    </p>
  );
}
`;

const page = `import { startQuery } from './graphql';
import { Replies } from './App';

export function ThreadPage({ id, paused }: { id: string; paused: boolean }) {
  const thread = startQuery().thread({ id });
  return thread ? <Replies thread={thread} paused={paused} /> : null;
}
`;

const schema = buildSchema(sdl);

const reply = (id: string, body: string, name: string) => ({
  __typename: 'Reply',
  id,
  body,
  author: { __typename: 'User', id: `u-${name}`, name },
});

/** An async iterable the test feeds: each `push` is an event. */
function stream<T>() {
  const queue: T[] = [];
  let wake: (() => void) | undefined;
  return {
    push(value: T) {
      queue.push(value);
      wake?.();
    },
    async *events(): AsyncGenerator<T> {
      for (;;) {
        while (queue.length) yield queue.shift()!;
        await new Promise<void>((resolve) => (wake = resolve));
      }
    },
  };
}

interface Stream {
  query: string;
  next(result: ExecutionResult): void;
  closed: boolean;
}

/** A client whose transport the test drives: the thread's query answers at once, and each subscription is a stream it holds. */
function transportClient() {
  const streams: Stream[] = [];
  const client = new Client({
    url: 'http://localhost/graphql',
    exchanges: [
      subscriptionExchange({
        enableAllOperations: true,
        forwardSubscription: (request, operation) => ({
          subscribe(sink) {
            const held: Stream = { query: request.query ?? '', next: (result) => sink.next(result), closed: false };
            if (operation.kind === 'subscription') streams.push(held);
            else {
              const rootValue = {
                thread: ({ id }: { id: string }) => ({ id, replies: () => [reply('r1', 'first', 'Ada')] }),
              };
              const result = executeSync({
                schema,
                document: parse(request.query ?? ''),
                variableValues: request.variables as Record<string, unknown>,
                rootValue,
              });
              Promise.resolve().then(() => (sink.next(result as ExecutionResult), sink.complete()));
            }
            return { unsubscribe: () => void (held.closed = true) };
          },
        }),
      }),
    ],
  });
  // Each call that subscribes, whether or not urql sends anything for it.
  const subscribers = { count: 0 };
  const execute = client.executeSubscription.bind(client);
  client.executeSubscription = (...args) => (subscribers.count++, execute(...args));
  return { client, open: () => streams.filter((each) => !each.closed), streams, subscribers };
}

describe.each<Framework>(['react', 'preact'])(
  'calls of one subscription with the same arguments, compiled (%s)',
  (framework) => {
    let built: Awaited<ReturnType<typeof build>> | undefined;
    beforeAll(async () => {
      built = await build('shared-subscription', framework, sdl, { 'App.tsx': app, 'Page.tsx': page }, 'Page.tsx');
    });
    const table = schemaTable(SchemaModel.fromSDL(sdl)) as SchemaTable;

    it.runIf(framework === 'react')('compiles the three calls to one artifact', () => {
      const code = built!.compiled['App.tsx']!;
      expect(code.match(/const \$tactiql_\w+ = /g)).toEqual(['const $tactiql_App_Replies_replyAddedSubscription = ']);
      expect(code.match(/subscription\(\$tactiql_App_Replies_replyAddedSubscription, "replyAdded"/g)).toHaveLength(3);
    });

    it('opens one stream; every call gets each event, the insert goes in once, and a paused call leaves the others subscribed', async () => {
      const { client, open, streams, subscribers } = transportClient();
      const view = await viewOf(framework, window as never);
      const { Provider, QueryBoundary } = view.bindings;
      const show = (paused: boolean) =>
        view.render(
          view.h(
            Provider,
            { value: client },
            view.h(QueryBoundary, { pending: 'loading' }, view.h(built!.exports.ThreadPage, { id: 'th1', paused })),
          ),
        );
      show(false);
      try {
        await until(() => expect(view.text()).toBe('0 new, latest by nobody: first'));
        // Three calls subscribe; urql sends one stream.
        await until(() => expect(subscribers.count).toBe(3));
        expect(streams).toHaveLength(1);
        // The document selects what each call reads: the rows' body, the author's name.
        expect(streams[0]!.query.replace(/\s+/g, ' ')).toContain(
          'replyAdded(thread: $id) { __typename author { __typename id name } body id }',
        );
        open()[0]!.next({ data: { replyAdded: reply('r2', 'second', 'Bo') } });
        await until(() => expect(view.text()).toBe('1 new, latest by Bo: first, second'));
        // Paused, the latest is gone; the stream stays for the other calls, which get the next event.
        show(true);
        await until(() => expect(view.text()).toBe('1 new, latest by nobody: first, second'));
        expect(open()).toHaveLength(1);
        open()[0]!.next({ data: { replyAdded: reply('r3', 'third', 'Cy') } });
        await until(() => expect(view.text()).toBe('2 new, latest by nobody: first, second, third'));
        // Resumed: it joins the stream that is open, and gets the events from then on.
        show(false);
        await until(() => expect(subscribers.count).toBe(4));
        open()[0]!.next({ data: { replyAdded: reply('r4', 'fourth', 'Di') } });
        await until(() => expect(view.text()).toBe('3 new, latest by Di: first, second, third, fourth'));
        expect(streams).toHaveLength(1);
      } finally {
        view.unmount();
      }
      // Unmounted, the stream is closed.
      await until(() => expect(open()).toHaveLength(0));
    });

    // (Preact has no StrictMode.)
    it.skipIf(framework === 'preact')('works in StrictMode: one stream open, each event folded once', async () => {
      const { client, open, streams } = transportClient();
      const view = await viewOf(framework, window as never);
      const { Provider, QueryBoundary } = view.bindings;
      view.render(
        view.h(
          view.StrictMode,
          null,
          view.h(
            Provider,
            { value: client },
            view.h(
              QueryBoundary,
              { pending: 'loading' },
              view.h(built!.exports.ThreadPage, { id: 'th1', paused: false }),
            ),
          ),
        ),
      );
      try {
        await until(() => expect(view.text()).toBe('0 new, latest by nobody: first'));
        // StrictMode runs the effects twice: the first stream is closed when every call let go of it, then one is opened.
        await until(() => expect(open()).toHaveLength(1));
        expect(streams.length).toBeLessThanOrEqual(2);
        open()[0]!.next({ data: { replyAdded: reply('r2', 'second', 'Bo') } });
        open()[0]!.next({ data: { replyAdded: reply('r3', 'third', 'Cy') } });
        await until(() => expect(view.text()).toBe('2 new, latest by Cy: first, second, third'));
      } finally {
        view.unmount();
      }
    });

    it('is one request in the request log, on the fixture client', async () => {
      const replies = [{ id: 'r1', body: 'first', author: { id: 'u1', name: 'Ada' } }];
      const added = stream<object>();
      let subscribed = 0;
      const client = mockClientOf(table, {
        query: { thread: ({ id }: { id: string }) => ({ id, replies: () => replies }) },
        subscription: { replyAdded: () => (subscribed++, added.events()) },
      });
      const log = requestLog(client);
      const view = await viewOf(framework, window as never);
      const { Provider, QueryBoundary } = view.bindings;
      view.render(
        view.h(
          Provider,
          { value: client },
          view.h(
            QueryBoundary,
            { pending: 'loading' },
            view.h(built!.exports.ThreadPage, { id: 'th1', paused: false }),
          ),
        ),
      );
      try {
        await until(() => expect(view.text()).toBe('0 new, latest by nobody: first'));
        added.push({ id: 'r2', body: 'second', author: { id: 'u2', name: 'Bo' } });
        await until(() => expect(view.text()).toBe('1 new, latest by Bo: first, second'));
        added.push({ id: 'r3', body: 'third', author: { id: 'u3', name: 'Cy' } });
        await until(() => expect(view.text()).toBe('2 new, latest by Cy: first, second, third'));
        expect(subscribed).toBe(1);
        expect(log.sent).toEqual([
          expect.stringMatching(/^query \S+ \(mount\)$/),
          expect.stringMatching(/^subscription App_Replies_replyAddedSubscription \(mount\)$/),
        ]);
      } finally {
        log.stop();
        view.unmount();
      }
    });
  },
);
