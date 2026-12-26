/**
 * The generated `graphql.cache.ts` in a Graphcache client: with it, a query that narrows an
 * interface and a union is matched by the schema (no "Heuristic Fragment Matching") and the
 * keyless types are embedded (no "Invalid key" for `Usage`; Graphcache exempts `PageInfo`
 * and connections by name); without it, Graphcache warns about both.
 *
 * Graphcache prints each warning once per process, so every case loads a fresh copy of it.
 * Without `schema`, its write walks every fragment of a selection whatever the type, and
 * says "Invalid undefined" for the fields of the other types (`reason` on an `Opened`):
 * `possibleTypes` does not change that, `graphcache: 'schema'` does.
 */
import { stripTypeScriptTypes } from 'node:module';
import { Client, fetchExchange, gql } from '@urql/core';
import { buildSchema, graphql } from 'graphql';
import { describe, expect, it, vi } from 'vitest';
import { generateGraphcacheModule, SchemaModel } from '../../compiler/src/index.ts';

const SDL = `
  interface Event { id: ID! at: String }
  type Opened implements Event { id: ID! at: String title: String }
  type Closed implements Event { id: ID! at: String reason: String }
  type User { id: ID! name: String }
  type Bot { id: ID! model: String }
  union Actor = User | Bot
  type PageInfo { hasNextPage: Boolean! }
  type Usage { drafts: Int! }
  type Project { id: ID! name: String events: [Event!]! actors: [Actor!]! page: PageInfo usage: Usage! }
  type Query { project(id: ID!): Project }
`;

const project = {
  id: 'p1',
  name: 'tactiql',
  page: { hasNextPage: false },
  usage: { drafts: 3 },
  events: [
    { __typename: 'Opened', id: 'e1', at: 'now', title: 'It broke' },
    { __typename: 'Closed', id: 'e2', at: 'later', reason: 'fixed' },
  ],
  actors: [
    { __typename: 'User', id: 'u1', name: 'Ada' },
    { __typename: 'Bot', id: 'b1', model: 'x' },
  ],
};
const executable = buildSchema(SDL);
const root = { project: () => project };

// As tactiql writes documents: `__typename` everywhere, a type condition per narrowed type.
const query = gql`
  query ProjectQuery($id: ID!) {
    project(id: $id) { __typename id name page { __typename hasNextPage } usage { __typename drafts }
      events { __typename id ... on Event { at } ... on Opened { title } ... on Closed { reason } }
      actors { __typename ... on User { id name } ... on Bot { id model } } }
  }
`;

async function generated(schema = false): Promise<Record<string, unknown>> {
  const code = generateGraphcacheModule(SchemaModel.fromSDL(SDL), { keyFields: ['id'], schema });
  return (await import(`data:text/javascript;base64,${Buffer.from(stripTypeScriptTypes(code)).toString('base64')}`))
    .graphcache;
}

async function client(options: Record<string, unknown>): Promise<Client> {
  vi.resetModules();
  const { normalizedCache: cacheExchange } = await import('../src/graphcache.ts');
  return new Client({
    url: 'http://localhost/graphql',
    preferGetMethod: false,
    exchanges: [cacheExchange(options), fetchExchange],
    fetch: async (_url, init) => {
      const { query: source, variables } = JSON.parse(String(init!.body));
      const result = await graphql({ schema: executable, source, variableValues: variables, rootValue: root });
      return new Response(JSON.stringify(result), { headers: { 'content-type': 'application/json' } });
    },
  });
}

/** What Graphcache warned while the query ran over the network and again from the cache. */
async function run(options: Record<string, unknown>) {
  const urql = await client(options);
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    const first = await urql.query(query, { id: 'p1' }).toPromise();
    const cached = await urql.query(query, { id: 'p1' }, { requestPolicy: 'cache-only' }).toPromise();
    const messages = warn.mock.calls.map((call) => String(call[0]));
    const kinds = (pattern: RegExp) => messages.filter((message) => pattern.test(message));
    return {
      data: cached.data,
      network: first.data,
      heuristic: kinds(/Heuristic Fragment Matching/),
      key: kinds(/Invalid key/),
      undefinedFields: kinds(/Invalid undefined/)
        .map((message) => /field at `(\w+)`/.exec(message)![1])
        .sort(),
    };
  } finally {
    warn.mockRestore();
  }
}

/** The fields each narrowed type does not have, which a write without the schema still walks. */
const otherTypesFields = ['model', 'name', 'reason', 'title'];

describe('Graphcache with the generated options', () => {
  it('matches fragments by possibleTypes and embeds keyless types: no heuristic, no invalid key warning', async () => {
    const { data, network, heuristic, key, undefinedFields } = await run({ ...(await generated()) });
    expect(heuristic).toEqual([]);
    expect(key).toEqual([]);
    expect(undefinedFields).toEqual(otherTypesFields);
    expect(data).toEqual(network);
    expect(
      data.project.events.map((event: { title?: string; reason?: string }) => event.title ?? event.reason),
    ).toEqual(['It broke', 'fixed']);
    expect(data.project.actors.map((actor: { name?: string; model?: string }) => actor.name ?? actor.model)).toEqual([
      'Ada',
      'x',
    ]);
  });

  it("prints no warning at all with graphcache: 'schema'", async () => {
    const { data, network, heuristic, key, undefinedFields } = await run({ ...(await generated(true)) });
    expect([...heuristic, ...key, ...undefinedFields]).toEqual([]);
    expect(data).toEqual(network);
  });

  it('prints heuristic matching and invalid key warnings without them', async () => {
    const { heuristic, key } = await run({});
    expect(heuristic.length).toBeGreaterThan(0);
    expect(key.length).toBeGreaterThan(0);
  });

  it("keeps the user's own keys after the spread", async () => {
    const options = await generated();
    const { key, heuristic } = await run({ ...options, keys: { ...(options.keys as object), Project: () => 'mine' } });
    expect([...heuristic, ...key]).toEqual([]);
  });
});
