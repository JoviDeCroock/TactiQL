/**
 * A refetch, a poll and a mutation's refetch leave the objects of rows that did not change as they were: a `memo` row
 * does not render again. Told by the objects each render was given, in React and Preact, with urql's document cache and
 * Graphcache; and by counting the renders of `memo` rows in React.
 */
import { cacheExchange as documentCache, Client, fetchExchange } from '@urql/core';
import { Window } from 'happy-dom';
import { rmSync } from 'node:fs';
import { buildSchema, graphql } from 'graphql';
import { afterAll, describe, expect, it } from 'vitest';
import { normalizedCache as graphcache } from '../src/graphcache.ts';
import { afterCacheExchange } from '../src/index.ts';
import { build, scratch, viewOf, type Framework } from './compiled-project.ts';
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
type Query { todos: [Todo!]! board(id: ID!): Board risky: Risky }
type Mutation { rename(id: ID!, text: String!): Todo! }
type Todo { id: ID! text: String! note(size: Int!): String! }
type Board { id: ID! name: String! cards(offset: Int!, limit: Int!): [Card!]! }
type Card { id: ID! title: String! }
type Risky { id: ID! value: String }
`;

const files: Record<string, string> = {
  'List.tsx': `import { refetch, startMutation, startQuery, type Todo } from './graphql';
export const seen: { rows: unknown[] } = { rows: [] };
export const handles: Record<string, (...args: any[]) => Promise<unknown>> = {};
function Row({ todo, size }: { todo: Todo; size: number }) { return <i>{todo.text}{todo.note({ size })},</i>; }
export function Screen({ size = 1 }: { size?: number }) {
  const query = startQuery();
  const mutation = startMutation();
  const todos = query.todos;
  seen.rows = [...todos];
  handles.refetch = async () => refetch(query);
  handles.rename = (id: string, text: string) => mutation.rename({ id, text });
  return <p>L[{todos.map((todo) => <Row key={todo.id} todo={todo} size={size} />)}]</p>;
}
`,
  'Board.tsx': `import { refetch, startPages, startQuery, type Board } from './graphql';
export const handles: Record<string, () => Promise<unknown>> = {};
function Cards({ board }: { board: Board }) {
  const feed = startPages(board, (board, offset = 0) => board.cards({ offset, limit: 2 }), (page, offset) => (page.length === 2 ? offset + 2 : null));
  handles.more = async () => feed.loadMore();
  handles.feed = async () => refetch(feed);
  return <p>B[{feed.pages.flat().map((card) => card.title).join(',')}]</p>;
}
export function Screen() {
  const query = startQuery();
  const board = query.board({ id: 'b' });
  handles.parent = async () => refetch(query);
  return board ? <div>{board.name}<Cards board={board} /></div> : null;
}
`,
  'Risky.tsx': `import { errorsOf, refetch, startQuery } from './graphql';
export const seen: { risky: unknown } = { risky: undefined };
export const handles: Record<string, () => Promise<unknown>> = {};
export function Screen() {
  const query = startQuery({ partial: true });
  const risky = query.risky;
  seen.risky = risky;
  handles.refetch = async () => refetch(query);
  return <p>R[{risky?.value ?? 'none'}:{errorsOf(query).length}]</p>;
}
`,
  'index.tsx': `export * as List from './List';
export * as Board from './Board';
export * as Risky from './Risky';
`,
};

function server() {
  const schema = buildSchema(sdl);
  const state = {
    todos: ['1', '2', '3'].map((id) => ({ id, text: `t${id}` })),
    cards: ['c1', 'c2', 'c3', 'c4'],
    fails: false,
    requests: 0,
  };
  const todo = (each: { id: string; text: string }) => ({
    ...each,
    __typename: 'Todo',
    note: ({ size }: { size: number }) => '!'.repeat(size),
  });
  const root = {
    todos: () => state.todos.map(todo),
    board: () => ({
      id: 'b',
      name: 'Board',
      cards: ({ offset, limit }: { offset: number; limit: number }) =>
        state.cards.slice(offset, offset + limit).map((title) => ({ id: title.split(':')[0], title })),
    }),
    risky: () => ({
      id: 'r',
      value: () => {
        if (state.fails) throw new Error('no value');
        return null;
      },
    }),
    rename: ({ id, text }: { id: string; text: string }) => {
      const found = state.todos.find((each) => each.id === id)!;
      found.text = text;
      return todo(found);
    },
  };
  const fetch = async (_input: unknown, init: { body: string }) => {
    state.requests++;
    const { query, variables } = JSON.parse(init.body) as { query: string; variables: Record<string, unknown> };
    const answer = await graphql({ schema, source: query, rootValue: root, variableValues: variables });
    return new Response(JSON.stringify(answer), { headers: { 'content-type': 'application/json' } });
  };
  return { state, fetch };
}

type Cache = 'document cache' | 'Graphcache';
async function mount(framework: Framework, cache: Cache, screen: string) {
  const { exports } = await build('same-objects', framework, sdl, files, 'index.tsx');
  const { state, fetch } = server();
  const client = new Client({
    url: 'http://localhost/graphql',
    fetch: fetch as never,
    preferGetMethod: false,
    exchanges: [cache === 'Graphcache' ? graphcache({}) : documentCache, afterCacheExchange(), fetchExchange],
  });
  const view = await viewOf(framework, window as never);
  const { h, bindings } = view;
  const module = exports[screen];
  const show = (props: object = {}) =>
    view.render(
      h(
        bindings.Provider,
        { value: client },
        h(bindings.QueryBoundary, { pending: 'loading' }, h(module.Screen, props)),
      ),
    );
  show();
  return { state, view, show, module, client, h, bindings };
}

describe.each(['react', 'preact'] as const)('%s', (framework) => {
  describe.each(['document cache', 'Graphcache'] as const)('%s', (cache) => {
    it('keeps the rows a refetch and a mutation leave as they were', async () => {
      const { state, view, show, module } = await mount(framework, cache, 'List');
      try {
        await until(() => expect(view.text()).toBe('L[t1!,t2!,t3!,]'));
        const [one, two, three] = module.seen.rows;

        await module.handles.refetch();
        show({ size: 1 });
        expect(state.requests).toBe(2);
        expect(module.seen.rows).toHaveLength(3);
        expect([module.seen.rows[0] === one, module.seen.rows[1] === two, module.seen.rows[2] === three]).toEqual([
          true,
          true,
          true,
        ]);

        state.todos[1]!.text = 'new';
        state.todos.unshift({ id: '0', text: 't0' });
        await module.handles.refetch();
        await until(() => expect(view.text()).toBe('L[t0!,t1!,new!,t3!,]'));
        expect([module.seen.rows[1] === one, module.seen.rows[2] === two, module.seen.rows[3] === three]).toEqual([
          true,
          false,
          true,
        ]);

        await module.handles.rename('3', 'renamed');
        await until(() => expect(view.text()).toBe('L[t0!,t1!,new!,renamed!,]'));
        await until(() => expect(state.requests).toBeGreaterThanOrEqual(4));
        expect(module.seen.rows[1] === one).toBe(true);
      } finally {
        view.unmount();
      }
    });

    it("gives a nested feed its page one from the parent's answer, equal to the one before it or not", async () => {
      const { state, view, module } = await mount(framework, cache, 'Board');
      try {
        await until(() => expect(view.text()).toBe('BoardB[c1,c2]'));
        await module.handles.more();
        await until(() => expect(view.text()).toBe('BoardB[c1,c2,c3,c4]'));
        // The feed's own refetch shows another title; the parent's answer after it is what it was at first.
        state.cards[0] = 'c1:changed';
        await module.handles.feed();
        await until(() => expect(view.text()).toBe('BoardB[c1:changed,c2,c3,c4]'));
        state.cards[0] = 'c1';
        await module.handles.parent();
        await until(() => expect(view.text()).toBe('BoardB[c1,c2,c3,c4]'));
      } finally {
        view.unmount();
      }
    });

    it('gives new objects after a result with errors, and in one', async () => {
      const { state, view, module } = await mount(framework, cache, 'Risky');
      try {
        await until(() => expect(view.text()).toBe('R[none:0]'));
        const before = module.seen.risky;
        state.fails = true;
        await module.handles.refetch().catch(() => {});
        await until(() => expect(view.text()).toBe('R[none:1]'));
        const failed = module.seen.risky;
        expect(failed === before).toBe(false);
        state.fails = false;
        await module.handles.refetch();
        await until(() => expect(view.text()).toBe('R[none:0]'));
        expect(module.seen.risky === failed).toBe(false);
      } finally {
        view.unmount();
      }
    });
  });
});

it('renders only the memo rows whose data changed', async () => {
  const { memo, createElement } = await import('react');
  const { state, view, client, bindings, h, module } = await mount('react', 'document cache', 'List');
  const renders: string[] = [];
  const Row = memo(function Row({ todo }: { todo: { id: string } }) {
    renders.push(todo.id);
    return createElement('i', null, todo.id);
  });
  const Rows = () => {
    module.Screen({});
    return createElement(
      'div',
      null,
      module.seen.rows.map((todo: { id: string }) => createElement(Row, { key: todo.id, todo })),
    );
  };
  view.render(h(bindings.Provider, { value: client }, h(bindings.QueryBoundary, { pending: 'loading' }, h(Rows, {}))));
  try {
    // Committed: what is not on screen yet has no objects to keep.
    await until(() => expect([view.text(), renders]).toEqual(['123', ['1', '2', '3']]));
    renders.length = 0;
    await module.handles.refetch();
    expect(state.requests).toBe(2);
    state.todos[1]!.text = 'new';
    await module.handles.refetch();
    await until(() => expect(renders).toEqual(['2']));
  } finally {
    view.unmount();
  }
});
