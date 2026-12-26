/** Where an operation's keyed lists are (`pageLists`): at any depth, and once for each path however many types lead there. */
import { buildSchema } from 'graphql';
import { expect, it } from 'vitest';
import { pageLists } from '../src/link/lists.ts';
import { SchemaModel } from '../src/index.ts';

it('finds a keyed list under ten objects', () => {
  const schema = new SchemaModel(
    buildSchema('type Query { a: Node } type Node { next: Node users: [User!]! } type User { id: ID! }'),
  );
  const depth = 10;
  const document = `{ a { ${'next { '.repeat(depth)}users { id }${' }'.repeat(depth)} } }`;
  expect(pageLists(schema, document, (type) => (type === 'User' ? ['id'] : []))).toEqual([
    ['a', ...Array.from({ length: depth }, () => 'next'), 'users'],
  ]);
});

it('walks a path once for each type, not for each way the types of the interfaces above it can combine', () => {
  const types = Array.from({ length: 12 }, (_, index) => `T${index}`);
  let walked = 0;
  const model = new SchemaModel(
    buildSchema(`type Query { a: Node } interface Node { next: Node users: [User!]! } type User { id: ID! }
${types.map((name) => `type ${name} implements Node { next: Node users: [User!]! }`).join('\n')}`),
  );
  const document = `{ a { ${'next { '.repeat(12)}users { id }${' }'.repeat(12)} } }`;
  const lists = pageLists(model, document, (type) => {
    walked++;
    return type === 'User' ? ['id'] : [];
  });
  expect(lists).toHaveLength(1);
  expect(walked).toBeLessThan(100);
});
