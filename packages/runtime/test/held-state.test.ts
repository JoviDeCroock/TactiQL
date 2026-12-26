/**
 * A `useState` the compiler follows (its component sets it with the data of a query it starts)
 * keeps the object it was given. In a development build the compiler adds a check after it:
 * when the query has a newer result (other variables here) and the state still holds an object
 * of the earlier one, the runtime says so once for that component and state, however often it
 * renders. Compiled by the compiler (compiled-project.ts), on React.
 */
import { rmSync } from 'node:fs';
import { Client, cacheExchange, fetchExchange } from '@urql/core';
import { buildSchema, execute, parse } from 'graphql';
import { Window } from 'happy-dom';
import { afterAll, expect, it, vi } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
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

const sdl = /* GraphQL */ `
  type User { id: ID! name: String! }
  type Todo { id: ID! text: String! author: User! }
  type Query { todos(limit: Int!): [Todo!]! }
`;

const app = `import { useState } from 'react';
import { startQuery, type Todo } from './graphql';

export function Selected({ limit }: { limit: number }) {
  const todos = startQuery().todos({ limit });
  const [selected, setSelected] = useState<Todo | null>(null);
  return (
    <div>
      {todos.map((todo) => <button key={todo.id} onClick={() => setSelected(todo)}>{todo.text}</button>)}
      <p>{selected ? selected.text + ' by ' + selected.author.name : 'none'}</p>
    </div>
  );
}
`;

it(
  'says once when state holds an object of an earlier result of its query',
  async () => {
    const { exports, compiled } = await build('held-state', 'react', sdl, { 'App.tsx': app }, 'App.tsx');
    // The check, after the state and the query's data are declared.
    expect(compiled['App.tsx']).toContain('$tactiqlHeld(selected, [todos], "selected", "Selected");');
    expect(compiled['App.tsx']).toContain('verifyHeld as $tactiqlHeld');
    const schema = buildSchema(sdl);
    const rootValue = {
      todos: ({ limit }: { limit: number }) =>
        Array.from({ length: limit }, (_, index) => ({
          id: `t${index + 1}`,
          text: `todo ${index + 1}`,
          author: { id: 'u1', name: 'ada' },
        })),
    };
    const fetch = async (_url: unknown, init?: { body?: unknown }): Promise<Response> => {
      const body = JSON.parse(String(init?.body)) as { query: string; variables?: Record<string, unknown> };
      return Response.json(
        JSON.parse(
          JSON.stringify(
            await execute({ schema, document: parse(body.query), rootValue, variableValues: body.variables }),
          ),
        ),
      );
    };
    const client = new Client({
      url: 'http://127.0.0.1:9/graphql',
      exchanges: [cacheExchange, fetchExchange],
      fetch: fetch as never,
      preferGetMethod: false,
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const view = await viewOf('react', window as never);
    const { Provider, QueryBoundary } = view.bindings;
    const render = (limit: number) =>
      view.render(
        view.h(
          Provider,
          { value: client },
          view.h(
            QueryBoundary,
            { pending: 'loading', fallback: (error: Error) => `failed: ${error.message}` },
            view.h(exports.Selected, { limit }),
          ),
        ),
      );
    const said = () =>
      warn.mock.calls.map((call) => String(call[0])).filter((message) => message.startsWith('tactiql: "selected"'));
    try {
      render(2);
      await until(() => expect(view.text()).toBe('todo 1todo 2none'));
      view.click('todo 2');
      await until(() => expect(view.text()).toBe('todo 1todo 2todo 2 by ada'));
      // The same result: nothing to say.
      render(2);
      await until(() => expect(view.text()).toBe('todo 1todo 2todo 2 by ada'));
      expect(said()).toEqual([]);
      // Other variables, a new result: the state still holds the earlier result's todo.
      render(3);
      await until(() => expect(view.text()).toBe('todo 1todo 2todo 3todo 2 by ada'));
      await until(() => expect(said()).toHaveLength(1));
      expect(said()[0]).toBe(
        'tactiql: "selected" in Selected holds a Todo of an earlier result of App_SelectedQuery: it shows the values it had when it was set. ' +
          'Keep its id in state and look it up in the current data to show the current one.',
      );
      // Once per component and state, however often it renders.
      render(3);
      view.click('todo 3');
      await until(() => expect(view.text()).toBe('todo 1todo 2todo 3todo 3 by ada'));
      expect(said()).toHaveLength(1);
    } finally {
      warn.mockRestore();
      view.unmount();
    }
  },
  compileLimit(2),
);
