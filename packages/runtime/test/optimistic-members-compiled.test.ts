/**
 * An optimistic value whose arms are different members of a union or interface, compiled: each arm shows while the
 * mutation runs, whatever the other arms' types have under the same names (no key fields, another type, a scalar).
 */
import { rmSync } from 'node:fs';
import { Client, cacheExchange, fetchExchange } from '@urql/core';
import { buildSchema, execute, parse } from 'graphql';
import { Window } from 'happy-dom';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import { afterCacheExchange } from '../src/index.ts';
import { build, scratch, viewOf } from './compiled-project.ts';
import { gate } from './optimistic.ts';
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
type Query { issue: Issue! bug: Bug! task: Task! }
type Issue { id: ID! state: String! }
type ClosePayload { issue: Issue! }
union CloseResult = ClosePayload | Issue
interface Item { id: ID! }
type Bug implements Item { id: ID! owner: User! mark: String! }
type Task implements Item { id: ID! owner: Team! mark(size: Int!): Mark! }
type User { id: ID! name: String! }
type Team { id: ID! label: String! }
type Mark { url: String! }
type Mutation { close(id: ID!): CloseResult! assign(id: ID!): Item! mark(id: ID!): Item! }
`;

const app = `import { startMutation, startQuery } from './graphql';

export const handles: Record<string, (first: boolean) => Promise<unknown>> = {};

export function Close() {
  const issue = startQuery().issue;
  const mutation = startMutation();
  handles.Close = (payload) => mutation.close({ id: issue.id }, { optimistic: payload
    ? { __typename: 'ClosePayload', issue: { id: issue.id, state: 'closing' } }
    : { __typename: 'Issue', id: issue.id, state: 'closing' } });
  return <p>{issue.state}</p>;
}

export function Assign() {
  const query = startQuery();
  const { bug, task } = query;
  const mutation = startMutation();
  handles.Assign = (first) => mutation.assign({ id: first ? bug.id : task.id }, { optimistic: first
    ? { __typename: 'Bug', id: bug.id, owner: { id: 'u2', name: 'Grace' } }
    : { __typename: 'Task', id: task.id, owner: { id: 't2', label: 'Core' } } });
  return <p>{bug.owner.name} {task.owner.label}</p>;
}

export function MarkItem() {
  const { bug, task } = startQuery();
  const mutation = startMutation();
  handles.MarkItem = (first) => mutation.mark({ id: first ? bug.id : task.id }, { optimistic: first
    ? { __typename: 'Bug', id: bug.id, mark: 'red' }
    : { __typename: 'Task', id: task.id, mark: { url: 'blue' } } });
  return <p>{bug.mark} {task.mark({ size: 1 }).url}</p>;
}
`;

function createServer() {
  const schema = buildSchema(sdl);
  const held = gate();
  const issue = { __typename: 'Issue', id: '1', state: 'open' };
  const bug = { __typename: 'Bug', id: 'b', owner: { id: 'u1', name: 'Ada' }, mark: 'none' };
  const task = { __typename: 'Task', id: 't', owner: { id: 't1', label: 'Web' }, mark: { url: 'none' } };
  const item = (id: string) => (id === 'b' ? bug : task);
  const fetch = async (_url: unknown, init?: { body?: unknown }): Promise<Response> => {
    const body = JSON.parse(String(init?.body)) as { query: string; variables?: Record<string, unknown> };
    if (/^\s*mutation/.test(body.query)) await held.promise;
    const result = await execute({
      schema,
      document: parse(body.query),
      rootValue: {
        issue,
        bug,
        task,
        close: () => Object.assign(issue, { state: 'closed' }),
        assign: ({ id }: { id: string }) =>
          Object.assign(item(id), {
            owner: id === 'b' ? { id: 'u2', name: 'Grace H' } : { id: 't2', label: 'Core team' },
          }),
        mark: ({ id }: { id: string }) =>
          Object.assign(item(id), { mark: id === 'b' ? 'dark red' : { url: 'dark blue' } }),
      },
      variableValues: body.variables,
    });
    return Response.json(JSON.parse(JSON.stringify(result)));
  };
  return { held, fetch };
}

let built: Awaited<ReturnType<typeof build>>;
beforeAll(async () => {
  built = await build('optimistic-members', 'preact', sdl, { 'App.tsx': app }, 'App.tsx');
}, compileLimit(6));

it.each([
  ['Close', true, 'open', 'closing', 'closed'],
  ['Close', false, 'open', 'closing', 'closed'],
  ['Assign', true, 'Ada Web', 'Grace Web', 'Grace H Web'],
  ['Assign', false, 'Ada Web', 'Ada Core', 'Ada Core team'],
  ['MarkItem', true, 'none none', 'red none', 'dark red none'],
  ['MarkItem', false, 'none none', 'none blue', 'none dark blue'],
] as const)('%s, the first arm: %s', async (page, first, before, during, after) => {
  const server = createServer();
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
    const running = built.exports.handles[page](first);
    await until(() => expect(view.text()).toBe(during));
    server.held.release();
    await running;
    await until(() => expect(view.text()).toBe(after));
  } finally {
    server.held.release();
    view.unmount();
  }
});
