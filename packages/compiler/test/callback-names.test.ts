/** Two functions held in one Map or one nested object each own a fragment of their own name, however the holder is written. */
import { expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import { checkProject } from './small-project.ts';

const SDL =
  'type Query { todos(limit: Int!): [Todo!]! user: User! } type Todo { id: ID! text: String! done: Boolean! } type User { id: ID! name: String! }';

const MAPS = `import { startQuery, type Todo } from './graphql';
const A = 'a';
const B = 'b';
const asConst = new Map([[A, (t: Todo) => t.text], [B, (t: Todo) => String(t.done)]] as const);
const eachConst = new Map([[A, (t: Todo) => t.text] as const, [B, (t: Todo) => String(t.done)] as const]);
const spelled = new Map([['a-b', (t: Todo) => t.text], ['a_b', (t: Todo) => String(t.done)]]);
const mixed = new Map([['2', (t: Todo) => t.text], [B, (t: Todo) => String(t.done)]]);
export function Maps() {
  return startQuery().todos({ limit: 2 }).map((t) => [
    asConst.get(A)!(t), asConst.get(B)!(t), eachConst.get(A)!(t), eachConst.get(B)!(t),
    spelled.get('a-b')!(t), spelled.get('a_b')!(t), mixed.get('2')!(t), mixed.get(B)!(t),
  ]);
}
`;
const METHODS = `import { startQuery, type Todo, type User } from './graphql';
interface Cols { a(row: Todo): string; b(row: User): string; c(row: Todo): string }
function table(todo: Todo, user: User, options: { cols: Cols }) {
  return [options.cols.a(todo), options.cols.b(user), options.cols.c(todo)];
}
export function Methods() {
  const query = startQuery();
  const [todo] = query.todos({ limit: 1 });
  return todo && table(todo, query.user, { cols: { a(row) { return row.text; }, b(row) { return row.name; }, c: (row) => String(row.done) } });
}
`;

it(
  'names each by its key or its place',
  async () => {
    // One backend: the names are made of syntax.
    const { diagnostics, operations } = await checkProject(SDL, { 'maps.ts': MAPS, 'methods.ts': METHODS }, 'tsrs');
    expect(diagnostics.map((each) => each.message)).toEqual([]);
    // Each reads its own field: none took the fragment of another.
    const read = operations.map((each) => [
      each.name,
      ['text', 'done', 'name'].filter((field) => new RegExp(`\\b${field}\\b`).test(each.document)),
    ]);
    expect(read).toEqual([
      ['maps_MapsQuery', ['text', 'done']],
      ['methods_MethodsQuery', ['text', 'done', 'name']],
    ]);
  },
  compileLimit(3),
);
