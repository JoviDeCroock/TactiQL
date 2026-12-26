/** The projects of the soundness fixtures, and the server their queries run against. */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildSchema } from 'graphql';

const fixtures = join(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures');
export const app = join(fixtures, 'app');
/**
 * Fixtures only these tests read, in a project of their own with the app's schema: the
 * whole app is compiled by every CLI and whole-project test, and these need not be in it
 * (they were about two thirds of the time of a check of the app). A new fixture goes here.
 */
export const own = join(fixtures, 'soundness');
/**
 * A prototype set to one the compiler cannot tell (`Object.setPrototypeOf(x, loadPrototype())`)
 * makes a call of every method of that name in its project TACTIQL1055: that fixture is a
 * project of its own, so that the others need not avoid it.
 */
export const unknownPrototype = join(fixtures, 'unknown-prototype');
/** The project a fixture module is in: the unknown prototype's, its own, or the app. */
export const projectOf = (name: string) =>
  [unknownPrototype, own].find((project) => existsSync(join(project, 'src', 'soundness', name))) ?? app;
export const file = (name: string) => join(projectOf(name), 'src', 'soundness', name);
export const schema = buildSchema(readFileSync(join(app, 'schema.graphql'), 'utf8'));

/** The server's data: a few todos, their authors, and a viewer. */
export function rootValue() {
  const user = (n: number) => ({
    id: `u${n}`,
    name: `user ${n}`,
    avatar: ({ size }: { size: number }) => `avatar-${size}`,
    // The author of todo 1 wrote todo 1: data nested in itself, for fragments spread at several depths.
    todos: () => (n === 1 ? [todo('1')] : []),
    // Three todos of each user, page by page: a list that belongs to its user.
    todoPages: ({ first, after }: { first: number; after?: string | null }) =>
      pagesOf([`${n}1`, `${n}2`, `${n}3`], first, after),
  });
  const todo = (id: string) => ({
    id,
    text: `todo ${id}`,
    done: id === '2',
    author: user(Number(id) || 0),
    comments: ({ first }: { first?: number | null }) =>
      Array.from({ length: first ?? 2 }, (_, index) => ({
        id: `c${index}`,
        body: `comment ${index}`,
        author: user(9),
      })),
  });
  const pagesOf = (ids: string[], first: number, after: string | null | undefined) => {
    const start = after ? ids.indexOf(after) + 1 : 0;
    const edges = ids.slice(start, start + first).map((id) => ({ cursor: id, node: todo(id) }));
    return { edges, pageInfo: { hasNextPage: start + first < ids.length, endCursor: edges.at(-1)?.cursor ?? null } };
  };
  return {
    todo: ({ id }: { id: string }) => todo(id),
    node: ({ id }: { id: string }) =>
      id.startsWith('u') ? { __typename: 'User', ...user(Number(id.slice(1))) } : { __typename: 'Todo', ...todo(id) },
    search: () => [
      { __typename: 'Todo', ...todo('1') },
      { __typename: 'User', ...user(2) },
    ],
    todos: ({ limit, offset }: { limit?: number | null; offset?: number | null }) =>
      ['1', '2', '3'].slice(offset ?? 0, limit == null ? undefined : (offset ?? 0) + limit).map(todo),
    todoPages: ({ first, after }: { first: number; after?: string | null }) => pagesOf(['1', '2', '3'], first, after),
    viewer: () => user(0),
    addTodo: ({ text }: { text: string }) => ({ ...todo('9'), text }),
    deleteTodo: ({ id }: { id: string }) => id !== '',
    // A subscription's event (see `startSubscription` in suite.ts).
    todoAdded: () => todo('7'),
    tick: () => 1,
  };
}
