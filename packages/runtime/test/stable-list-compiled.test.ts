/**
 * A list with `stableUnder` after a mutation, compiled, on urql's document cache: the result carries every field the list
 * shows, so that it is left alone where only a field it names changed, and asked again where another one did. What the
 * list shows counts in each of its selections (the same list read twice), and a link to a union is a link.
 */
import { rmSync } from 'node:fs';
import { Client, cacheExchange, fetchExchange } from '@urql/core';
import { buildSchema, execute, parse } from 'graphql';
import { Window } from 'happy-dom';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import { afterCacheExchange } from '../src/index.ts';
import { build, scratch, viewOf } from './compiled-project.ts';
import { until } from './scenarios.ts';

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
type Query { recent(first: Int!): [Todo!]! tickets: [Ticket!]! }
type Todo { id: ID! title: String! status: String! }
type Ticket { id: ID! title: String! assignee: Assignee }
union Assignee = User | Team
type User { id: ID! name: String! }
type Team { id: ID! name: String! }
type Mutation { renameTodo(id: ID!, title: String!): Todo renameTicket(id: ID!, title: String!): Ticket }
`;

const app = `import { startMutation, startQuery } from './graphql';

export const handles: Record<string, (title: string) => Promise<unknown>> = {};

export function Todos() {
  const query = startQuery({ stableUnder: ['title'] });
  const mutation = startMutation();
  handles.todo = async (title) => (await mutation.renameTodo({ id: '1', title }))?.title;
  const titles = query.recent({ first: 1 }).map((todo) => todo.title);
  const rows = query.recent({ first: 2 }).map((todo) => todo.title + ' ' + todo.status);
  return <p>{titles.join()} / {rows.join()}</p>;
}

export function Tickets() {
  const query = startQuery({ stableUnder: ['title'] });
  const mutation = startMutation();
  handles.ticket = async (title) => (await mutation.renameTicket({ id: '1', title }))?.title;
  return <p>{query.tickets.map((ticket) => ticket.title + ' ' + ticket.assignee?.name).join()}</p>;
}
`;

/** Renames; the answer's object also has what `changes` says, as a server's rules may change it. */
function createServer(changes: object) {
  const schema = buildSchema(sdl);
  const todo = { id: '1', title: 'old', status: 'open' };
  const ticket = { id: '1', title: 'old', assignee: { __typename: 'User', id: 'u1', name: 'Ada' } };
  const requests: string[] = [];
  const fetch = async (_url: unknown, init?: { body?: unknown }): Promise<Response> => {
    const body = JSON.parse(String(init?.body)) as { query: string; variables?: Record<string, unknown> };
    requests.push(/^\s*(\w+)/.exec(body.query)![1]!);
    const rename = (row: object) => (args: { title: string }) => Object.assign(row, { title: args.title }, changes);
    const result = await execute({
      schema,
      document: parse(body.query),
      rootValue: {
        recent: () => [todo],
        tickets: () => [ticket],
        renameTodo: rename(todo),
        renameTicket: rename(ticket),
      },
      variableValues: body.variables,
    });
    return Response.json(JSON.parse(JSON.stringify(result)));
  };
  return { requests, fetch };
}

let built: Awaited<ReturnType<typeof build>>;
beforeAll(async () => {
  built = await build('stable-list', 'preact', sdl, { 'App.tsx': app }, 'App.tsx');
}, compileLimit(6));

it.each([
  ['Todos', 'todo', {}, 'old / old open', 'new / new open', 0],
  ['Todos', 'todo', { status: 'done' }, 'old / old open', 'new / new done', 1],
  ['Tickets', 'ticket', {}, 'old Ada', 'new Ada', 0],
  ['Tickets', 'ticket', { assignee: { __typename: 'Team', id: 't1', name: 'Core' } }, 'old Ada', 'new Core', 1],
] as const)('%s, renamed by %s with %j', async (page, call, changes, before, after, asked) => {
  const server = createServer(changes);
  const client = new Client({
    url: 'http://127.0.0.1:9/graphql',
    exchanges: [cacheExchange, afterCacheExchange(), fetchExchange],
    fetch: server.fetch as never,
    preferGetMethod: false,
  });
  const view = await viewOf('preact', window as never);
  const { Provider, QueryBoundary } = view.bindings;
  view.render(
    view.h(Provider, { value: client }, view.h(QueryBoundary, { pending: 'loading' }, view.h(built.exports[page], {}))),
  );
  try {
    await until(() => expect(view.text()).toBe(before));
    await built.exports.handles[call]('new');
    await until(() => expect(view.text()).toBe(after));
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(server.requests).toEqual(['query', 'mutation', ...Array(asked).fill('query')]);
  } finally {
    view.unmount();
  }
});
