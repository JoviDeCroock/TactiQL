/**
 * Graphcache on an author of GitHub's shape: `Issue.author` is an `Actor`, an interface without
 * `id`, and this issue's author is a Bot. The compiler's document selects the key of each type
 * an `Actor` can be (`... on Node { id }`), so Graphcache stores the Bot as `Bot:b1`, and another
 * query that leads to it reads it from the cache. The document as it was printed before (`id`
 * only in the `... on User` the code narrowed to) has no key for a Bot: Graphcache warns
 * "Invalid key" and keeps it inside the issue, where nothing else finds it.
 */
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { stripTypeScriptTypes } from 'node:module';
import { fileURLToPath } from 'node:url';
import { Client, fetchExchange, gql } from '@urql/core';
import { buildSchema, graphql } from 'graphql';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import { Compiler, generateGraphcacheModule, resolveConfig, SchemaModel } from '../../compiler/src/index.ts';

const SDL = `
interface Node { id: ID! }
interface Actor { login: String! }
type User implements Node & Actor { id: ID! login: String! name: String }
type Bot implements Node & Actor { id: ID! login: String! }
type Organization implements Node & Actor { id: ID! login: String! }
type Issue implements Node { id: ID! title: String! author: Actor }
type Repository implements Node { id: ID! issue(number: Int!): Issue }
type Query { node(id: ID!): Node repository(owner: String!, name: String!): Repository }
`;

const component = `import { startQuery } from './graphql';

export function IssueAuthor({ owner, name }: { owner: string; name: string }) {
  const issue = startQuery().repository({ owner, name })?.issue({ number: 1 });
  const author = issue?.author;
  return <p>{issue?.title} by {author?.login}{author?.__typename === 'User' ? \` (\${author.name})\` : null}</p>;
}
`;

const bot = { __typename: 'Bot', id: 'b1', login: 'dependabot' };
const executable = buildSchema(SDL);
const rootValue = {
  repository: () => ({ id: 'r1', issue: () => ({ id: 'i1', title: 'Bump urql', author: bot }) }),
  node: ({ id }: { id: string }) => (id === bot.id ? bot : null),
};

/** Seconds alone on a quiet machine: a compiler's cold start on one module. */
const COLD_START = compileLimit(5);

let root: string;
let document: string;
beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), 'tactiql-actor-keys-'));
  mkdirSync(join(root, 'src'));
  copyFileSync(
    join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'compiler', 'test', 'fixtures', 'app', 'tsconfig.json'),
    join(root, 'tsconfig.json'),
  );
  writeFileSync(join(root, 'schema.graphql'), SDL);
  writeFileSync(join(root, 'src', 'IssueAuthor.tsx'), component);
  const compiler = await Compiler.create(resolveConfig({ root, schema: 'schema.graphql', backend: 'typescript' }));
  try {
    document = compiler.transform(join(root, 'src', 'IssueAuthor.tsx'))!.operations[0]!.document;
  } finally {
    compiler.close();
  }
}, COLD_START);
afterAll(() => rmSync(root, { recursive: true, force: true }));

/** The keys under `author` as they were printed before: only in the fragment the code narrowed to. */
const before = () => document.replace(/\n( *)\.\.\. on Node \{\n\1 {2}__typename\n\1 {2}id\n\1\}/, '');

/** Runs the issue's query, then reads the Bot by its id from the cache alone; what Graphcache warned. */
async function run(source: string) {
  vi.resetModules();
  const { normalizedCache: cacheExchange } = await import('../src/graphcache.ts');
  const code = generateGraphcacheModule(SchemaModel.fromSDL(SDL), { keyFields: ['id'], schema: false });
  const { graphcache } = await import(
    `data:text/javascript;base64,${Buffer.from(stripTypeScriptTypes(code)).toString('base64')}`
  );
  const client = new Client({
    url: 'http://localhost/graphql',
    preferGetMethod: false,
    exchanges: [
      cacheExchange({
        ...graphcache,
        resolvers: { Query: { node: (_: unknown, args: { id: string }) => ({ __typename: 'Bot', id: args.id }) } },
      }),
      fetchExchange,
    ],
    fetch: async (_url, init) => {
      const { query, variables } = JSON.parse(String(init!.body));
      return Response.json(await graphql({ schema: executable, source: query, variableValues: variables, rootValue }));
    },
  });
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    const issue = await client.query(gql(source), { owner: 'urql-graphql', name: 'urql' }).toPromise();
    const byId = await client
      .query(
        gql`query BotById { node(id: "b1") { __typename id ... on Actor { login } } }`,
        {},
        { requestPolicy: 'cache-only' },
      )
      .toPromise();
    const invalidKey = warn.mock.calls.map((call) => String(call[0])).filter((message) => /Invalid key/.test(message));
    return { issue: issue.data, byId: byId.data, invalidKey };
  } finally {
    warn.mockRestore();
  }
}

describe('Graphcache and an interface without id (GitHub: an issue whose author is a Bot)', () => {
  it('the document selects the key of every type the author can be', () => {
    expect(document).toContain(
      '    author {\n        __typename\n        login\n        ... on Node {\n          __typename\n          id\n        }\n        ... on User {',
    );
    expect(before()).not.toContain('... on Node');
  });

  it('stores the Bot by its key: another query that leads to it reads it from the cache', async () => {
    const { issue, byId, invalidKey } = await run(document);
    expect(invalidKey).toEqual([]);
    expect(JSON.stringify(issue)).toContain('"author":{"__typename":"Bot","login":"dependabot","id":"b1"}');
    expect(byId).toEqual({ node: { __typename: 'Bot', id: 'b1', login: 'dependabot' } });
  });

  it('without the key (as printed before), Graphcache says so and the Bot is found nowhere else', async () => {
    const { byId, invalidKey } = await run(before());
    expect(invalidKey).toHaveLength(1);
    expect(invalidKey[0]).toContain('at `Issue:i1.author` has a selection set, but no key could be generated');
    expect(byId).toBeNull();
  });
});
