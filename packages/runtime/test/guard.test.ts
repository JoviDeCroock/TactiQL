import { stringifyVariables } from '@urql/core';
import { afterEach, describe, expect, it } from 'vitest';
import { ownFields, guardData, markStale, sentVariables } from '../src/guard.ts';
import { setRuntimeGuard, unguarded, verifyArguments, type OperationArtifact } from '../src/index.ts';

const artifact: OperationArtifact = { kind: 'query', name: 'TodoListQuery', id: 'list' };

const response = () => ({
  todos: [
    { __typename: 'Todo', id: 't1', text: 'Write', author: { __typename: 'User', name: 'Ada' } },
    { __typename: 'Todo', id: 't2', text: 'Ship', author: null },
  ],
  viewer: { __typename: 'User', name: 'Ada', nickname: undefined },
});

afterEach(() => setRuntimeGuard(true));

describe('the development guard', () => {
  it('throws for a field the response does not have, naming the operation, the field and where', () => {
    const data = guardData(response(), artifact) as any;
    expect(data.todos[0].text).toBe('Write');
    expect(() => data.todos[0].done).toThrow(
      'tactiql: "done" was read from the data of TodoListQuery at todos.0, but the response has no "done"',
    );
    expect(() => data.todos[0].author.avatar).toThrow('at todos.0.author');
    expect(() => data.todos[0].done).toThrow('tactiql why <file>:<line>:<column>');
    // The other cause: code compiled before the read was written, kept by a cache.
    expect(() => data.todos[0].done).toThrow(
      'Or the running code was compiled before this read was written (a stale build or test cache): restart the dev server, ' +
        'or clear the test cache (vitest --clearCache)',
    );
    // Under a test runner, most likely a test's read: what TACTIQL1320 says at compile time.
    expect(() => data.todos[0].done).toThrow(
      'If this read is in a test: a test cannot add to what the app fetches (its modules are the config\'s "tests"). ' +
        "Read it in the app where TodoListQuery's data is shown, or start a query in the test, whose document is the test's own.",
    );
    // Present but null or undefined is data, not a missing field.
    expect(data.todos[1].author).toBeNull();
    expect(data.viewer.nickname).toBeUndefined();
  });

  it('leaves alone what a custom scalar holds, which is the data of no field', () => {
    const scalars = { highlights: true, parts: true, data: false };
    const answer = {
      search: {
        __typename: 'Results',
        highlights: { a: { score: 3 } },
        parts: [{ a: 1 }],
        data: { a: 1, list: [{}] },
        events: [{ __typename: 'Event', data: { __typename: 'Info' }, more: 1 }],
      },
      events: [{ __typename: 'Event', data: [{ __typename: 'Info' }] }],
    };
    const { search, events } = guardData(answer, { ...artifact, verify: { scalars } }) as any;
    expect([search.highlights.b, search.highlights.a.rank, search.parts[0].b]).toEqual([
      undefined,
      undefined,
      undefined,
    ]);
    // A key of a scalar at one place and of objects at another: objects say their type.
    expect([search.data.b, search.data.list[0].b]).toEqual([undefined, undefined]);
    expect(() => search.events[0].data.label).toThrow('at search.events.0.data,');
    expect(() => events[0].data[0].label).toThrow('at events.0.data.0,');
    expect(() => search.total).toThrow('at search,');
  });

  it('leaves alone what tools and frameworks probe for', () => {
    const data = guardData(response(), artifact) as any;
    const todo = data.todos[0];
    for (const key of [
      'then',
      'toJSON',
      '$$typeof',
      'nodeType',
      'constructor',
      'asymmetricMatch',
      '@@iterator',
      '__v_isRef',
    ]) {
      expect(() => todo[key], key).not.toThrow();
    }
    expect(todo.then).toBeUndefined();
    expect(todo[Symbol.iterator]).toBeUndefined();
    expect(todo[Symbol.toStringTag]).toBeUndefined();
    expect(data.todos[7]).toBeUndefined();
    expect(data.todos.length).toBe(2);
    expect(String(todo)).toBe('[object Object]');
    expect(todo.hasOwnProperty('id')).toBe(true);
  });

  it('leaves alone the members compiled code says the app added to its types of the data', () => {
    const data = guardData(response(), artifact) as any;
    expect(() => data.todos[0].highlighted).toThrow(/"highlighted" was read/);
    ownFields('highlighted', 'pinned');
    expect(data.todos[0].highlighted).toBeUndefined();
    const { pinned = false } = data.todos[0];
    expect(pinned).toBe(false);
    expect(() => data.todos[0].done).toThrow(/"done" was read/);
  });

  it("leaves alone what React's development builds read of objects and lists, and a value an exchange made", () => {
    const data = guardData(
      { ...response(), due: new Date('2025-03-26T17:00:00.000Z'), status: 'OPEN' },
      artifact,
    ) as any;
    // Flight's serializer and react-dom's reconciler (React 19), on every object and list they meet.
    for (const key of [
      '_debugInfo',
      '_debugStack',
      '_debugTask',
      '_debugOwner',
      '_store',
      '_owner',
      '_payload',
      '_init',
      '$$typeof',
      '$$id',
      'then',
      'toJSON',
      '@@iterator',
    ]) {
      expect(() => data.todos[0][key], key).not.toThrow();
      expect(() => data.todos[key], key).not.toThrow();
    }
    // A list has no fields: React reads `type` and `key` of any object child.
    expect(data.todos.type).toBeUndefined();
    expect(() => data.todos[0].type).toThrow(/"type" was read/);
    // A field of one of those names is data as usual.
    expect(data.status).toBe('OPEN');
    // A custom scalar an exchange parsed: the Date itself, its methods work.
    expect(data.due.toISOString()).toBe('2025-03-26T17:00:00.000Z');
    expect(unguarded(data).due).toBe(data.due);
  });

  it('behaves like the plain object for in, keys, JSON, spreading and equality', () => {
    const plain = response();
    const data = guardData(response(), artifact) as typeof plain;
    expect('text' in data.todos[0]!).toBe(true);
    expect('done' in data.todos[0]!).toBe(false);
    expect(Object.keys(data.todos[0]!)).toEqual(Object.keys(plain.todos[0]!));
    expect(JSON.stringify(data)).toBe(JSON.stringify(plain));
    expect({ ...data.todos[0] }).toEqual(plain.todos[0]);
    expect(data).toEqual(plain);
    expect(Array.isArray(data.todos)).toBe(true);
    expect(data.todos.map((todo) => todo.id)).toEqual(['t1', 't2']);
    // Spreading makes a plain object: the way to attach local state.
    const local = { ...data.todos[0]!, editing: true } as Record<string, unknown>;
    expect(() => local.missing).not.toThrow();
  });

  it('keeps identity stable, so memoization keeps working', () => {
    const raw = response();
    const data = guardData(raw, artifact);
    expect(guardData(raw, artifact)).toBe(data);
    expect(data.todos).toBe(data.todos);
    expect(data.todos[0]).toBe(data.todos[0]);
    expect(guardData(data, artifact)).toBe(data);
  });

  it('works on frozen data', () => {
    const raw = Object.freeze({ todo: Object.freeze({ id: 't1' }) });
    const data = guardData(raw, artifact) as any;
    expect(data.todo.id).toBe('t1');
  });

  it('hands out the plain data for structured cloning', () => {
    const raw = response();
    const data = guardData(raw, artifact);
    // The guard makes the structured clone algorithm copy the data its proxies wrap
    // (see clone.test.ts); `unguarded` gives that data where it cannot.
    expect(structuredClone(data.todos[0])).toEqual(raw.todos[0]);
    expect(structuredClone(unguarded(data.todos[0]))).toEqual(raw.todos[0]);
    expect(unguarded(data)).toBe(raw);
    expect(unguarded(raw)).toBe(raw);
    expect(unguarded('text')).toBe('text');
  });

  it('can be turned off, and is off in production', () => {
    const raw = response();
    setRuntimeGuard(false);
    expect(guardData(raw, artifact)).toBe(raw);
    setRuntimeGuard(true);
    const previous = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
      expect(guardData(raw, artifact)).toBe(raw);
    } finally {
      process.env.NODE_ENV = previous;
    }
  });
});

describe('the development check of hoisted arguments', () => {
  const filtered: OperationArtifact = {
    kind: 'query',
    name: 'FilteredQuery',
    id: 'filtered',
    verify: { fragments: { Row_todo: { first: { variable: 'count' }, size: { value: 2 } } } },
  };
  const variables = { filter: { done: true, ids: ['1', '2'] }, count: 3 };
  const data = () => guardData({ todos_12345678: [{ comments_87654321: [] }] }, filtered, variables) as any;
  const read = (args: unknown, roots = ['FilteredQuery'], paths = ['filter', 'filter']) => {
    const query = data();
    return query[verifyArguments(query, 'todos_12345678', roots, paths, args)];
  };

  it('compares input objects and lists by their entries, leaving out undefined ones', () => {
    expect(read({ filter: { done: true, ids: ['1', '2'], text: undefined } })).toHaveLength(1);
    expect(() => read({ filter: { done: true, ids: ['1'] } })).toThrow(
      'tactiql: "todos" is read from the data of FilteredQuery with filter = {"done":true,"ids":["1"]}, but FilteredQuery was started with $filter = {"done":true,"ids":["1","2"]} for it',
    );
    expect(() => read({ filter: null })).toThrow(/with filter = null, but/);
  });

  it('checks a read inside a fragment against what the operation binds its argument to', () => {
    const todo = data().todos_12345678[0];
    expect(
      todo[
        verifyArguments(todo, 'comments_87654321', ['Row_todo'], ['first', 'first', 'size', 'size'], {
          first: 3,
          size: 2,
        })
      ],
    ).toEqual([]);
    expect(
      () => todo[verifyArguments(todo, 'comments_87654321', ['Row_todo'], ['first', 'first'], { first: 4 })],
    ).toThrow(/with first = 4, but FilteredQuery was started with \$count = 3 for it/);
    expect(() => todo[verifyArguments(todo, 'comments_87654321', ['Row_todo'], ['size', 'size'], { size: 5 })]).toThrow(
      /with size = 5, but FilteredQuery was started with 2 for it/,
    );
    // A fragment the operation binds no values for is not checked.
    expect(todo[verifyArguments(todo, 'comments_87654321', ['Other_todo'], ['first', 'first'], { first: 4 })]).toEqual(
      [],
    );
  });

  it('checks a fragment spread with different values against the spread the data is under', () => {
    const twice: OperationArtifact = {
      kind: 'query',
      name: 'TwiceQuery',
      id: 'twice',
      verify: {
        fragments: { Detail_todo: { size: { value: 2 } } },
        spreads: {
          Detail_todo: [
            { path: ['todo_11111111'], args: { first: { variable: 'a' } } },
            { path: ['todo_22222222'], args: { first: { variable: 'b' } } },
            { path: ['todos_33333333'], args: { first: { value: 5 } } },
          ],
        },
      },
    };
    const todo = () => ({ comments_87654321: [] });
    const query = guardData({ todo_11111111: todo(), todo_22222222: todo(), todos_33333333: [todo(), todo()] }, twice, {
      a: 1,
      b: 3,
    }) as any;
    // The compiler passes where the receiver is inside the fragment: here the fragment's own object.
    const read = (todo: any, args: Record<string, unknown>) =>
      todo[
        verifyArguments(
          todo,
          'comments_87654321',
          [['Detail_todo', '']],
          Object.keys(args).flatMap((key) => [key, key]),
          args,
        )
      ];
    expect(read(query.todo_11111111, { first: 1, size: 2 })).toEqual([]);
    expect(read(query.todo_22222222, { first: 3 })).toEqual([]);
    expect(read(query.todos_33333333[1], { first: 5 })).toEqual([]);
    expect(() => read(query.todo_11111111, { first: 3 })).toThrow(
      /at todo_11111111 with first = 3, but TwiceQuery was started with \$a = 1 for it/,
    );
    expect(() => read(query.todo_22222222, { first: 1 })).toThrow(
      /with first = 1, but TwiceQuery was started with \$b = 3 for it/,
    );
    expect(() => read(query.todos_33333333[0], { first: 1 })).toThrow(
      /at todos_33333333\.0 with first = 1, but TwiceQuery was started with 5 for it/,
    );
    // An argument every spread binds alike is checked wherever the data is.
    expect(() => read(query.todo_22222222, { size: 4 })).toThrow(
      /with size = 4, but TwiceQuery was started with 2 for it/,
    );
  });

  it('tells spreads apart by the spread path followed by the place of the receiver, not by the longest prefix', () => {
    // detail(todo, $a) and detail(todo.author.todos[0], $b), where detail reads todo.author.todos[0].comments({ first }).
    const nested: OperationArtifact = {
      kind: 'query',
      name: 'NestedQuery',
      id: 'nested',
      verify: {
        spreads: {
          Detail_todo: [
            { path: ['todo_1'], args: { first: { variable: 'a' } } },
            { path: ['todo_1', 'author', 'todos'], args: { first: { variable: 'b' } } },
          ],
        },
      },
    };
    const inner = { comments_2: [] };
    const outer = { comments_2: [], author: { todos: [inner] } };
    const query = guardData({ todo_1: { author: { todos: [outer] } } }, nested, { a: 1, b: 3 }) as any;
    const read = (todo: any, first: number, places = ['author.todos']) =>
      todo[verifyArguments(todo, 'comments_2', [['Detail_todo', ...places]], ['first', 'first'], { first })];
    const first = query.todo_1.author.todos[0];
    expect(read(first, 1)).toEqual([]);
    expect(read(first.author.todos[0], 3)).toEqual([]);
    expect(() => read(first, 3)).toThrow(
      /at todo_1\.author\.todos\.0 with first = 3, but NestedQuery was started with \$a = 1 for it/,
    );
    expect(() => read(first.author.todos[0], 1)).toThrow(
      /with first = 1, but NestedQuery was started with \$b = 3 for it/,
    );
    // Two places that fit spreads binding different values, or no place: the check skips rather than guess.
    expect(read(first, 3, ['', 'author.todos'])).toEqual([]);
    expect(read(first, 3, [])).toEqual([]);
  });

  it('is a plain read of the key on data the guard does not wrap, and leaves nothing behind for later reads', async () => {
    const plain = { todos_12345678: [] };
    expect(
      plain[
        verifyArguments(plain, 'todos_12345678', ['FilteredQuery'], ['filter', 'filter'], {
          filter: null,
        }) as 'todos_12345678'
      ],
    ).toEqual([]);
    const guarded = data();
    expect(guarded.toJSON).toBeUndefined();
    expect(guarded.todos_12345678).toHaveLength(1);
    // A check on a copy is not claimed by the next read of the same key, on guarded data, in the same task.
    void plain[
      verifyArguments(plain, 'todos_12345678', ['FilteredQuery'], ['filter', 'filter'], {
        filter: null,
      }) as 'todos_12345678'
    ];
    expect(guarded.todos_12345678).toHaveLength(1);
    await Promise.resolve();
    expect(data().todos_12345678).toHaveLength(1);
    setRuntimeGuard(false);
    expect(read({ filter: null })).toHaveLength(1);
    setRuntimeGuard(true);
  });

  it('compares with the variables as they were sent, when a value is changed in place afterwards', () => {
    const filter = { done: false };
    const query = guardData({ todos_12345678: [] }, filtered, { filter }) as any;
    filter.done = true;
    expect(
      () => query[verifyArguments(query, 'todos_12345678', ['FilteredQuery'], ['filter', 'filter'], { filter })],
    ).toThrow('with filter = {"done":true}, but FilteredQuery was started with $filter = {"done":false} for it');
    const sent = sentVariables({ filter: { done: false } });
    expect(sent).toEqual({ filter: { done: false } });
  });

  it('compares values as the request sends them: a Date changed in place afterwards is caught', () => {
    const since = new Date('2025-01-01T00:00:00Z');
    const query = guardData({ todos_12345678: [] }, filtered, {
      since,
      filter: { after: new Date('2025-02-01T00:00:00Z') },
    }) as any;
    const check = () =>
      query[
        verifyArguments(query, 'todos_12345678', ['FilteredQuery'], ['since', 'since', 'filter', 'filter'], {
          since,
          filter: { after: new Date('2025-02-01T00:00:00Z') },
        })
      ];
    expect(check()).toEqual([]);
    since.setUTCDate(2);
    expect(check).toThrow(
      'with since = "2025-01-02T00:00:00.000Z", but FilteredQuery was started with $since = "2025-01-01T00:00:00.000Z" for it',
    );
    // Anything with toJSON is compared by what it writes; undefined entries are left out, as in JSON.
    const money = { amount: 1, toJSON: () => '1 EUR' };
    const sent = sentVariables({ price: money, tags: [undefined, 'a'], filter: { done: undefined } });
    expect(sent).toEqual({ price: '1 EUR', tags: [null, 'a'], filter: {} });
    money.amount = 2;
    expect(sent.price).toBe('1 EUR');
  });

  it('compares exactly what urql writes into the request: holes in lists, toJSON called without a key', () => {
    const sparse: unknown[] = [];
    sparse[1] = 'a';
    const wire = (value: unknown) => JSON.parse(stringifyVariables(value));
    const ids = guardData({ todos_12345678: [] }, filtered, { ids: sparse }) as any;
    expect(
      ids[verifyArguments(ids, 'todos_12345678', ['FilteredQuery'], ['ids', 'ids'], { ids: [null, 'a'] })],
    ).toEqual([]);
    // urql calls toJSON() without a key, whatever the argument or variable is named.
    const scalar = { toJSON: (key?: string) => key ?? 'wire' };
    expect(sentVariables({ scalar })).toEqual(wire({ scalar }));
    const keyed = guardData({ todos_12345678: [] }, filtered, { scalar }) as any;
    expect(
      keyed[verifyArguments(keyed, 'todos_12345678', ['FilteredQuery'], ['arg', 'scalar'], { arg: scalar })],
    ).toEqual([]);
    // A class instance without fields of its own is sent as an identity of its own: another one differs.
    class Token {}
    const token = new Token();
    const tokens = guardData({ todos_12345678: [] }, filtered, { token }) as any;
    expect(tokens[verifyArguments(tokens, 'todos_12345678', ['FilteredQuery'], ['token', 'token'], { token })]).toEqual(
      [],
    );
    expect(
      () =>
        tokens[
          verifyArguments(tokens, 'todos_12345678', ['FilteredQuery'], ['token', 'token'], { token: new Token() })
        ],
    ).toThrow(/with token = /);
  });

  it('compares numbers as they are sent: -0 is 0, NaN is NaN', () => {
    const query = guardData({ todos_12345678: [] }, filtered, { limit: 0, ratio: NaN }) as any;
    expect(
      query[
        verifyArguments(query, 'todos_12345678', ['FilteredQuery'], ['limit', 'limit', 'ratio', 'ratio'], {
          limit: -0,
          ratio: NaN,
        })
      ],
    ).toEqual([]);
  });

  it('expects the default of a variable definition for a variable that was left out', () => {
    const defaulted: OperationArtifact = {
      ...filtered,
      verify: { defaults: { n: 2 }, fragments: { Row_todo: { first: { variable: 'n' } } } },
    };
    const query = guardData({ todos_12345678: [{ comments_87654321: [] }] }, defaulted, {}) as any;
    const todo = query.todos_12345678[0];
    expect(todo[verifyArguments(todo, 'comments_87654321', ['Row_todo'], ['first', 'first'], { first: 2 })]).toEqual(
      [],
    );
    expect(
      () => todo[verifyArguments(todo, 'comments_87654321', ['Row_todo'], ['first', 'first'], { first: 3 })],
    ).toThrow('with first = 3, but FilteredQuery was started with $n = 2 for it');
    expect(query[verifyArguments(query, 'todos_12345678', ['FilteredQuery'], ['n', 'n'], { n: 2 })]).toHaveLength(1);
    // null is a value of its own, not a variable left out.
    const nulled = guardData({ todos_12345678: [] }, defaulted, { n: null }) as any;
    expect(() => nulled[verifyArguments(nulled, 'todos_12345678', ['FilteredQuery'], ['n', 'n'], { n: 2 })]).toThrow(
      'with $n = null for it',
    );
  });

  // A refetch keeps the objects it leaves as they were (same-objects.ts): one object, handed out by both answers.
  it("takes an object two answers of one request share as the newer answer's, and as either's for other variables", () => {
    const todo = { __typename: 'Todo', comments_87654321: [] };
    const arguments_: OperationArtifact = {
      ...filtered,
      verify: { fragments: { Row_todo: { first: { variable: 'n' } } } },
    };
    const first = guardData({ todos: [todo] }, arguments_, { n: 1 }) as any;
    const row = first.todos[0];
    markStale(first, true);
    // While its answer was kept for other arguments a missing field was no error; it is one in the newer answer.
    expect(row.text).toBeUndefined();
    const second = guardData({ todos: [{ __typename: 'Todo' }, todo] }, arguments_, { n: 1 }) as any;
    expect(second.todos[1]).toBe(row);
    expect(() => row.text).toThrow('at todos.1,');
    // Reached by another request too: either's arguments pass, others do not.
    const other = guardData({ todos: [todo] }, arguments_, { n: 2 }) as any;
    expect(other.todos[0]).toBe(row);
    const read = (n: number) =>
      row[verifyArguments(row, 'comments_87654321', ['Row_todo'], ['first', 'first'], { first: n })];
    expect([read(1), read(2)]).toEqual([[], []]);
    expect(() => read(3)).toThrow();
  });
});
