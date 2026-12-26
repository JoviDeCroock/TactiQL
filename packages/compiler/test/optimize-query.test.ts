import { buildSchema, executeSync, parse, print, validate } from 'graphql';
import { expect, it } from 'vitest';
import { resolveConfig } from '../src/index.ts';
import { shorterQuery } from '../src/link/optimize-query.ts';

const schema = buildSchema(`
  directive @custom on QUERY
  directive @defer on FRAGMENT_SPREAD
  type Query { viewer: User, other: User, node: Node }
  interface Node { id: ID! }
  type User implements Node { id: ID!, name: String, avatar(size: Int!): String, friend: User, posts(where: Where, tags: [String!]): [Node!] }
  input Where { term: String, in: [Int!], or: [Where!] }
`);
const optimize = (text: string) => shorterQuery(schema, print(parse(text)));

it('combines children recursively, preserves response order and aliases and removes a covered guard only', () => {
  const text = `
    query Q($show: Boolean!) { viewer { id friend { name } ...Row } }
    fragment Row on User {
      id @include(if: $show)
      friend { id ...Face }
      name @include(if: $show)
    }
    fragment Face on User { name small: avatar(size: 1) large: avatar(size: 2) }
  `;
  const sent = optimize(text)!;
  expect(sent).toBe(
    print(
      parse(`
    query Q($show: Boolean!) { viewer {
      id friend { name id small: avatar(size: 1) large: avatar(size: 2) } name @include(if: $show)
    } }
  `),
    ),
  );
  for (const show of [true, false]) {
    const friend = { id: '2', name: 'Jo', avatar: ({ size }: { size: number }) => String(size) };
    const run = (source: string) =>
      JSON.stringify(
        executeSync({
          schema,
          document: parse(source),
          variableValues: { show },
          rootValue: { viewer: { id: '1', name: 'Sam', friend } },
        }),
      );
    expect(run(sent)).toBe(run(text));
  }
});

it.each([
  ['an object', '{term: $a}'],
  ['an object in a list in an object', '{or: [{term: $a, in: [1, 2]}, {in: []}]}'],
  [
    'an object past 80 characters, which graphql-js breaks over lines',
    `{term: $a, in: [${Array.from({ length: 40 }, (_, n) => n).join(', ')}]}`,
  ],
])('shortens a query with %s written in an argument, and leaves the argument as urql prints it', (_what, where) => {
  // As the compiler prints it (urql prints the same, see persisted-wire.test.ts): arguments on lines of their own past 80 characters.
  const long = `posts(where: ${where})`.length > 80;
  const posts = (indent: string) =>
    long ? `posts(\n${indent}  where: ${where}\n${indent})` : `posts(where: ${where})`;
  const sent = shorterQuery(
    schema,
    `query Q($a: String) {\n  viewer {\n    ${posts('    ')} {\n      id\n    }\n    ...Row\n  }\n}\n\nfragment Row on User {\n  name\n  ${posts('  ')} {\n    id\n  }\n}`,
  );
  expect(sent).toBe(`query Q($a: String) {\n  viewer {\n    ${posts('    ')} {\n      id\n    }\n    name\n  }\n}`);
});

it('keeps the last use of a variable and separate guards on objects and scalars', () => {
  const sent = optimize(`
    query Q($a: Boolean! = true, $b: Boolean!, $c: Boolean!) {
      viewer { id name @include(if: $a) friend @include(if: $a) { name } ...Row }
    }
    fragment Row on User { id @include(if: $c) name @include(if: $b) friend @include(if: $b) { id } }
  `)!;
  expect(validate(schema, parse(sent))).toEqual([]);
  expect(sent).toContain('id @include(if: $c)');
  expect(sent).toContain('name @include(if: $a)');
  expect(sent).toContain('name @include(if: $b)');
  expect(sent.match(/friend @include/g)).toHaveLength(2);
});

it('does not move children across a type condition or duplicate shared fragments', () => {
  const sent = optimize(`
    query Q { viewer { friend { id } ... on User { friend { name } } ...Row ...Key } other { ...Key } }
    fragment Row on User { friend { avatar(size: 4) } }
    fragment Key on User { id }
  `)!;
  expect(sent).toContain('fragment Key');
  expect(sent).not.toContain('fragment Row');
  expect(sent.match(/friend \{/g)).toHaveLength(3);
  expect(sent.indexOf('name')).toBeLessThan(sent.indexOf('avatar'));
});

it.each([
  'query Q { node { ...Row } }',
  'query Q { viewer { ...Row @defer } }',
  'query Q($a: Boolean!) { viewer { ...Row @include(if: $a) } }',
  'query Q @custom { viewer { ...Row } }',
  'query Q { viewer { ...Row } other { ...Row } }',
])('leaves %s alone', (query) => {
  expect(optimize(query + ' fragment Row on User { id }')).toBeUndefined();
});

it('requires a boolean opt-in', () => {
  expect(resolveConfig({ schema: 'schema.graphql' }).optimizeQueries).toBe(false);
  expect(() => resolveConfig({ schema: 'schema.graphql', optimizeQueries: 'false' as never })).toThrow(
    /optimizeQueries/,
  );
});
