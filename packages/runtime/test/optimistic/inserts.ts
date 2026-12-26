/**
 * Inserts and removes: into pages that overlap, into the list a mutation was called for, into a list
 * whose items may be null, and rows with a field of a union. Run by `suite.ts`.
 */
import { Client, cacheExchange, fetchExchange } from '@urql/core';
import { describe, expect, it, vi } from 'vitest';
import { normalizedCache as graphcache } from '../../src/graphcache.ts';
import { temporaryId, type OperationArtifact, type Pages } from '../../src/index.ts';
import { type Connection, createServer, feedQuery, gate, mutation, query, sleep, type Todo } from '../optimistic.ts';
import { until } from '../scenarios.ts';
import type { OptimisticSuite } from './suite.ts';

export function inserts(suite: OptimisticSuite): void {
  const { view, h, startQuery, startPages, app, seen, Mutator, start, text } = suite;
  describe('an insert into pages that overlap', () => {
    const caches = [
      ['document cache', () => cacheExchange],
      ['Graphcache', () => graphcache()],
    ] as const;
    const strict = (tree: unknown) => (view.StrictMode ? h(view.StrictMode, null, tree) : tree);
    const listQuery: OperationArtifact = {
      ...query(
        'OverlapListQuery',
        'query OverlapListQuery($offset: Int!) { todoList(offset: $offset, limit: 2) { __typename id done } }',
      ),
      keys: { Todo: ['id'] },
    };
    const addTodo: OperationArtifact = {
      ...mutation(
        'OverlapAddMutation',
        'mutation OverlapAddMutation($text: String!) { addTodo(text: $text) { __typename id done } }',
      ),
      entities: { Todo: { keys: ['id'], fields: ['done'] } },
    };
    let list: Pages<Todo[]> | undefined;
    function List() {
      const feed = startPages<Todo[]>(
        listQuery,
        (offset = 0) => [{ offset }, offset],
        (data) => (data as { todoList: Todo[] }).todoList,
        (_page, offset) => (offset === 0 ? 2 : null),
      );
      list = feed;
      return h(
        'p',
        null,
        feed.pages
          .flat()
          .map((todo) => todo.id)
          .join(','),
      );
    }

    for (const [cacheName, exchange] of caches) {
      for (const at of ['start', 'end'] as const) {
        it(`${cacheName}: an insert at the ${at} shows with each server object once while the overlap is asked for again`, async () => {
          const answer = gate();
          const refreshing = gate();
          let requests = 0;
          // A row moved between the two pages: [t1, t2] then [t2, t3]. Neither asks for one more than it shows.
          const fetch = async (_url: unknown, init?: { body?: unknown }) => {
            const { operationName, variables } = JSON.parse(String(init?.body)) as {
              operationName: string;
              variables: { offset: number };
            };
            if (operationName === addTodo.name) {
              await answer.promise;
              return Response.json({ errors: [{ message: 'Rejected' }] });
            }
            if (++requests > 2) await refreshing.promise;
            const ids = variables.offset === 0 ? ['t1', 't2'] : ['t2', 't3'];
            return Response.json({ data: { todoList: ids.map((id) => ({ __typename: 'Todo', id, done: false })) } });
          };
          const client = new Client({
            url: 'http://localhost/graphql',
            exchanges: [exchange(), fetchExchange],
            fetch,
            preferGetMethod: false,
          });
          const id = temporaryId();
          let added: Promise<unknown> | undefined;
          try {
            view.render(strict(app(client, [h(List, { key: 'list' }), h(Mutator, { key: 'mutator' })])));
            await until(() => expect(text()).toBe('t1,t2'));
            void list!.loadMore();
            await until(() => expect(text()).toBe('t1,t2,t3'));
            added = seen
              .mutate(
                addTodo,
                'addTodo',
                { text: 'new' },
                {
                  insert: {
                    into: { feed: list, type: 'Todo' },
                    value: { __typename: 'Todo', id, done: false },
                    ...(at === 'end' ? { at } : {}),
                  },
                },
              )
              .catch((error: unknown) => error);
            const during = at === 'start' ? `${id},t1,t2,t3` : `t1,t2,t3,${id}`;
            await until(() => expect(text()).toBe(during));
            await sleep(20);
            expect(text()).toBe(during);
          } finally {
            answer.release();
            refreshing.release();
            await added;
          }
        });
      }
    }
  });

  // The list an insert or a remove goes to is the one picked when the mutation is called:
  // the caller's feed changing its arguments meanwhile leaves it in the other readers of that list.
  describe('the list a mutation was called for', () => {
    const caches = [
      ['document cache', () => cacheExchange],
      ['Graphcache', () => graphcache()],
    ] as const;
    const strict = (tree: unknown) => (view.StrictMode ? h(view.StrictMode, null, tree) : tree);
    const addTodo: OperationArtifact = {
      ...mutation(
        'AddTodoMutation',
        'mutation AddTodoMutation($text: String!) { addTodo(text: $text) { __typename id done } }',
      ),
      entities: { Todo: { keys: ['id'], fields: ['done'] } },
    };
    const deleteTodo: OperationArtifact = {
      ...mutation('DeleteTodoMutation', 'mutation DeleteTodoMutation($id: ID!) { deleteTodo(id: $id) }'),
      typenames: [],
      entities: { Todo: { keys: ['id'], fields: [] } },
    };
    const feeds: Record<string, Pages<Connection>> = {};
    function Reader({ name, first }: { name: string; first: number }) {
      const feed = startPages<Connection>(
        feedQuery,
        (after = null) => [{ first, after }, after],
        (data) => (data as { todoPages: Connection }).todoPages,
        (page) => ((page as Connection).pageInfo.hasNextPage ? (page as Connection).pageInfo.endCursor : null),
      );
      feeds[name] = feed;
      return h(
        'p',
        null,
        `${name}: ${feed.pages.flatMap((page) => page.edges.map((edge) => edge.node.id)).join(',')}; `,
      );
    }
    const readers = (client: Client, first: number) =>
      strict(
        app(client, [
          h(Reader, { key: 'other', name: 'other', first: 2 }),
          h(Reader, { key: 'caller', name: 'caller', first }),
          h(Mutator, { key: 'mutator' }),
        ]),
      );

    for (const [cacheName, exchange] of caches) {
      for (const change of ['an insert at the end', 'an insert at the start', 'a remove'] as const) {
        it(`${cacheName}: ${change} stays in the list it was called for when the caller's feed changes arguments`, async () => {
          const server = createServer();
          server.todos.splice(3);
          const answer = gate();
          server.arrive = ({ operation }) =>
            operation === 'AddTodoMutation' || operation === 'DeleteTodoMutation' ? answer.promise : undefined;
          const client = server.client(exchange());
          const id = temporaryId();
          let changed: Promise<unknown> | undefined;
          try {
            view.render(readers(client, 2));
            await until(() => expect(text()).toBe('other: t1,t2; caller: t1,t2; '));
            await Promise.all([feeds.caller!.loadMore(), feeds.other!.loadMore()]);
            await until(() => expect(text()).toBe('other: t1,t2,t3; caller: t1,t2,t3; '));
            const into = { feed: feeds.caller, type: 'Todo', edge: 'TodoEdge' };
            const value = { __typename: 'Todo', id, done: false };
            changed = (
              change === 'a remove'
                ? seen.mutate(
                    deleteTodo,
                    'deleteTodo',
                    { id: 't3' },
                    { remove: { from: into, value: { __typename: 'Todo', id: 't3' } } },
                  )
                : seen.mutate(
                    addTodo,
                    'addTodo',
                    { text: 'new' },
                    { insert: { into, value, ...(change === 'an insert at the end' ? { at: 'end' } : {}) } },
                  )
            ).catch((error: unknown) => error);
            const during =
              change === 'a remove' ? 't1,t2' : change === 'an insert at the end' ? `t1,t2,t3,${id}` : `${id},t1,t2,t3`;
            await until(() => expect(text()).toBe(`other: ${during}; caller: ${during}; `));
            view.render(readers(client, 1));
            await until(() => expect(text()).toMatch(/caller: (?!t1,t2)/));
            await until(() => expect(text()).toMatch(new RegExp(`^other: ${during}; `)));
            await sleep(30);
            // The other reader still shows the list the mutation was called for, with the change.
            expect(text()).toMatch(new RegExp(`^other: ${during}; `));
          } finally {
            answer.release();
            await changed;
          }
        });
      }
    }
  });
  it('inserts into and removes from a list whose items may be null, keeping the null items', async () => {
    const server = createServer();
    server.todos.splice(2);
    const answer = gate();
    server.hold = ({ operation }) => (operation.endsWith('Mutation') ? answer.promise : undefined);
    const maybe: OperationArtifact = {
      ...query('MaybeQuery', 'query MaybeQuery($limit: Int) { maybeTodos(limit: $limit) { __typename id done } }'),
      nullable: { maybeTodos: { __typename: 0, id: 0, done: 0 } },
    };
    const add: OperationArtifact = {
      ...mutation(
        'AddMaybeMutation',
        'mutation AddMaybeMutation($text: String!) { addTodo(text: $text) { __typename id done } }',
      ),
      entities: { Todo: { keys: ['id'], fields: ['done'] } },
    };
    const remove: OperationArtifact = {
      ...mutation('DeleteMaybeMutation', 'mutation DeleteMaybeMutation($id: ID!) { deleteTodo(id: $id) }'),
      typenames: [],
      entities: { Todo: { keys: ['id'], fields: [] } },
    };
    function Maybe({ limit }: { limit: number }) {
      const data = startQuery(maybe, { limit }) as unknown as { maybeTodos: ({ id: string } | null)[] };
      return h('p', null, ['maybe:', ...data.maybeTodos.map((todo) => todo?.id ?? 'null')].join(' '));
    }
    start(server.client(), h(Maybe, { key: 'maybe', limit: suite.run + 1 }), h(Mutator, { key: 'mutator' }));
    await until(() => expect(text()).toBe('maybe: t1 null t2'));
    const id = temporaryId();
    const calls = [
      seen.mutate(
        add,
        'addTodo',
        { text: 'new' },
        {
          insert: {
            into: { parent: null, key: 'maybeTodos', type: 'Todo' },
            value: { __typename: 'Todo', id, done: false },
          },
        },
      ),
      seen.mutate(remove, 'deleteTodo', { id: 't2' }, { remove: { __typename: 'Todo', id: 't2' } }),
    ];
    try {
      await until(() => expect(text()).toBe(`maybe: ${id} t1 null`));
    } finally {
      answer.release();
      await Promise.allSettled(calls);
    }
    await until(() => expect(text()).toBe('maybe: t6 null t1'));
  });

  describe('an insert whose rows have a field of a union', () => {
    /**
     * What the compiler writes for `todos { related { ... on User { name } ... on Team { size } } links { ... } }`:
     * the shape of a list's item gives an object field of a union per member (`|User`), and a
     * list of a union under the item per member by path (`todos.links|User`).
     */
    const relatedQuery: OperationArtifact = {
      ...query(
        'RelatedQuery',
        'query RelatedQuery($limit: Int) { todos(limit: $limit) { __typename id related { __typename ... on User { id name } ... on Team { id size } } ' +
          'links { __typename ... on User { id name } ... on Team { id size } } } }',
      ),
      nullable: {
        todos: {
          __typename: 0,
          id: 0,
          related: { '|User': { __typename: 0, id: 0, name: 0 }, '|Team': { __typename: 0, id: 0, size: 0 } },
          links: 0,
        },
        'todos.links|User': { __typename: 0, id: 0, name: 0 },
        'todos.links|Team': { __typename: 0, id: 0, size: 0 },
      },
    };
    const addTodo: OperationArtifact = {
      ...mutation(
        'AddRelatedMutation',
        'mutation AddRelatedMutation($text: String!) { addTodo(text: $text) { __typename id done } }',
      ),
      entities: { Todo: { keys: ['id'], fields: ['done'] } },
    };
    type Related =
      | { __typename: 'User'; id: string; name: string }
      | { __typename: 'Team'; id: string; size: number }
      | null;
    const named = (related: Related) =>
      !related ? '-' : related.__typename === 'User' ? related.name : `team of ${related.size}`;
    function Related({ limit }: { limit: number }) {
      const data = startQuery(relatedQuery, { limit }) as unknown as {
        todos: { id: string; related: Related; links: Related[] }[];
      };
      return h(
        'p',
        null,
        [
          'list:',
          ...data.todos.map((todo) => `${todo.id}:${named(todo.related)}[${todo.links.map(named).join(',')}]`),
        ].join(' '),
      );
    }
    const into = { parent: null, key: 'todos', type: 'Todo' };

    const cases = [
      {
        name: 'an empty list',
        rows: [] as Todo[],
        related: { __typename: 'User', id: 'u2', name: 'New user' },
        links: [],
        shows: 'New user[]',
        before: '',
      },
      {
        name: 'a list whose only rows hold the other member',
        rows: [{ id: 't1', text: 'one', done: false, related: { __typename: 'Team', id: 'g1', size: 3 } }],
        related: { __typename: 'User', id: 'u2', name: 'New user' },
        links: [],
        shows: 'New user[]',
        before: 't1:team of 3[]',
      },
      { name: 'an empty list, the field given null', rows: [], related: null, links: [], shows: '-[]', before: '' },
      {
        name: 'an empty list, with a list of the union under the row',
        rows: [],
        related: null,
        links: [
          { __typename: 'Team', id: 'g2', size: 2 },
          { __typename: 'User', id: 'u3', name: 'Ann' },
        ],
        shows: '-[team of 2,Ann]',
        before: '',
      },
    ];
    for (const { name, rows, related, links, shows, before } of cases) {
      it(`shows a complete row in ${name} while the mutation runs`, async () => {
        const server = createServer();
        server.todos = rows.map((row) => ({ ...row }));
        const answer = gate();
        server.hold = ({ operation }) => (operation === 'AddRelatedMutation' ? answer.promise : undefined);
        const limit = suite.run + 1;
        const id = temporaryId();
        start(server.client(), h(Related, { key: 'related', limit }), h(Mutator, { key: 'mutator' }));
        await until(() => expect(text()).toBe(`list:${before ? ` ${before}` : ''}`));
        const done = seen.mutate(
          addTodo,
          'addTodo',
          { text: 'new' },
          { insert: { into, value: { __typename: 'Todo', id, related, links } }, refetch: [] },
        );
        try {
          await until(() => expect(text()).toBe(`list: ${id}:${shows}${before ? ` ${before}` : ''}`));
        } finally {
          answer.release();
          await done;
        }
        // The server's row: it has no related object of its own.
        await until(() => expect(text()).toBe(`list: t6:-[]${before ? ` ${before}` : ''}`));
      });
    }

    const mentionsQuery: OperationArtifact = {
      ...query(
        'MentionsPagesQuery',
        'query MentionsPagesQuery($first: Int) { mentions(first: $first) { __typename ... on User { id name } ... on Team { id size } } }',
      ),
      nullable: {
        'mentions|User': { __typename: 0, id: 0, name: 0 },
        'mentions|Team': { __typename: 0, id: 0, size: 0 },
      },
    };
    const removeTodo: OperationArtifact = {
      ...mutation('RemoveMentionMutation', 'mutation RemoveMentionMutation($id: ID!) { deleteTodo(id: $id) }'),
      typenames: [],
      entities: { User: { keys: ['id'], fields: [] }, Team: { keys: ['id'], fields: [] } },
    };
    const addMention: OperationArtifact = {
      ...addTodo,
      entities: { ...addTodo.entities, User: { keys: ['id'], fields: [] } },
    };
    let mentions: Pages<Related[]> | undefined;
    function Mentions() {
      mentions = startPages<Related[]>(
        mentionsQuery,
        (after = null) => [{ first: 10 }, after],
        (data) => (data as { mentions: Related[] }).mentions,
        () => undefined,
      );
      return h('p', null, ['mentions:', ...mentions.pages.flat().map(named)].join(' '));
    }
    for (const rows of [[], [{ __typename: 'Team', id: 'g1', size: 3 }]]) {
      it(`inserts into and removes from a feed whose pages are a list of a union${rows.length ? ' of the other member' : ', empty'}`, async () => {
        const server = createServer();
        server.mentions = rows.map((row) => ({ ...row }));
        const answer = gate();
        server.hold = ({ operation }) => (operation.endsWith('Mutation') ? answer.promise : undefined);
        start(server.client(), h(Mentions, { key: 'mentions' }), h(Mutator, { key: 'mutator' }));
        const before = rows.length ? ' team of 3' : '';
        await until(() => expect(text()).toBe(`mentions:${before}`));
        const into = { feed: mentions, type: 'Related' };
        const calls = [
          seen.mutate(
            addMention,
            'addTodo',
            { text: 'new' },
            { insert: { into, value: { __typename: 'User', id: temporaryId(), name: 'Ann' } }, refetch: [] },
          ),
          ...(rows.length
            ? [
                seen.mutate(
                  removeTodo,
                  'deleteTodo',
                  { id: 'g1' },
                  { remove: { from: into, value: { __typename: 'Team', id: 'g1' } }, refetch: false },
                ),
              ]
            : []),
        ];
        try {
          await until(() => expect(text()).toBe('mentions: Ann'));
        } finally {
          answer.release();
          await Promise.allSettled(calls);
        }
      });
    }

    const relatedOne: OperationArtifact = {
      ...query(
        'RelatedOneQuery',
        'query RelatedOneQuery { todo(id: "t1") { __typename id related { __typename ... on User { id name } ... on Team { id size } } } }',
      ),
      nullable: {
        'todo.related': { '|User': { __typename: 0, id: 0, name: 0 }, '|Team': { __typename: 0, id: 0, size: 0 } },
      },
    };
    const relate: OperationArtifact = {
      ...mutation(
        'RelateMutation',
        'mutation RelateMutation($id: ID!, $to: ID) { relate(id: $id, to: $to) { __typename id related { __typename ... on User { id name } ... on Team { id size } } } }',
      ),
      optimistic: { keys: { Todo: ['id'] }, fields: { related: { keys: { User: ['id'] } } } },
    };
    function RelatedOne() {
      const related = (startQuery(relatedOne) as unknown as { todo: { related: Related } }).todo.related;
      return h('p', null, `one:${named(related)}`);
    }
    const links = [
      {
        name: 'over null, complete for its member',
        before: null,
        written: { __typename: 'User', id: 'u1', name: 'optimistic' },
        during: 'one:optimistic',
      },
      {
        name: 'over null, without a field the query selects on its member',
        before: null,
        written: { __typename: 'User', id: 'u1' },
        during: 'one:-',
      },
      {
        name: 'over an object of another member',
        before: { __typename: 'Team', id: 'g1', size: 4 },
        written: { __typename: 'User', id: 'u1', name: 'optimistic' },
        during: 'one:team of 4',
      },
    ];
    for (const { name, before, written, during } of links) {
      it(`shows an optimistic value's link of a union written ${name} as the query's shape for that member allows`, async () => {
        const server = createServer();
        server.todos[0]!.related = before;
        const answer = gate();
        server.hold = ({ operation }) => (operation === 'RelateMutation' ? answer.promise : undefined);
        start(server.client(), h(RelatedOne, { key: 'one' }), h(Mutator, { key: 'mutator' }));
        await until(() => expect(text()).toBe(`one:${named(before as Related)}`));
        const done = seen.mutate(
          relate,
          'relate',
          { id: 't1', to: 'u1' },
          { optimistic: { id: 't1', related: written } },
        );
        try {
          await until(() => expect(text()).toBe(during));
          await sleep(30);
          expect(text()).toBe(during);
        } finally {
          answer.release();
          await done;
        }
        await until(() => expect(text()).toBe('one:confirmed'));
      });
    }

    it('leaves out of the list a row whose field holds query data without what the query selects on its member, without throwing', async () => {
      const server = createServer();
      server.todos = [
        { id: 't1', text: 'one', done: false, related: null },
        { id: 't2', text: 'two', done: false, related: { __typename: 'User', id: 'u9', name: 'Bob' } },
      ];
      const answer = gate();
      server.hold = ({ operation }) => (operation === 'AddRelatedMutation' ? answer.promise : undefined);
      // Another query's User, selected with its id only: the development guard throws on its name.
      const holderQuery = query(
        'HolderQuery',
        'query HolderQuery { todo(id: "t2") { __typename id related { __typename ... on User { id } ... on Team { id } } } }',
      );
      let held: unknown;
      function Holder() {
        held = (startQuery(holderQuery) as unknown as { todo: { related: unknown } }).todo.related;
        return h('p', null, ' held');
      }
      const limit = 1;
      start(
        server.client(),
        h(Related, { key: 'related', limit }),
        h(Holder, { key: 'holder' }),
        h(Mutator, { key: 'mutator' }),
      );
      await until(() => expect(text()).toBe('list: t1:-[] held'));
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const done = seen.mutate(
        addTodo,
        'addTodo',
        { text: 'new' },
        {
          insert: { into, value: { __typename: 'Todo', id: temporaryId(), related: held, links: [] } },
          refetch: [],
        },
      );
      try {
        await sleep(30);
        expect(text()).toBe('list: t1:-[] held');
      } finally {
        answer.release();
        await done;
        warn.mockRestore();
      }
      await until(() => expect(text()).toBe('list: t6:-[] held'));
    });

    it('leaves out of the list a row whose member lacks a field the query selects on it', async () => {
      const server = createServer();
      server.todos = [];
      const answer = gate();
      server.hold = ({ operation }) => (operation === 'AddRelatedMutation' ? answer.promise : undefined);
      const limit = suite.run + 1;
      start(server.client(), h(Related, { key: 'related', limit }), h(Mutator, { key: 'mutator' }));
      await until(() => expect(text()).toBe('list:'));
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const done = seen.mutate(
        addTodo,
        'addTodo',
        { text: 'new' },
        {
          insert: {
            into,
            value: { __typename: 'Todo', id: temporaryId(), related: { __typename: 'User', id: 'u2' }, links: [] },
          },
          refetch: [],
        },
      );
      try {
        await sleep(30);
        expect(text()).toBe('list:');
      } finally {
        answer.release();
        await done;
        warn.mockRestore();
      }
      await until(() => expect(text()).toBe('list: t6:-[]'));
    });
  });
}
