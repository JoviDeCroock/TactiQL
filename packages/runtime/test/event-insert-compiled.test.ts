/**
 * `insert` and `remove` of a subscription, compiled: each event's reply goes into the thread's
 * replies, or out of them, as the server's, and nothing is asked. The compiler's own artifacts
 * (the subscription selects what the rows read) on the fixture client (`mockClient`), whose
 * subscription fields are async iterables the test feeds, on both bindings.
 */
import { rmSync } from 'node:fs';
import { Window } from 'happy-dom';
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
type Query { thread(id: ID!): Thread messages(last: Int!, before: String): MessageConnection! }
type MessageConnection { edges: [MessageEdge!]! pageInfo: PageInfo! }
type MessageEdge { cursor: String! node: Message! }
type Message { id: ID! text: String! }
type PageInfo { hasPreviousPage: Boolean! startCursor: String }
type Thread { id: ID! title: String! replies(first: Int): [Reply!]! }
type Reply { id: ID! body: String! author: User! }
type User { id: ID! name: String! }
type Mutation { reply(thread: ID!, body: String!): Reply! }
type Subscription {
  replyAdded(thread: ID!): Reply!
  replyDeleted(thread: ID!): ID!
  messageAdded: Message!
}
`;

const app = `import { startMutation, startPages, startQuery, startSubscription, temporaryId, type Reply, type Thread } from './graphql';

export const handles: { reply?: (body: string) => Promise<unknown> } = {};

function Line({ reply }: { reply: Reply }) {
  return <li>{reply.body} ({reply.author.name});</li>;
}

function Replies({ thread }: { thread: Thread }) {
  const subscription = startSubscription();
  const mutation = startMutation();
  // Each event's reply goes at the end of the list on screen, as the server's: nothing is asked.
  subscription.replyAdded({ thread: thread.id }, { insert: { into: thread.replies({ first: 50 }), at: 'end' } });
  // Each event is the ID of a reply deleted.
  subscription.replyDeleted({ thread: thread.id }, { remove: 'Reply' });
  handles.reply = (body) =>
    mutation.reply({ thread: thread.id, body }, {
      insert: { into: thread.replies({ first: 50 }), at: 'end', value: { id: temporaryId(), body, author: { id: 'u1', name: 'me' } } },
      refetch: false,
    });
  return <ul>{thread.replies({ first: 50 }).map((reply) => <Line key={reply.id} reply={reply} />)}</ul>;
}

// A chat opens at its newest messages: each event's message goes at the end of page one.
export function Chat() {
  const feed = startPages(
    (query, before: string | null = null) => query.messages({ last: 2, before }),
    { previous: (page) => (page.pageInfo.hasPreviousPage ? page.pageInfo.startCursor : null) },
  );
  startSubscription().messageAdded({ insert: { into: feed, at: 'end' } });
  return <ul>{feed.pages.flatMap((page) => page.edges).map((edge) => <li key={edge.node.id}>{edge.node.text};</li>)}</ul>;
}

export function ThreadPage({ id }: { id: string }) {
  const thread = startQuery().thread({ id });
  if (!thread) return <p>Not found</p>;
  return <Replies thread={thread} />;
}
`;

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

describe.each<Framework>(['react', 'preact'])(
  "a subscription's insert and remove, compiled, on the fixture client (%s)",
  (framework) => {
    let built: Awaited<ReturnType<typeof build>> | undefined;
    beforeAll(async () => {
      built = await build('event-insert', framework, sdl, { 'App.tsx': app }, 'App.tsx');
    });
    const table = schemaTable(SchemaModel.fromSDL(sdl)) as SchemaTable;

    it("puts each event's reply into the list with every field its rows read, shows the poster's own once, removes by ID, and asks nothing", async () => {
      expect(built!.compiled['App.tsx']).toContain('insert: { into: { parent: thread');
      const replies = [{ id: 'r1', body: 'first', author: { id: 'u2', name: 'Ada' } }];
      const added = stream<object>();
      const deleted = stream<string>();
      const client = mockClientOf(table, {
        query: { thread: ({ id }: { id: string }) => ({ id, title: 'T', replies: () => replies }) },
        mutation: {
          reply: ({ body }: { body: string }) => {
            const reply = { id: `r${replies.length + 1}`, body, author: { id: 'u1', name: 'me' } };
            replies.push(reply);
            return reply;
          },
        },
        subscription: { replyAdded: () => added.events(), replyDeleted: () => deleted.events() },
      });
      const log = requestLog(client);
      const view = await viewOf(framework, window as never);
      const { Provider, QueryBoundary } = view.bindings;
      view.render(
        view.h(
          Provider,
          { value: client },
          view.h(QueryBoundary, { pending: 'loading' }, view.h(built!.exports.ThreadPage, { id: 'th1' })),
        ),
      );
      try {
        await until(() => expect(view.text()).toBe('first (Ada);'));
        // An event: its reply has the author's name the rows read, which the subscription selects.
        added.push({ id: 'r9', body: 'live', author: { id: 'u3', name: 'Bo' } });
        await until(() => expect(view.text()).toBe('first (Ada);live (Bo);'));
        // The poster's own reply, then its event: one row.
        await built!.exports.handles.reply('mine');
        await until(() => expect(view.text()).toBe('first (Ada);live (Bo);mine (me);'));
        added.push({ id: 'r2', body: 'mine', author: { id: 'u1', name: 'me' } });
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(view.text()).toBe('first (Ada);live (Bo);mine (me);');
        // A reply deleted, by its ID.
        deleted.push('r1');
        await until(() => expect(view.text()).toBe('live (Bo);mine (me);'));
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(log.sent.filter((line) => line.startsWith('query'))).toEqual([
          expect.stringMatching(/^query \S+ \(mount\)$/),
        ]);
      } finally {
        log.stop();
        view.unmount();
      }
    });

    it("puts each event's message at the end of a { previous } feed's page one, and asks nothing", async () => {
      const messages = [
        { id: 'm1', text: 'a' },
        { id: 'm2', text: 'b' },
        { id: 'm3', text: 'c' },
      ];
      const added = stream<object>();
      const client = mockClientOf(table, {
        query: {
          messages: ({ last, before }: { last: number; before?: string | null }) => {
            const end = before ? messages.findIndex((message) => message.id === before) : messages.length;
            const page = messages.slice(Math.max(0, end - last), end);
            return {
              edges: page.map((node) => ({ cursor: node.id, node })),
              pageInfo: { hasPreviousPage: end - last > 0, startCursor: page[0]?.id ?? null },
            };
          },
        },
        subscription: { messageAdded: () => added.events() },
      });
      const log = requestLog(client);
      const view = await viewOf(framework, window as never);
      const { Provider, QueryBoundary } = view.bindings;
      view.render(
        view.h(
          Provider,
          { value: client },
          view.h(QueryBoundary, { pending: 'loading' }, view.h(built!.exports.Chat, {})),
        ),
      );
      try {
        await until(() => expect(view.text()).toBe('b;c;'));
        added.push({ id: 'm4', text: 'd' });
        await until(() => expect(view.text()).toBe('b;c;d;'));
        added.push({ id: 'm5', text: 'e' });
        await until(() => expect(view.text()).toBe('b;c;d;e;'));
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(log.sent.filter((line) => !line.startsWith('subscription'))).toEqual([
          expect.stringMatching(/^page \S+ \(mount\)$/),
        ]);
      } finally {
        log.stop();
        view.unmount();
      }
    });
  },
);
