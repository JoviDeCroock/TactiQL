/**
 * Screens rendered on a `mockClient()`, in React and Preact (`react-mock-client.test.ts`,
 * `preact-mock-client.test.ts`), with urql's document cache and with Graphcache in front:
 * the real runtime runs on what the fixture answers. A field in the fixture that the
 * operation does not select throws at its read (the development guard), a failing field is
 * the first load's error or partial data, a held field is Suspense, page two comes from the
 * same field function, a mutation's result patches the screen.
 */
import { stripTypeScriptTypes } from 'node:module';
import { normalizedCache as graphcacheExchange } from '../src/graphcache.ts';
import type { Exchange } from '@urql/core';
import { afterEach, describe, expect, it } from 'vitest';
import { SchemaModel, generateGraphcacheModule, schemaTable } from '../../compiler/src/index.ts';
import { temporaryId, type OperationArtifact, type Pages, type PreviousPages } from '../src/index.ts';
import { connect } from '../src/client.ts';
import { bindMockClient, lineOf, requestLog, type MockFixture, type SchemaTable } from '../src/testing.ts';
import { type Bindings, type View, until } from './scenarios.ts';

const SDL = `
  type PageInfo { hasNextPage: Boolean! endCursor: String hasPreviousPage: Boolean! startCursor: String }
  type MessageEdge { node: Message! }
  type MessageConnection { edges: [MessageEdge!]! pageInfo: PageInfo! }
  type Message { id: ID! text: String! }
  type DraftEdge { node: Draft! }
  type DraftConnection { edges: [DraftEdge!]! pageInfo: PageInfo! }
  type Draft { id: ID! reply: String! status: String! }
  type Project { id: ID! name: String! description: String drafts(first: Int!, after: String): DraftConnection! }
  input Filter { status: String mine: Boolean }
  type User { id: ID! name: String! email: String project(id: ID!, filter: Filter): Project }
  type Query { viewer: User! messages(channel: ID!, last: Int!, before: String): MessageConnection! }
  type Mutation { approveDraft(draftId: ID!): Draft sendMessage(channel: ID!, text: String!): Message! }
  type Subscription { draftChanged(id: ID!): Draft! messageAdded(channel: ID!): Message! }
`;
const mockClient = bindMockClient<MockFixture>(schemaTable(SchemaModel.fromSDL(SDL)) as SchemaTable);
const graphcacheOptions = await (async () => {
  const code = generateGraphcacheModule(SchemaModel.fromSDL(SDL), { keyFields: ['id'], schema: false });
  return (await import(`data:text/javascript;base64,${Buffer.from(stripTypeScriptTypes(code)).toString('base64')}`))
    .graphcache;
})();

const CONNECTION =
  '{ __typename edges { __typename node { __typename id reply status } } pageInfo { __typename hasNextPage endCursor } }';
/** As the compiler writes them: the screen's query, the pages query of its feed, the mutation of a row. */
const screenQuery: OperationArtifact = {
  kind: 'query',
  name: 'ProjectScreenQuery',
  id: 'ProjectScreenQuery',
  document:
    'query ProjectScreenQuery($id: ID!) { viewer { __typename id name project_a1: project(id: $id) { __typename id name description } } }',
  typenames: ['Project', 'User'],
};
const pagesQuery: OperationArtifact = {
  kind: 'query',
  name: 'Drafts_feedPagesQuery',
  id: 'Drafts_feedPagesQuery',
  document: `query Drafts_feedPagesQuery($id: ID!, $after: String) { viewer { __typename id project_a1: project(id: $id) { __typename id drafts_b2: drafts(first: 2, after: $after) ${CONNECTION} } } }`,
  typenames: ['Draft', 'DraftConnection', 'DraftEdge', 'PageInfo', 'Project', 'User'],
  keys: { Draft: ['id'], Project: ['id'], User: ['id'] },
};
const approveMutation: OperationArtifact = {
  kind: 'mutation',
  name: 'DraftRow_approveDraftMutation',
  id: 'DraftRow_approveDraftMutation',
  document:
    'mutation DraftRow_approveDraftMutation($draftId: ID!) { approveDraft(draftId: $draftId) { __typename id status } }',
  typenames: ['Draft'],
  entities: { Draft: { keys: ['id'], fields: ['status'] } },
  optimistic: { keys: { Draft: ['id'] } },
};

/** The screen's query with an input object: `filter` is the same whatever the order of its fields. */
const filteredQuery: OperationArtifact = {
  kind: 'query',
  name: 'FilteredQuery',
  id: 'FilteredQuery',
  document:
    'query FilteredQuery($id: ID!, $filter: Filter) { viewer { __typename id project_a1: project(id: $id, filter: $filter) { __typename id name } } }',
  typenames: ['Project', 'User'],
};
const filteredPages: OperationArtifact = {
  kind: 'query',
  name: 'Filtered_feedPagesQuery',
  id: 'Filtered_feedPagesQuery',
  document: `query Filtered_feedPagesQuery($id: ID!, $filter: Filter, $after: String) { viewer { __typename id project_a1: project(id: $id, filter: $filter) { __typename id drafts_b2: drafts(first: 2, after: $after) ${CONNECTION} } } }`,
  typenames: ['Draft', 'DraftConnection', 'DraftEdge', 'PageInfo', 'Project', 'User'],
  keys: { Draft: ['id'], Project: ['id'], User: ['id'] },
};
const draftSubscription: OperationArtifact = {
  kind: 'subscription',
  name: 'DraftChangedSubscription',
  id: 'DraftChangedSubscription',
  document: 'subscription DraftChangedSubscription($id: ID!) { draftChanged(id: $id) { __typename id status } }',
  typenames: ['Draft'],
};

/** A chat: its messages open at the end, and earlier ones load as the reader scrolls up (a `{ previous }` feed). */
const chatPages: OperationArtifact = {
  kind: 'query',
  name: 'Chat_feedPagesQuery',
  id: 'Chat_feedPagesQuery',
  document:
    'query Chat_feedPagesQuery($id: ID!, $before: String) { messages_c1: messages(channel: $id, last: 2, before: $before) ' +
    '{ __typename edges { __typename node { __typename id text } } pageInfo { __typename hasPreviousPage startCursor } } }',
  typenames: ['Message', 'MessageConnection', 'MessageEdge', 'PageInfo'],
  keys: { Message: ['id'] },
};
const sendMessage: OperationArtifact = {
  kind: 'mutation',
  name: 'Composer_sendMessageMutation',
  id: 'Composer_sendMessageMutation',
  document:
    'mutation Composer_sendMessageMutation($channel: ID!, $text: String!) { sendMessage(channel: $channel, text: $text) { __typename id text } }',
  typenames: ['Message'],
  entities: { Message: { keys: ['id'], fields: ['text'] } },
};
const messageAdded: OperationArtifact = {
  kind: 'subscription',
  name: 'Chat_messageAddedSubscription',
  id: 'Chat_messageAddedSubscription',
  document:
    'subscription Chat_messageAddedSubscription($channel: ID!) { messageAdded(channel: $channel) { __typename id text } }',
  typenames: ['Message'],
  entities: { Message: { keys: ['id'], fields: ['text'] } },
};
interface History {
  edges: { node: { id: string; text: string } }[];
  pageInfo: { hasPreviousPage: boolean; startCursor: string | null };
}
/** `messages(last, before)` over the list, oldest first: the `last` messages before the cursor. */
const historyOf = (list: { id: string; text: string }[], last: number, before: string | null) => {
  const end = before ? list.findIndex((message) => message.id === before) : list.length;
  const start = Math.max(0, end - last);
  const slice = list.slice(start, end);
  return {
    edges: slice.map((node) => ({ node })),
    pageInfo: { hasPreviousPage: start > 0, startCursor: slice[0]?.id ?? null },
  };
};

const drafts = () => ['d1', 'd2', 'd3'].map((id) => ({ id, reply: `reply ${id}`, status: 'PENDING' }));
const pageOf = (list: { id: string }[], first: number, after: string | null) => {
  const start = after ? list.findIndex((draft) => draft.id === after) + 1 : 0;
  const slice = list.slice(start, start + first);
  return {
    edges: slice.map((node) => ({ node })),
    pageInfo: { hasNextPage: start + first < list.length, endCursor: slice.at(-1)?.id ?? null },
  };
};

interface Connection {
  edges: { node: { id: string; status: string } }[];
  pageInfo: { hasNextPage: boolean; endCursor: string | null };
}

export function mockClientScenarios(view: View, bindings: Bindings): void {
  const { h, Suspense } = view;
  const startQuery = bindings.startQuery as (
    artifact: OperationArtifact,
    variables?: object,
    options?: object,
  ) => Record<string, any>;
  const startPages = bindings.startPages as (...args: unknown[]) => Pages<Connection>;
  const startMutation = bindings.startMutation as () => (
    artifact: OperationArtifact,
    field: string,
    variables: object,
    options?: object,
  ) => Promise<unknown>;
  const refetchOf = bindings.refetch as (target: unknown) => Promise<void>;
  const errorsOf = bindings.errorsOf as (data: unknown) => { path?: readonly (string | number)[]; message: string }[];

  const app = (client: unknown, child: unknown) =>
    h(
      bindings.Provider,
      { value: client },
      h((bindings as unknown as { QueryBoundary: unknown }).QueryBoundary, {
        pending: 'loading',
        fallback: (error: Error) => `failed: ${error.message}`,
        children: child,
      }),
    );
  afterEach(() => view.unmount());

  function Screen({
    id,
    read = (data: Record<string, any>) => `${data.viewer.name}: ${data.viewer.project_a1?.name}`,
    options,
  }: {
    id: string;
    read?: (data: Record<string, any>) => string;
    options?: object;
  }) {
    return h('p', null, read(startQuery(screenQuery, { id }, options)));
  }

  const caches: [string, () => readonly Exchange[] | undefined][] = [
    ['document cache', () => undefined],
    ['Graphcache', () => [graphcacheExchange({ ...graphcacheOptions })]],
  ];
  describe.each(caches)('%s', (_name, exchanges) => {
    const client = (fixture: MockFixture) => mockClient(fixture, exchanges() ? { exchanges: exchanges()! } : {});
    const viewer = (more: object = {}) => ({
      id: 'u1',
      name: 'Ada',
      email: 'ada@example.com',
      project: ({ id }: { id: string }) => ({ id, name: 'tactiql', description: 'A client', ...more }),
    });

    it('renders what the query selects, and a read of a field the fixture has but the query does not select throws', async () => {
      const fixture = { query: { viewer: viewer() } };
      view.render(app(client(fixture), h(Screen, { id: 'p1' })));
      await until(() => expect(view.text()).toBe('Ada: tactiql'));
      view.render(
        app(client(fixture), h(Screen, { id: 'p1', read: (data: Record<string, any>) => data.viewer.email })),
      );
      await until(() =>
        expect(view.text()).toMatch(/^failed: tactiql: "email" was read from the data of ProjectScreenQuery/),
      );
    });

    it("shows a failing field as the first load's error, or as partial data with errorsOf()", async () => {
      const fixture = {
        query: {
          viewer: viewer({
            description: () => {
              throw new Error('description is down');
            },
          }),
        },
      };
      view.render(app(client(fixture), h(Screen, { id: 'p1' })));
      await until(() => expect(view.text()).toMatch(/^failed: .*description is down/));
      const read = (data: Record<string, any>) =>
        `${data.viewer.project_a1.description}|${errorsOf(data)
          .map((error) => `${error.path?.join('.')}: ${error.message}`)
          .join()}`;
      view.unmount();
      view.render(app(client(fixture), h(Screen, { id: 'p1', read, options: { partial: true } })));
      // errorsOf() names the path by field names, as the code reads it.
      await until(() => expect(view.text()).toBe('null|viewer.project.description: description is down'));
    });

    it("suspends while a field function's promise is pending", async () => {
      let release!: () => void;
      const held = new Promise<void>((resolve) => (release = resolve));
      const fixture = {
        query: {
          viewer: async () => {
            await held;
            return viewer();
          },
        },
      };
      view.render(app(client(fixture), h(Suspense, { fallback: 'suspended' }, h(Screen, { id: 'p1' }))));
      await until(() => expect(view.text()).toMatch(/loading|suspended/));
      release();
      await until(() => expect(view.text()).toBe('Ada: tactiql'));
    });

    it('loads page two from the same field function, and patches a row from a mutation', async () => {
      const list = drafts();
      const fixture = {
        query: {
          viewer: {
            id: 'u1',
            project: ({ id }: { id: string }) => ({
              id,
              drafts: ({ first, after }: { first: number; after: string | null }) => pageOf(list, first, after),
            }),
          },
        },
        mutation: {
          approveDraft: ({ draftId }: { draftId: string }) => ({
            id: draftId,
            status: 'POSTED',
            reply: 'not selected',
          }),
        },
      };
      let feed!: Pages<Connection>;
      let mutate!: ReturnType<typeof startMutation>;
      function Drafts() {
        mutate = startMutation();
        feed = startPages(
          pagesQuery,
          (after: string | null = null) => [{ id: 'p1', after }, after],
          (data: Record<string, any>) => data.viewer.project_a1.drafts_b2,
          (page: Connection) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : undefined),
        );
        return h(
          'p',
          null,
          feed.pages
            .flatMap((page) => page.edges)
            .map(({ node }) => `${node.id}:${node.status}`)
            .join(' '),
        );
      }
      view.render(app(client(fixture), h(Drafts, null)));
      await until(() => expect(view.text()).toBe('d1:PENDING d2:PENDING'));
      await feed.loadMore();
      await until(() => expect(view.text()).toBe('d1:PENDING d2:PENDING d3:PENDING'));
      await mutate(
        approveMutation,
        'approveDraft',
        { draftId: 'd2' },
        { optimistic: { id: 'd2', status: 'POSTING' }, refetch: false },
      );
      await until(() => expect(view.text()).toBe('d1:PENDING d2:POSTED d3:PENDING'));
    });

    it('names only the variables that changed: an input object with its fields in another order is the same, and asks nothing again', async () => {
      const asked: string[] = [];
      const fixture = {
        query: {
          viewer: { id: 'u1', project: ({ id }: { id: string }) => (asked.push(id), { id, name: `project ${id}` }) },
        },
      };
      const mock = client(fixture);
      const log = requestLog(mock);
      function Filtered({ id, filter }: { id: string; filter: object }) {
        return h('p', null, startQuery(filteredQuery, { id, filter }).viewer.project_a1.name);
      }
      view.render(app(mock, h(Filtered, { id: 'p1', filter: { status: 'OPEN', mine: true } })));
      await until(() => expect(view.text()).toBe('project p1'));
      view.render(app(mock, h(Filtered, { id: 'p2', filter: { mine: true, status: 'OPEN' } })));
      await until(() => expect(view.text()).toBe('project p2'));
      view.render(app(mock, h(Filtered, { id: 'p2', filter: { status: 'OPEN', mine: true } })));
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(view.text()).toBe('project p2');
      expect(asked).toEqual(['p1', 'p2']);
      const sent = log.filter((entry) => entry.outcome === 'network');
      expect(sent.map((entry) => [entry.reason, entry.cause?.variables])).toEqual([
        ['mount', undefined],
        ['arguments', ['id']],
      ]);
      log.stop();
    });

    it("names only the feed's variables that changed: an input object with its fields in another order is the same", async () => {
      const asked: string[] = [];
      const list = drafts();
      const fixture = {
        query: {
          viewer: {
            id: 'u1',
            project: ({ id }: { id: string }) => (
              asked.push(id),
              { id, drafts: ({ first, after }: { first: number; after: string | null }) => pageOf(list, first, after) }
            ),
          },
        },
      };
      const mock = client(fixture);
      const log = requestLog(mock);
      function Filtered({ id, filter }: { id: string; filter: object }) {
        const feed = startPages(
          filteredPages,
          (after: string | null = null) => [{ id, filter, after }, after],
          (data: Record<string, any>) => data.viewer.project_a1.drafts_b2,
          (page: Connection) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : undefined),
        );
        return h(
          'p',
          null,
          `${id}: ${feed.pages
            .flatMap((page) => page.edges)
            .map(({ node }) => node.id)
            .join(' ')}`,
        );
      }
      view.render(app(mock, h(Filtered, { id: 'p1', filter: { status: 'OPEN', mine: true } })));
      await until(() => expect(view.text()).toBe('p1: d1 d2'));
      view.render(app(mock, h(Filtered, { id: 'p2', filter: { mine: true, status: 'OPEN' } })));
      await until(() => expect(view.text()).toBe('p2: d1 d2'));
      expect(asked).toEqual(['p1', 'p2']);
      const sent = log.filter((entry) => entry.outcome === 'network');
      expect(sent.map((entry) => [entry.reason, entry.cause?.variables])).toEqual([
        ['mount', undefined],
        ['arguments', ['id']],
      ]);
      log.stop();
    });

    it('logs a subscription a component starts as mount, and one the code starts (a handler, api.subscription) as call', async () => {
      const fixture = {
        subscription: {
          draftChanged: async function* ({ id }: { id: string }) {
            yield { id, status: 'POSTED' };
          },
        },
      };
      const mock = client(fixture);
      const log = requestLog(mock);
      const startSubscription = (
        bindings as unknown as {
          startSubscription: () => (
            artifact: OperationArtifact,
            field: string,
            variables: object,
          ) => { status: string } | undefined;
        }
      ).startSubscription;
      function Changed() {
        const changed = startSubscription()(draftSubscription, 'draftChanged', { id: 'd1' });
        return h('p', null, changed?.status ?? 'waiting');
      }
      view.render(app(mock, h(Changed, null)));
      await until(() => expect(view.text()).toBe('POSTED'));
      const subscribe = connect(mock).subscription as unknown as (
        artifact: OperationArtifact,
        field: string,
        variables: object,
      ) => AsyncIterable<{ status: string }>;
      for await (const event of subscribe(draftSubscription, 'draftChanged', { id: 'd2' })) {
        expect(event.status).toBe('POSTED');
        break;
      }
      expect(log.map((entry) => [entry.kind, entry.reason, entry.variables])).toEqual([
        ['subscription', 'mount', { id: 'd1' }],
        ['subscription', 'call', { id: 'd2' }],
      ]);
      log.stop();
    });

    // A chat, end to end: it opens at the end, loads two earlier pages, sends a message with
    // `insert at: 'end'`, hears of another one, and is refreshed. Each request is asserted.
    it('a chat: opens at the end, loads earlier pages, appends a sent message without asking again, and refreshes from the end', async () => {
      const list = Array.from({ length: 7 }, (_, index) => ({ id: `m${index + 1}`, text: `message ${index + 1}` }));
      let push!: (message: { id: string; text: string }) => void;
      let answer!: () => void;
      const answered = new Promise<void>((resolve) => (answer = resolve));
      const fixture = {
        query: {
          messages: ({ last, before }: { last: number; before: string | null }) => historyOf(list, last, before),
        },
        mutation: {
          sendMessage: async ({ text }: { text: string }) => {
            await answered;
            const message = { id: `m${list.length + 1}`, text };
            list.push(message);
            return message;
          },
        },
        subscription: {
          messageAdded: async function* () {
            while (true) yield await new Promise<{ id: string; text: string }>((resolve) => (push = resolve));
          },
        },
      };
      // Graphcache lets go of the lists of a type a mutation returns a new object of, and asks
      // them again, unless an updater of the mutation's field says what changes: with one
      // (here one that changes nothing: the insert shows the message), it asks nothing either.
      const mock =
        _name === 'Graphcache'
          ? mockClient(fixture, {
              exchanges: [
                graphcacheExchange({ ...graphcacheOptions, updates: { Mutation: { sendMessage: () => undefined } } }),
              ],
            })
          : client(fixture);
      const log = requestLog(mock);
      const startSubscription = (
        bindings as unknown as {
          startSubscription: () => (
            artifact: OperationArtifact,
            field: string,
            variables: object,
            reducer?: unknown,
            options?: object,
          ) => unknown;
        }
      ).startSubscription;
      let feed!: PreviousPages<History>;
      let send!: ReturnType<typeof startMutation>;
      function Chat() {
        send = startMutation();
        feed = (startPages as unknown as (...args: unknown[]) => PreviousPages<History>)(
          chatPages,
          (before: string | null = null) => [{ id: 'c1', before }, before],
          (data: Record<string, any>) => data.messages_c1,
          { previous: (page: History) => (page.pageInfo.hasPreviousPage ? page.pageInfo.startCursor : null) },
        );
        // A message from elsewhere: inserting it from the event is a later step, so the event
        // names its type and the feed is asked again (`refetch: ['Message']`).
        startSubscription()(messageAdded, 'messageAdded', { channel: 'c1' }, undefined, { refetch: ['Message'] });
        const texts = feed.pages
          .flatMap((page) => page.edges)
          .map(({ node }) => (node.id.startsWith('m') ? node.id : 'sending'));
        return h('p', null, `${texts.join(' ')}${feed.hasPrevious ? ' ^' : ''}`);
      }
      view.render(app(mock, h(Chat, null)));
      // In list order: the page it opened with is the last.
      await until(() => expect(view.text()).toBe('m6 m7 ^'));
      await feed.loadPrevious();
      await until(() => expect(view.text()).toBe('m4 m5 m6 m7 ^'));
      await feed.loadPrevious();
      await until(() => expect(view.text()).toBe('m2 m3 m4 m5 m6 m7 ^'));
      expect(feed.pages.map((page) => page.edges.map(({ node }) => node.id))).toEqual([
        ['m2', 'm3'],
        ['m4', 'm5'],
        ['m6', 'm7'],
      ]);
      expect(
        log
          .filter((entry) => entry.reason === 'page')
          .map((entry) => [entry.cause?.direction, (entry.variables as { before: string }).before]),
      ).toEqual([
        ['previous', 'm6'],
        ['previous', 'm4'],
      ]);
      // Sending: the message shows at the end at once, the server's takes its place, and with
      // three pages loaded that is one mutation and no query: an item appended at the end the
      // feed is anchored to changes no earlier page.
      const before = log.length;
      const sending = send(
        sendMessage,
        'sendMessage',
        { channel: 'c1', text: 'hi' },
        {
          insert: {
            into: { feed, type: 'Message', edge: 'MessageEdge' },
            value: { __typename: 'Message', id: temporaryId(), text: 'hi' },
            at: 'end',
          },
        },
      );
      await until(() => expect(view.text()).toBe('m2 m3 m4 m5 m6 m7 sending ^'));
      answer();
      await sending;
      await until(() => expect(view.text()).toBe('m2 m3 m4 m5 m6 m7 m8 ^'));
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(view.text()).toBe('m2 m3 m4 m5 m6 m7 m8 ^');
      const lines = (from: number) => log.slice(from).filter((entry) => entry.outcome !== 'cache');
      expect(lines(before).map(lineOf)).toEqual(['mutation sendMessage (call)']);
      // The request log says why each page was left alone.
      expect(log[before]!.skipped).toEqual(
        _name === 'Graphcache'
          ? undefined
          : [null, 'm6', 'm4'].map((cursor) => ({
              operation: 'Chat_feedPagesQuery',
              variables: { id: 'c1', before: cursor },
              rule: 'appended at the end of a { previous } feed',
            })),
      );
      // A message from elsewhere: the event names its type, and the pages are asked again from the
      // end, each with its parameter; the chain then follows the parameters page one gives now.
      const heard = log.length;
      list.push({ id: 'm9', text: 'from elsewhere' });
      push(list.at(-1)!);
      await until(() => expect(view.text()).toBe('m4 m5 m6 m7 m8 m9 ^'));
      const event = lines(heard);
      expect(
        event
          .slice(0, 3)
          .map((entry) => [
            lineOf(entry).replace(/ after \d+$/, ''),
            (entry.variables as { before: string | null }).before,
          ]),
      ).toEqual(
        [null, 'm6', 'm4'].map((cursor) => [
          'page Chat_feedPagesQuery (subscription: Chat_messageAddedSubscription)',
          cursor,
        ]),
      );
      expect(event.every((entry) => entry.operation === 'Chat_feedPagesQuery')).toBe(true);
      // Refreshed: page one again with its own parameter, then outward with the parameters the
      // refreshed pages give, as many pages as were loaded; never `last: n` from the oldest cursor.
      await new Promise((resolve) => setTimeout(resolve, 50));
      const refreshed = log.length;
      list.splice(
        list.findIndex((message) => message.id === 'm5'),
        1,
      );
      await refetchOf(feed);
      await until(() => expect(view.text()).toBe('m3 m4 m6 m7 m8 m9 ^'));
      expect(
        lines(refreshed).map((entry) => [
          lineOf(entry).replace(/ after \d+$/, ''),
          (entry.variables as { before: string | null }).before,
        ]),
      ).toEqual([null, 'm8', 'm6'].map((cursor) => ['page Chat_feedPagesQuery (refetch)', cursor]));
      log.stop();
    });
  });
}
