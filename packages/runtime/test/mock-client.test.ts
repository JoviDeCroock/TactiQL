/**
 * `mockClient()` answering operations by reading their documents over a fixture, at the
 * level of urql: what is in the data (exactly what the document selects), what fails, and
 * how. The screens on top of it, in React and Preact, are in `mock-client-views.ts`.
 */
import { gql, type Client, type OperationResult } from '@urql/core';
import { normalizedCache as graphcacheExchange } from '../src/graphcache.ts';
import { pipe, subscribe } from 'wonka';
import { describe, expect, it } from 'vitest';
import { SchemaModel, generateGraphcacheModule, schemaTable } from '../../compiler/src/index.ts';
import { connect, type CompiledDefinition } from '../src/client.ts';
import { mockClientOf, networkError, type SchemaTable } from '../src/testing.ts';
import { until } from './scenarios.ts';

export const SDL = `
  scalar DateTime
  interface Event { id: ID! at: DateTime }
  type Opened implements Event { id: ID! at: DateTime title: String }
  type Closed implements Event { id: ID! at: DateTime reason: String! }
  union Actor = User | Bot
  type Bot { id: ID! model: String }
  type PageInfo { hasNextPage: Boolean! endCursor: String }
  type DraftEdge { node: Draft! }
  type DraftConnection { edges: [DraftEdge!]! pageInfo: PageInfo! }
  type Draft { id: ID! reply: String status: String }
  type Project { id: ID! name: String! description: String drafts(first: Int, after: String): DraftConnection! events: [Event!]! actors: [Actor!]! owner: User }
  type User { id: ID! name: String email: String project(id: ID!): Project }
  type Query { viewer: User node(id: ID!): Event }
  type Mutation { approveDraft(draftId: ID!): Draft }
  type Subscription { draftChanged(projectId: ID!): Draft! }
`;
export const table = schemaTable(SchemaModel.fromSDL(SDL)) as SchemaTable;

const screen = gql`query ProjectScreenQuery($id: ID!, $details: Boolean!) {
  viewer { __typename id project_a1: project(id: $id) { __typename id name description @include(if: $details)
    drafts_b2: drafts(first: 2, after: null) { __typename edges { __typename node { __typename id reply } } pageInfo { __typename hasNextPage endCursor } }
    events { __typename id ... on Event { at } ... on Opened { title } ... on Closed { reason } }
    ...Actors } } }
  fragment Actors on Project { actors { __typename ... on User { id name } ... on Bot { id model } } }`;
const pages = gql`query ProjectScreen_feedPagesQuery($id: ID!, $after: String) {
  viewer { __typename id project_a1: project(id: $id) { __typename id
    drafts_c3: drafts(first: 2, after: $after) { __typename edges { __typename node { __typename id reply } } pageInfo { __typename hasNextPage endCursor } } } } }`;
const approve = gql`mutation DraftRow_approveDraftMutation($draftId: ID!) { approveDraft(draftId: $draftId) { __typename id status } }`;

const drafts = ['d1', 'd2', 'd3'].map((id) => ({ id, reply: `reply ${id}`, status: 'PENDING' }));
const page = (first: number, after: string | null) => {
  const start = after ? drafts.findIndex((draft) => draft.id === after) + 1 : 0;
  const slice = drafts.slice(start, start + first);
  return {
    edges: slice.map((node) => ({ node })),
    pageInfo: { hasNextPage: start + first < drafts.length, endCursor: slice.at(-1)?.id ?? null },
  };
};
const at = new Date('2026-01-01T00:00:00Z');
const project = (id: string) => ({
  id,
  name: 'tactiql',
  description: 'A client',
  drafts: ({ first, after }: { first: number; after: string | null }) => page(first, after),
  events: [
    { __typename: 'Opened', id: 'e1', at, title: 'It broke' },
    { __typename: 'Closed', id: 'e2', at, reason: 'fixed' },
  ],
  actors: [
    { __typename: 'User', id: 'u2', name: 'Ada', email: 'ada@example.com' },
    { __typename: 'Bot', id: 'b1', model: 'x' },
  ],
});
const fixture = {
  query: {
    viewer: {
      id: 'u1',
      name: 'Viewer',
      email: 'never@selected.example', // the screen's operation does not select it
      project: ({ id }: { id: string }) => (id === 'p1' ? project(id) : null),
    },
  },
  mutation: {
    approveDraft: ({ draftId }: { draftId: string }) => ({ id: draftId, status: 'POSTED', reply: 'not selected' }),
  },
};

const run = (client: Client, query: ReturnType<typeof gql>, variables: Record<string, unknown>) =>
  client.query<any>(query, variables).toPromise();

describe('mockClient', () => {
  it('answers exactly what the document selects: aliases, @include, fragments, type conditions, lists, custom scalars', async () => {
    const client = mockClientOf(table, fixture);
    const { data, error } = await run(client, screen, { id: 'p1', details: false });
    expect(error).toBeUndefined();
    expect(data).toEqual({
      viewer: {
        __typename: 'User',
        id: 'u1',
        project_a1: {
          __typename: 'Project',
          id: 'p1',
          name: 'tactiql',
          drafts_b2: {
            __typename: 'DraftConnection',
            edges: [
              { __typename: 'DraftEdge', node: { __typename: 'Draft', id: 'd1', reply: 'reply d1' } },
              { __typename: 'DraftEdge', node: { __typename: 'Draft', id: 'd2', reply: 'reply d2' } },
            ],
            pageInfo: { __typename: 'PageInfo', hasNextPage: true, endCursor: 'd2' },
          },
          events: [
            { __typename: 'Opened', id: 'e1', at, title: 'It broke' },
            { __typename: 'Closed', id: 'e2', at, reason: 'fixed' },
          ],
          actors: [
            { __typename: 'User', id: 'u2', name: 'Ada' },
            { __typename: 'Bot', id: 'b1', model: 'x' },
          ],
        },
      },
    });
    // In the fixture, not selected: not in the data. A read of it fails as against a server.
    expect('email' in data.viewer).toBe(false);
    expect('email' in data.viewer.project_a1.actors[0]).toBe(false);
    expect('description' in data.viewer.project_a1).toBe(false);
    const detailed = await run(client, screen, { id: 'p1', details: true });
    expect(detailed.data.viewer.project_a1.description).toBe('A client');
  });

  it('calls a field function with the arguments each request sends: page two from the same function', async () => {
    const client = mockClientOf(table, fixture);
    const one = await run(client, screen, { id: 'p1', details: false });
    const two = await run(client, pages, { id: 'p1', after: one.data.viewer.project_a1.drafts_b2.pageInfo.endCursor });
    expect(two.data.viewer.project_a1.drafts_c3.edges.map((edge: { node: { id: string } }) => edge.node.id)).toEqual([
      'd3',
    ]);
    const other = await run(client, screen, { id: 'p2', details: false });
    expect(other.data.viewer.project_a1).toBeNull();
  });

  it('passes a field function the arguments a server would: schema defaults for what is omitted, input objects with their defaults', async () => {
    const sdl = `
      input Range { from: Int = 0 to: Int }
      enum Order { NEWEST OLDEST }
      type Query { greeting(name: String = "Ada", order: Order = NEWEST, range: Range = { to: 5 }, tags: [String] = "all"): String! }`;
    const source = `query Greeting($name: String, $range: Range, $order: Order = OLDEST) {
      omitted: greeting
      unset: greeting(name: $name, range: $range)
      ordered: greeting(order: $order)
      given: greeting(name: null, range: { to: 9 }, tags: "mine")
    }`;
    const greeting = (args: Record<string, unknown>) => JSON.stringify(args);
    const { buildSchema, graphql } = await import('graphql');
    const server = await graphql({ schema: buildSchema(sdl), source, rootValue: { greeting } });
    expect(server.errors).toBeUndefined();
    expect(JSON.parse((server.data as Record<string, string>).omitted!)).toEqual({
      name: 'Ada',
      order: 'NEWEST',
      range: { from: 0, to: 5 },
      tags: ['all'],
    });
    const client = mockClientOf(schemaTable(SchemaModel.fromSDL(sdl)) as SchemaTable, { query: { greeting } });
    const result = await run(client, gql(source), {});
    expect(result.error).toBeUndefined();
    // The same arguments; the order of their keys is the server's own business.
    const parsed = (data: Record<string, string>) =>
      Object.fromEntries(Object.entries(data).map(([key, value]) => [key, JSON.parse(value)]));
    expect(parsed(result.data)).toEqual(parsed(server.data as Record<string, string>));
    // A variable given an input object gets the input's defaults too.
    const given = await run(client, gql(source), { name: 'Grace', range: { to: 1 } });
    expect(JSON.parse(given.data.unset)).toEqual({
      name: 'Grace',
      order: 'NEWEST',
      range: { from: 0, to: 1 },
      tags: ['all'],
    });
  });

  it('names the operation, the path and the field a fixture lacks, at its first use, and fails the request with it', async () => {
    const said: string[] = [];
    const client = mockClientOf(
      table,
      { query: { viewer: { id: 'u1', project: { id: 'p1', name: 'x' } } } },
      { onFixtureError: (error) => said.push(error.message) },
    );
    const { data, error } = await run(client, screen, { id: 'p1', details: false });
    expect(data).toBeNull();
    const message =
      // By field names, as the code reads them: not the response keys of the compiled document.
      'tactiql: the fixture for ProjectScreenQuery has no `viewer.project.drafts` (Project.drafts), which the operation selects. ' +
      "Add drafts to the Project at viewer.project, or run `npx --no -- tactiql print --fixture <Screen>`, which prints a fixture with every field the screen's queries select.";
    expect(error!.graphQLErrors[0]!.message).toBe(message);
    // Said once, as the request was answered (by default thrown: the test run fails, naming it).
    expect(said).toEqual([message]);
    await run(client, screen, { id: 'p1', details: false });
    expect(said).toEqual([message]);
  });

  it('names a field an item of a list lacks by its position, also in a part that comes later', async () => {
    const said: string[] = [];
    const owned = { ...project('p1'), actors: [{ __typename: 'User', id: 'u2' }] };
    const client = mockClientOf(
      table,
      { query: { viewer: { id: 'u1', project: () => owned } } },
      { onFixtureError: (error) => said.push(error.message) },
    );
    const later = gql`query LaterActorsQuery($id: ID!) { viewer { __typename id project(id: $id) { __typename id name ... @defer(label: "actors") { actors { __typename ... on User { id name } ... on Bot { id model } } } } } }`;
    const results: OperationResult[] = [];
    const { unsubscribe } = pipe(
      client.query(later, { id: 'p1' }),
      subscribe((result: OperationResult) => void results.push(result)),
    );
    try {
      await until(() => expect(said).toHaveLength(1));
      expect(said[0]).toMatch(
        /^tactiql: the fixture for LaterActorsQuery has no `viewer\.project\.actors\[0\]\.name` \(User\.name\)/,
      );
      // The first part came, with the name of the project; the error is said all the same.
      expect(results[0]?.data?.viewer.project.name).toBe('tactiql');
    } finally {
      unsubscribe();
    }
  });

  it('keeps what the first part has of a list a later part reads too, item by item', async () => {
    const client = mockClientOf(table, fixture);
    const later = gql`query LaterDraftsQuery($id: ID!) { viewer { __typename id project(id: $id) { __typename id
      actors { __typename ... on User { id name } }
      ... @defer(label: "rest") { actors { __typename ... on User { id email } ... on Bot { id model } } } } } }`;
    const results: OperationResult[] = [];
    const { unsubscribe } = pipe(
      client.query(later, { id: 'p1' }),
      subscribe((result: OperationResult) => void results.push(result)),
    );
    try {
      await until(() => expect(results.at(-1)?.hasNext).toBe(false));
      expect(results.at(-1)!.data.viewer.project.actors).toEqual([
        { __typename: 'User', id: 'u2', name: 'Ada', email: 'ada@example.com' },
        { __typename: 'Bot', id: 'b1', model: 'x' },
      ]);
    } finally {
      unsubscribe();
    }
  });

  it('writes __typename from the schema, and needs it where the type can be several', async () => {
    // The fixture's mistakes, said here rather than failing the run (the default).
    const said = { onFixtureError: () => {} };
    const client = mockClientOf(table, { query: { node: { id: 'e1', at, title: 't' } } }, said);
    const query = gql`query EventQuery { node(id: "e1") { __typename id ... on Opened { title } } }`;
    const { error } = await run(client, query, {});
    expect(error!.graphQLErrors[0]!.message).toBe(
      "tactiql: the fixture's object at node in EventQuery is a Event, which can be Closed or Opened: give it __typename ('Closed', say).",
    );
    const typed = mockClientOf(table, { query: { node: { __typename: 'Opened', id: 'e1', title: 't' } } });
    expect((await run(typed, query, {})).data).toEqual({ node: { __typename: 'Opened', id: 'e1', title: 't' } });
    const wrong = mockClientOf(table, { query: { node: { __typename: 'User', id: 'e1' } } }, said);
    expect((await run(wrong, query, {})).error!.message).toMatch(
      /says __typename: 'User', but a Event is one of Closed, Opened/,
    );
  });

  it('turns a throwing field function into an error at its path, nulling up to the nearest nullable field', async () => {
    const failing = (field: string) =>
      mockClientOf(table, {
        query: {
          viewer: {
            id: 'u1',
            project: () => ({
              ...project('p1'),
              [field]: () => {
                throw new Error(`${field} is down`);
              },
            }),
          },
        },
      });
    // `description: String`: null where it is, the rest stays.
    const nullable = await run(failing('description'), screen, { id: 'p1', details: true });
    expect(nullable.data.viewer.project_a1.description).toBeNull();
    expect(nullable.data.viewer.project_a1.name).toBe('tactiql');
    expect(nullable.error!.graphQLErrors.map((error) => [error.path, error.message])).toEqual([
      [['viewer', 'project_a1', 'description'], 'description is down'],
    ]);
    // `name: String!` nulls the project (`project: Project`, nullable).
    const nonNull = await run(failing('name'), screen, { id: 'p1', details: false });
    expect(nonNull.data.viewer).toEqual({ __typename: 'User', id: 'u1', project_a1: null });
    // The thrown error once: not also "the fixture has null there" (QA round 7, finding 5).
    expect(nonNull.error!.graphQLErrors.map((error) => [error.path, error.message])).toEqual([
      [['viewer', 'project_a1', 'name'], 'name is down'],
    ]);
    // `reason: String!` of an item of `[Event!]!` nulls the list, which nulls the project.
    const item = mockClientOf(table, {
      query: {
        viewer: {
          id: 'u1',
          project: {
            ...project('p1'),
            events: [
              {
                __typename: 'Closed',
                id: 'e2',
                at,
                reason: () => {
                  throw new Error('no reason');
                },
              },
            ],
          },
        },
      },
    });
    const nested = await run(item, screen, { id: 'p1', details: false });
    expect(nested.data.viewer.project_a1).toBeNull();
    expect(nested.error!.graphQLErrors.map((error) => [error.path, error.message])).toEqual([
      [['viewer', 'project_a1', 'events', 0, 'reason'], 'no reason'],
    ]);
  });

  it('turns a null the fixture gives a non-null field into an error at its path, as a server does', async () => {
    // Before, the null propagated without an error: the request failed with "neither data nor errors".
    const named = mockClientOf(table, { query: { viewer: { id: 'u1', project: { ...project('p1'), name: null } } } });
    const nonNull = await run(named, screen, { id: 'p1', details: false });
    expect(nonNull.data.viewer).toEqual({ __typename: 'User', id: 'u1', project_a1: null });
    expect(nonNull.error!.graphQLErrors.map((error) => [error.path, error.message])).toEqual([
      [
        ['viewer', 'project_a1', 'name'],
        'Cannot return null for non-null field viewer.project.name (String!): the fixture has null there.',
      ],
    ]);
    // A null item of `[Event!]!`, at the item's index; one error, though it nulls the list and the project.
    const item = mockClientOf(table, {
      query: { viewer: { id: 'u1', project: { ...project('p1'), events: [null] } } },
    });
    const nested = await run(item, screen, { id: 'p1', details: false });
    expect(nested.data.viewer.project_a1).toBeNull();
    expect(nested.error!.graphQLErrors.map((error) => error.path)).toEqual([['viewer', 'project_a1', 'events', 0]]);
  });

  it('holds a request whose field function returns a promise until it settles', async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const client = mockClientOf(table, {
      query: {
        viewer: async () => {
          await held;
          return { id: 'u1', name: 'late' };
        },
      },
    });
    const results: unknown[] = [];
    const { unsubscribe } = pipe(
      client.query(gql`query Late { viewer { __typename id name } }`, {}),
      subscribe((result) => results.push(result.data)),
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(results).toEqual([]);
    release();
    await until(() => expect(results).toEqual([{ viewer: { __typename: 'User', id: 'u1', name: 'late' } }]));
    unsubscribe();
  });

  it('fails the request with mockClient.networkError(), thrown or rejected', async () => {
    for (const viewer of [
      () => {
        throw networkError('offline');
      },
      () => Promise.reject(networkError()),
    ]) {
      const client = mockClientOf(table, { query: { viewer } });
      const { data, error } = await run(client, gql`query Offline { viewer { __typename id } }`, {});
      expect(data).toBeUndefined();
      expect(error!.networkError?.message).toMatch(/offline|Failed to fetch/);
      expect(error!.graphQLErrors).toEqual([]);
    }
  });

  it('answers a mutation from the mutation root, selecting what it selects', async () => {
    const client = mockClientOf(table, fixture);
    const { data } = await client.mutation<any>(approve, { draftId: 'd1' }).toPromise();
    expect(data).toEqual({ approveDraft: { __typename: 'Draft', id: 'd1', status: 'POSTED' } });
    const none = mockClientOf(table, { query: {} });
    expect((await none.mutation(approve, { draftId: 'd1' }).toPromise()).error!.message).toMatch(
      /its fixture has no mutation: give mockClient\(\{ mutation: \{ … \} \}\)/,
    );
  });

  it('answers a subscription field that returns an async iterable, one result per event', async () => {
    const client = mockClientOf(table, {
      subscription: {
        draftChanged: async function* ({ projectId }: { projectId: string }) {
          yield { id: `${projectId}-1`, status: 'PENDING', reply: 'x' };
          yield { id: `${projectId}-2`, status: 'POSTED' };
        },
      },
    });
    const events: unknown[] = [];
    await new Promise<void>((done) => {
      pipe(
        client.subscription(
          gql`subscription Drafts($p: ID!) { draftChanged(projectId: $p) { __typename id status } }`,
          { p: 'p1' },
        ),
        subscribe((result) => {
          events.push(result.data);
          if (events.length === 2) done();
        }),
      );
    });
    expect(events).toEqual([
      { draftChanged: { __typename: 'Draft', id: 'p1-1', status: 'PENDING' } },
      { draftChanged: { __typename: 'Draft', id: 'p1-2', status: 'POSTED' } },
    ]);
  });

  it("answers an event that is a function of the subscription's arguments, as `tactiql print --fixture` prints one (testing.md)", async () => {
    const client = mockClientOf(table, {
      subscription: {
        draftChanged: async function* () {
          yield ({ projectId }: { projectId: string }) => ({ id: `${projectId}-1`, status: 'PENDING' });
        },
      },
    });
    const { data } = await client
      .subscription<any>(gql`subscription Drafts($p: ID!) { draftChanged(projectId: $p) { __typename id status } }`, {
        p: 'p7',
      })
      .toPromise();
    expect(data).toEqual({ draftChanged: { __typename: 'Draft', id: 'p7-1', status: 'PENDING' } });
  });

  it('ends a subscription when its events end, or with an error, as urql ends a stream: toPromise() and for await finish', async () => {
    const document =
      'subscription Drafts($projectId: ID!) { draftChanged(projectId: $projectId) { __typename id status } }';
    const artifact = { kind: 'subscription' as const, name: 'Drafts', id: 'Drafts', document, typenames: ['Draft'] };
    const ending = mockClientOf(table, {
      subscription: {
        draftChanged: async function* ({ projectId }: { projectId: string }) {
          yield { id: `${projectId}-1`, status: 'PENDING' };
          yield { id: `${projectId}-2`, status: 'POSTED' };
        },
      },
    });
    const events: unknown[] = [];
    const subscribe = connect(ending).subscription as unknown as (
      artifact: unknown,
      field: string,
      variables: object,
    ) => AsyncIterable<{ id: string }>;
    for await (const event of subscribe(artifact, 'draftChanged', { projectId: 'p1' })) events.push(event.id);
    expect(events).toEqual(['p1-1', 'p1-2']);
    expect((await ending.subscription<any>(gql(document), { projectId: 'p2' }).toPromise()).data.draftChanged.id).toBe(
      'p2-2',
    );
    // One value, not an iterable: one event.
    const once = mockClientOf(table, { subscription: { draftChanged: { id: 'd1', status: 'POSTED' } } });
    expect((await once.subscription<any>(gql(document), { projectId: 'p1' }).toPromise()).data.draftChanged.id).toBe(
      'd1',
    );
    const failing = mockClientOf(table, {
      subscription: {
        draftChanged: () => {
          throw new Error('subscription unavailable');
        },
      },
    });
    const failed = await failing.subscription(gql(document), { projectId: 'p1' }).toPromise();
    expect(failed.error!.graphQLErrors.map(({ message, path }) => ({ message, path }))).toEqual([
      { message: 'subscription unavailable', path: ['draftChanged'] },
    ]);
  });

  it("closes a subscription field's iterator when the subscription ends, also while it waits for an event", async () => {
    let release!: (step: IteratorResult<Record<string, string>>) => void;
    const waiting = new Promise<IteratorResult<Record<string, string>>>((resolve) => (release = resolve));
    const asked: string[] = [];
    const events: AsyncIterable<Record<string, string>> = {
      [Symbol.asyncIterator]: () => ({
        next: () => (asked.push('next'), waiting),
        return: async () => {
          asked.push('return');
          release({ done: true, value: undefined });
          return { done: true, value: undefined };
        },
      }),
    };
    const client = mockClientOf(table, { subscription: { draftChanged: () => events } });
    const results: unknown[] = [];
    const { unsubscribe } = pipe(
      client.subscription(gql`subscription Drafts { draftChanged(projectId: "p1") { __typename id } }`, {}),
      subscribe((result) => results.push(result)),
    );
    await until(() => expect(asked).toEqual(['next']));
    unsubscribe();
    await until(() => expect(asked).toEqual(['next', 'return']));
    expect(results).toEqual([]);
  });

  it('turns a throwing subscription field into an error at its path, before its first event or after one; networkError() fails it', async () => {
    const subscription = gql`subscription Drafts { changed: draftChanged(projectId: "p1") { __typename id } }`;
    const first = (fixture: Parameters<typeof mockClientOf>[1]) =>
      new Promise<OperationResult[]>((done) => {
        const results: OperationResult[] = [];
        pipe(
          mockClientOf(table, fixture).subscription(subscription, {}),
          subscribe((result) => {
            results.push(result);
            if (result.error) done(results);
          }),
        );
      });
    const errorOf = (result: OperationResult) => ({
      graphQL: result.error!.graphQLErrors.map(({ message, path }) => ({ message, path })),
      network: result.error!.networkError?.message,
    });
    const before = await first({
      subscription: {
        draftChanged: () => {
          throw new Error('subscription unavailable');
        },
      },
    });
    expect(before.map(errorOf)).toEqual([
      { graphQL: [{ message: 'subscription unavailable', path: ['changed'] }], network: undefined },
    ]);
    const after = await first({
      subscription: {
        draftChanged: async function* () {
          yield { id: 'd1' };
          throw new Error('the stream broke');
        },
      },
    });
    expect(after[0]!.data).toEqual({ changed: { __typename: 'Draft', id: 'd1' } });
    expect(after.slice(1).map(errorOf)).toEqual([
      { graphQL: [{ message: 'the stream broke', path: ['changed'] }], network: undefined },
    ]);
    const network = await first({
      subscription: {
        draftChanged: () => {
          throw networkError('offline');
        },
      },
    });
    expect(network.map(errorOf)).toEqual([{ graphQL: [], network: 'offline' }]);
  });

  it('says tests need a development build when the documents were stripped', async () => {
    const client = mockClientOf(table, fixture);
    const stripped = { kind: 'Document', definitions: [], documentId: 'abc' } as never;
    // urql's development build rejects a document without text: a stripped build runs in production.
    const env = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    let error;
    try {
      ({ error } = await client.query(stripped, {}).toPromise());
    } finally {
      process.env.NODE_ENV = env;
    }
    expect(error!.message).toMatch(
      /this build stripped the documents \(persisted\.stripDocuments\): tests need a development build/,
    );
  });

  it('runs behind Graphcache with the generated options, and connect(client)', async () => {
    const code = generateGraphcacheModule(SchemaModel.fromSDL(SDL), { keyFields: ['id'], schema: false });
    const { stripTypeScriptTypes } = await import('node:module');
    const options = (
      await import(`data:text/javascript;base64,${Buffer.from(stripTypeScriptTypes(code)).toString('base64')}`)
    ).graphcache;
    const client = mockClientOf(table, fixture, { exchanges: [graphcacheExchange(options)] });
    const first = await run(client, screen, { id: 'p1', details: false });
    expect(first.data.viewer.project_a1.name).toBe('tactiql');
    const approved = await client.mutation<any>(approve, { draftId: 'd1' }).toPromise();
    expect(approved.data.approveDraft.status).toBe('POSTED');
    // The mutation's result went through Graphcache: the draft is POSTED wherever it is read.
    const status = gql`query Status($id: ID!) { viewer { __typename id project_a1: project(id: $id) { __typename id drafts_b2: drafts(first: 2, after: null) { __typename edges { __typename node { __typename id status } } } } } }`;
    const fresh = mockClientOf(table, fixture, { exchanges: [graphcacheExchange(options)] });
    await run(fresh, status, { id: 'p1' });
    await fresh.mutation(approve, { draftId: 'd1' }).toPromise();
    const cached = await fresh.query<any>(status, { id: 'p1' }, { requestPolicy: 'cache-only' }).toPromise();
    expect(cached.data.viewer.project_a1.drafts_b2.edges[0].node).toEqual({
      __typename: 'Draft',
      id: 'd1',
      status: 'POSTED',
    });
    // connect(): an operation of a definition, through the same client.
    const api = connect(client);
    const definition: CompiledDefinition = {
      artifact: {
        kind: 'query',
        name: 'ViewerName',
        id: 'viewer-name',
        document: 'query ViewerName { viewer { __typename id name } }',
        typenames: ['User'],
      },
      arity: 0,
      variables: () => [{}, undefined],
      read: (data) => (data as { viewer: unknown }).viewer,
    };
    const viewer = await api.fetch(definition as never);
    expect(viewer).toEqual({ __typename: 'User', id: 'u1', name: 'Viewer' });
  });

  it('updates an object behind Graphcache whose key is an empty string, 0 or false, and only that one', async () => {
    const model = SchemaModel.fromSDL(`
      type Widget { slug: String! text: String! }
      type Counter { number: Int! text: String! }
      type Flag { on: Boolean! text: String! }
      type Query { widgets: [Widget!]! counters: [Counter!]! flags: [Flag!]! }
      type Mutation { renameWidget(slug: String!): Widget! renameCounter(number: Int!): Counter! renameFlag(on: Boolean!): Flag! }
    `);
    const code = generateGraphcacheModule(model, { keyFields: ['slug', 'number', 'on'], schema: false });
    const { stripTypeScriptTypes } = await import('node:module');
    const options = (
      await import(`data:text/javascript;base64,${Buffer.from(stripTypeScriptTypes(code)).toString('base64')}`)
    ).graphcache;
    const client = mockClientOf(
      schemaTable(model) as SchemaTable,
      {
        query: {
          widgets: [
            { slug: '', text: 'old' },
            { slug: 'other', text: 'old' },
          ],
          counters: [
            { number: 0, text: 'old' },
            { number: 1, text: 'old' },
          ],
          flags: [
            { on: false, text: 'old' },
            { on: true, text: 'old' },
          ],
        },
        mutation: {
          renameWidget: ({ slug }: { slug: string }) => ({ slug, text: 'new' }),
          renameCounter: ({ number }: { number: number }) => ({ number, text: 'new' }),
          renameFlag: ({ on }: { on: boolean }) => ({ on, text: 'new' }),
        },
      },
      { exchanges: [graphcacheExchange(options)] },
    );
    const all = gql`query All { widgets { __typename slug text } counters { __typename number text } flags { __typename on text } }`;
    const texts = (data: Record<string, { text: string }[]>) =>
      Object.values(data).map((list) => list.map((item) => item.text).join(' '));
    expect(texts((await run(client, all, {})).data)).toEqual(['old old', 'old old', 'old old']);
    await client
      .mutation(
        gql`mutation { renameWidget(slug: "") { __typename slug text } renameCounter(number: 0) { __typename number text } renameFlag(on: false) { __typename on text } }`,
        {},
      )
      .toPromise();
    const cached = await client.query<any>(all, {}, { requestPolicy: 'cache-only' }).toPromise();
    expect(texts(cached.data)).toEqual(['new old', 'new old', 'new old']);
  });

  it('answers a definition run live (api.live) and a mutation of connect(client), the fixture written by field names', async () => {
    const { connect: connectLive } = await import('../src/signals.ts');
    const { effect } = await import('@preact/signals-core');
    const sent: string[] = [];
    const api = connectLive(
      mockClientOf(table, {
        query: { viewer: { id: 'u1', project: ({ id }: { id: string }) => ({ id, name: `project ${id}` }) } },
        mutation: {
          approveDraft: ({ draftId }: { draftId: string }) => (sent.push(draftId), { id: draftId, status: 'POSTED' }),
        },
      }),
    );
    // As the compiler writes a definition: response keys in the document, read back by the compiled callback.
    const projectName: CompiledDefinition = {
      artifact: {
        kind: 'query',
        name: 'ProjectName',
        id: 'ProjectName',
        document:
          'query ProjectName($id: ID!) { viewer { __typename id project_a1: project(id: $id) { __typename id name } } }',
        typenames: ['Project', 'User'],
      },
      arity: 1,
      variables: (id) => [{ id }, id],
      read: (data) => (data as { viewer: { project_a1: { name: string } } }).viewer.project_a1.name,
    };
    const live = api.live(projectName as unknown, 'p7');
    const seen: unknown[] = [];
    const stop = effect(() => void seen.push(live.data.value));
    await until(() => expect(seen.at(-1)).toBe('project p7'));
    stop();
    const artifact = {
      kind: 'mutation',
      name: 'Approve',
      id: 'Approve',
      document: approve.loc!.source.body,
      typenames: ['Draft'],
    };
    expect(await api.mutation(artifact as never, 'approveDraft', { draftId: 'd9' })).toEqual({
      __typename: 'Draft',
      id: 'd9',
      status: 'POSTED',
    });
    expect(sent).toEqual(['d9']);
  });
});
