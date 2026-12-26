/**
 * A mutation whose variables hold a temporary key (`temporaryId()`, the key of a row an insert still shows) waits
 * until that insert is answered, and is sent with the server's key in its place: never with the temporary one. Its
 * own optimistic effect shows at once. When the insert fails, or its answer has no object to take the key from, the
 * waiting mutation is not sent and its call rejects. One compiled project, run on React and Preact, with urql's
 * document cache and Graphcache, against graphql-js holding every mutation until the test answers it, in any order.
 * Every operation that reaches the exchanges is recorded: none may carry a temporary key, and no request is extra.
 */
import { rmSync } from 'node:fs';
import { cacheExchange as documentCache, Client, fetchExchange, mapExchange } from '@urql/core';
import { Window } from 'happy-dom';
import { buildSchema, graphql } from 'graphql';
import { afterAll, describe, expect, it } from 'vitest';
import { normalizedCache as graphcache } from '../src/graphcache.ts';
import { afterCacheExchange } from '../src/index.ts';
import { quiet, until } from './scenarios.ts';
import { build, scratch, viewOf, type Framework } from './compiled-project.ts';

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
type Query { todos(tag: String!): [Todo!]! groups: [Group!]! }
type Group { id: ID! name: String! items: [Todo!]! }
type Todo { id: ID! text: String! done: Boolean! }
type Payload { todo: Todo errors: [String!]! }
input MoveInput { todoId: ID! groupId: ID! }
input TagInput { todoIds: [ID!]! tag: String! }
type Mutation {
  addTodo(tag: String!, text: String!): Todo!
  saveTodo(tag: String!, text: String!): Payload!
  quickAdd(tag: String!, text: String!): Boolean!
  renameTodo(id: ID!, text: String!): Todo!
  toggleTodo(id: ID!): Todo!
  removeTodo(id: ID!): Boolean!
  moveTodo(input: MoveInput!): Todo!
  tagTodos(input: TagInput!): [Todo!]!
  addGroup(name: String!): Group!
  addItem(groupId: ID!, text: String!): Todo!
}
`;

const files: Record<string, string> = {
  'List.tsx': `import { startMutation, startQuery, temporaryId, useAction } from './graphql';
export const handles: Record<string, (...args: any[]) => Promise<unknown>> = {};
export function Screen() {
  const query = startQuery();
  const mutation = startMutation();
  const todos = query.todos({ tag: 'a' });
  handles.add = (text: string) => mutation.addTodo({ tag: 'a', text }, { insert: { into: query.todos({ tag: 'a' }), value: { id: temporaryId(), text, done: false } } });
  handles.addNoRefetch = (text: string) => mutation.addTodo({ tag: 'a', text }, { insert: { into: query.todos({ tag: 'a' }), value: { id: temporaryId(), text, done: false } }, refetch: false });
  handles.save = (text: string) => mutation.saveTodo({ tag: 'a', text }, { insert: { into: query.todos({ tag: 'a' }), value: { id: temporaryId(), text, done: false } }, refetch: false });
  handles.quickAdd = (text: string) => mutation.quickAdd({ tag: 'a', text }, { insert: { into: query.todos({ tag: 'a' }), value: { id: temporaryId(), text, done: false } } });
  handles.remove = (i: number) => { const todo = todos[i]!; return mutation.removeTodo({ id: todo.id }, { remove: todo }); };
  handles.removeNoRefetch = (i: number) => { const todo = todos[i]!; return mutation.removeTodo({ id: todo.id }, { remove: todo, refetch: false }); };
  handles.removeByKey = (id: string) => mutation.removeTodo({ id }, { remove: { __typename: 'Todo', id }, refetch: false });
  handles.rename = (i: number, text: string) => { const todo = todos[i]!; return mutation.renameTodo({ id: todo.id, text }, { optimistic: { id: todo.id, text } }); };
  handles.renameById = (id: string, text: string) => mutation.renameTodo({ id, text }, { optimistic: { id, text } });
  handles.toggleNoRefetch = (i: number) => { const todo = todos[i]!; return mutation.toggleTodo({ id: todo.id }, { optimistic: { id: todo.id, done: !todo.done }, refetch: false }); };
  handles.move = (i: number) => { const todo = todos[i]!; return mutation.moveTodo({ input: { todoId: todo.id, groupId: 'g1' } }, { refetch: false }); };
  handles.tagAll = () => mutation.tagTodos({ input: { todoIds: todos.map((todo) => todo.id), tag: 'x' } }, { refetch: false });
  handles.idOf = async (i: number) => todos[i]!.id;
  const [renameLater, , failure] = useAction(async (i: number) => { const todo = todos[i]!; return (await mutation.renameTodo({ id: todo.id, text: 'acted' }, { optimistic: { id: todo.id, text: 'acted' } })).text; });
  handles.renameLater = renameLater;
  return <p>L[{todos.map((todo) => todo.text + (todo.done ? '+' : '-')).join(',')}]{failure ? 'E[' + failure.message + ']' : ''}</p>;
}
`,
  'Adder.tsx': `import { startMutation, startQuery } from './graphql';
export const handles: Record<string, (...args: any[]) => Promise<unknown>> = {};
export function Screen() {
  const query = startQuery();
  const mutation = startMutation();
  const todos = query.todos({ tag: 'a' });
  handles.rename = (i: number, text: string) => { const todo = todos[i]!; return mutation.renameTodo({ id: todo.id, text }, { optimistic: { id: todo.id, text } }); };
  return <p>A[{todos.length}]</p>;
}
`,
  'Groups.tsx': `import { startMutation, startQuery, temporaryId } from './graphql';
export const handles: Record<string, (...args: any[]) => Promise<unknown>> = {};
export function Screen() {
  const query = startQuery();
  const mutation = startMutation();
  const groups = query.groups;
  handles.addGroup = (name: string) => mutation.addGroup({ name }, { insert: { into: query.groups, value: { id: temporaryId(), name, items: [] }, at: 'end' }, refetch: false });
  handles.addItem = (g: number, text: string) => { const group = groups[g]!; return mutation.addItem({ groupId: group.id, text }, { insert: { into: group.items, value: { id: temporaryId(), text, done: false }, at: 'end' }, refetch: false }); };
  handles.renameItem = (g: number, i: number, text: string) => { const todo = groups[g]!.items[i]!; return mutation.renameTodo({ id: todo.id, text }, { optimistic: { id: todo.id, text }, refetch: false }); };
  return <p>G[{groups.map((group) => group.name + ':' + group.items.map((todo) => todo.text).join('/')).join(',')}]</p>;
}
`,
  'index.tsx': `export * as List from './List';
export * as Adder from './Adder';
export * as Groups from './Groups';
`,
};

const schema = buildSchema(sdl);
type Mode = 'ok' | 'fail' | 'null';
interface Row {
  id: string;
  text: string;
  done: boolean;
  tags: string[];
}

/** graphql-js over todos and groups: every mutation waits until the test answers it (`answer`), in any order. */
function server() {
  let todos: Row[] = [
    { id: 't1', text: 'one', done: false, tags: ['a'] },
    { id: 't2', text: 'two', done: false, tags: ['a'] },
  ];
  const groups = [{ id: 'g1', name: 'home', items: [] as string[] }];
  let made = 0;
  /** Each mutation as it arrived: its root field and its arguments as the server received them. */
  const held: { name: string; args: Record<string, unknown>; open?: (mode: Mode) => void; answered?: Mode }[] = [];
  const requests: string[] = [];
  const find = (id: string) => todos.find((todo) => todo.id === id);
  const todoOf = (todo: Row) => ({ id: todo.id, text: todo.text, done: todo.done });
  const gate = (name: string, args: Record<string, unknown>, effect: () => unknown, empty?: () => unknown) =>
    new Promise((resolve, reject) => {
      const entry: (typeof held)[number] = { name, args: JSON.parse(JSON.stringify(args)) };
      entry.open = (mode) => {
        entry.answered = mode;
        if (mode === 'fail') reject(new Error(`${name} refused`));
        else resolve(mode === 'null' ? empty!() : effect());
      };
      held.push(entry);
    });
  const add = (tag: string, text: string) => {
    const todo = { id: `s${++made}`, text: `S:${text}`, done: false, tags: [tag] };
    todos = [todo, ...todos];
    return todoOf(todo);
  };
  const rootValue = {
    todos: ({ tag }: { tag: string }) => todos.filter((todo) => todo.tags.includes(tag)).map(todoOf),
    groups: () =>
      groups.map((group) => ({ id: group.id, name: group.name, items: group.items.map((id) => todoOf(find(id)!)) })),
    addTodo: (args: { tag: string; text: string }) => gate('addTodo', args, () => add(args.tag, args.text)),
    saveTodo: (args: { tag: string; text: string }) =>
      gate(
        'saveTodo',
        args,
        () => ({ todo: add(args.tag, args.text), errors: [] }),
        () => ({ todo: null, errors: ['bad'] }),
      ),
    quickAdd: (args: { tag: string; text: string }) => gate('quickAdd', args, () => (add(args.tag, args.text), true)),
    renameTodo: (args: { id: string; text: string }) =>
      gate('renameTodo', args, () => {
        const todo = find(args.id);
        if (!todo) return null;
        todo.text = `${args.text.toUpperCase()}!`;
        return todoOf(todo);
      }),
    toggleTodo: (args: { id: string }) =>
      gate('toggleTodo', args, () => {
        const todo = find(args.id);
        if (!todo) return null;
        todo.done = !todo.done;
        return todoOf(todo);
      }),
    removeTodo: (args: { id: string }) =>
      gate('removeTodo', args, () => {
        const had = !!find(args.id);
        todos = todos.filter((todo) => todo.id !== args.id);
        return had;
      }),
    moveTodo: (args: { input: { todoId: string } }) =>
      gate('moveTodo', args, () => (find(args.input.todoId) ? todoOf(find(args.input.todoId)!) : null)),
    tagTodos: (args: { input: { todoIds: string[] } }) =>
      gate('tagTodos', args, () => args.input.todoIds.flatMap((id) => (find(id) ? [todoOf(find(id)!)] : []))),
    addGroup: (args: { name: string }) =>
      gate('addGroup', args, () => {
        const group = { id: `g${groups.length + 1}`, name: `S:${args.name}`, items: [] };
        groups.push(group);
        return { ...group };
      }),
    addItem: (args: { groupId: string; text: string }) =>
      gate('addItem', args, () => {
        const group = groups.find((each) => each.id === args.groupId);
        if (!group) return null;
        const todo = { id: `s${++made}`, text: `S:${args.text}`, done: false, tags: [] };
        todos = [...todos, todo];
        group.items.push(todo.id);
        return todoOf(todo);
      }),
  };
  const fetch = async (_url: unknown, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as { query: string; variables?: Record<string, unknown> };
    const mutation = body.query.trimStart().startsWith('mutation');
    const name = /(?:query|mutation)\s+(\w+)/.exec(body.query)?.[1] ?? '?';
    requests.push(`${mutation ? 'M' : 'Q'}:${name}`);
    const result = await graphql({ schema, source: body.query, variableValues: body.variables, rootValue });
    return new Response(JSON.stringify(result), { headers: { 'content-type': 'application/json' } });
  };
  /** The arguments of each mutation of the field that arrived, in the order they did. */
  const sent = (name: string) => held.filter((entry) => entry.name === name).map((entry) => entry.args);
  /** Answers the first unanswered mutation of the field, once it arrived. */
  const answer = async (name: string, mode: Mode = 'ok') => {
    await until(() =>
      expect(
        held.some((entry) => entry.name === name && !entry.answered),
        `${name} did not arrive; arrived: ${held.map((entry) => entry.name).join(',')}`,
      ).toBe(true),
    );
    held.find((entry) => entry.name === name && !entry.answered)!.open!(mode);
  };
  return { fetch, requests, held, sent, answer, todos: () => todos };
}

const CACHES = ['document cache', 'Graphcache'] as const;
const TEMPORARY = /tactiql:temporary:/;

describe.each<Framework>(['react', 'preact'])('a mutation that names a row an insert still shows (%s)', (framework) => {
  let built: Awaited<ReturnType<typeof build>> | undefined;
  const project = async () =>
    (built ??= await build('temporary-keys', framework, sdl, files, 'index.tsx', {}, ['TACTIQL1360']));

  /** Mounts the screens on a new client and server; `operations` are the mutations' variables as they reached the exchanges. */
  async function mount(cache: (typeof CACHES)[number], screens: readonly ('List' | 'Adder' | 'Groups')[]) {
    const { exports } = await project();
    const api = server();
    const operations: { name: string; variables: unknown }[] = [];
    const record = mapExchange({
      onOperation: (operation) =>
        void (
          operation.kind === 'mutation' &&
          operations.push({
            name: /mutation\s+(\w+)/.exec(operation.query.loc?.source.body ?? '')?.[1] ?? '?',
            variables: operation.variables,
          })
        ),
    });
    const client = new Client({
      url: 'http://localhost/graphql',
      exchanges: [
        record,
        cache === 'Graphcache' ? graphcache(exports.graphcache ?? {}) : documentCache,
        afterCacheExchange(),
        fetchExchange,
      ],
      fetch: api.fetch as never,
      preferGetMethod: false,
    });
    const view = await viewOf(framework, window as never);
    const { h, bindings } = view;
    const shown = new Set(screens);
    const tree = () =>
      h(
        bindings.Provider,
        { value: client },
        h(
          bindings.QueryBoundary,
          { pending: 'loading' },
          ...[...shown].map((name) => h(exports[name].Screen, { key: name })),
        ),
      );
    view.render(tree());
    const warnings: string[] = [];
    const warn = console.warn;
    console.warn = (...args: unknown[]) => void warnings.push(args.join(' '));
    /** The functions a screen's last render handed out, by name (`handles('List').rename(0, 'text')`). */
    type Handles = Readonly<Record<string, any>>;
    const handles = (name: string): Handles =>
      new Proxy(exports[name].handles, {
        get: (target, key: string) =>
          target[key] ??
          (() => {
            throw new Error(`${name} has no handle ${key}`);
          }),
      });
    const L = () => /L\[([^\]]*)\]/.exec(view.text())?.[1];
    const G = () => /G\[([^\]]*)\]/.exec(view.text())?.[1];
    const trail = () =>
      `requests: ${api.requests.join(',')}; arrived: ${JSON.stringify(api.held.map((entry) => [entry.name, entry.args]))}; screen: ${view.text()}`;
    /** What a call came to: `ok <value>` or `rejected <message>`, once it settled. */
    const outcome = (call: Promise<unknown>) =>
      call.then(
        (value) => `ok ${JSON.stringify(value)}`,
        (error: Error) => `rejected ${error.message}`,
      );
    const close = () => {
      console.warn = warn;
      view.unmount();
    };
    const leave = (name: 'List' | 'Adder' | 'Groups') => {
      shown.delete(name);
      view.render(tree());
    };
    await until(() =>
      expect(
        screens.every((name) => view.text().includes(`${name[0]}[`)),
        trail(),
      ).toBe(true),
    );
    return { api, view, operations, warnings, handles, L, G, trail, outcome, close, leave };
  }

  describe.each(CACHES)('%s', (cache) => {
    it("a remove of the new row waits for the insert and is sent with the server's key (refetch: false): one request each", async () => {
      const run = await mount(cache, ['List']);
      try {
        const list = run.handles('List');
        const added = list.addNoRefetch('new');
        await until(() => expect(run.L(), run.trail()).toBe('new-,one-,two-'));
        const removed = list.removeNoRefetch(0);
        // Hidden at once; nothing sent while the insert waits for its answer.
        await until(() => expect(run.L(), run.trail()).toBe('one-,two-'));
        await quiet();
        expect(
          run.api.held.map((entry) => entry.name),
          run.trail(),
        ).toEqual(['addTodo']);
        await run.api.answer('addTodo');
        await run.api.answer('removeTodo');
        expect(await run.outcome(removed)).toBe('ok true');
        expect(await run.outcome(added)).toMatch(/^ok /);
        expect(run.api.sent('removeTodo'), run.trail()).toEqual([{ id: 's1' }]);
        await quiet();
        expect(run.L(), run.trail()).toBe('one-,two-');
        expect(run.api.todos().map((todo) => todo.id)).toEqual(['t1', 't2']);
        // Graphcache asks the list itself after a Todo it has not seen (the insert's), whatever refetch says.
        const asked = cache === 'Graphcache' ? ['Q:List_ScreenQuery'] : [];
        expect([...run.api.requests].sort(), run.trail()).toEqual([
          'M:List_addNoRefetch_addTodoMutation',
          'M:List_removeNoRefetch_removeTodoMutation',
          'Q:List_ScreenQuery',
          ...asked,
        ]);
        expect(run.operations.filter((operation) => TEMPORARY.test(JSON.stringify(operation.variables)))).toEqual([]);
        expect(run.warnings.filter((text) => /matched nothing on screen/.test(text))).toEqual([]);
      } finally {
        run.close();
      }
    });

    it("a rename of the new row (default refetch) waits, is sent with the server's key, and asks what a rename after the answer asks", async () => {
      // What the same two calls ask when the rename is called after the insert answered.
      const before = await mount(cache, ['List']);
      let expected: string[];
      try {
        const list = before.handles('List');
        list.add('new');
        await before.api.answer('addTodo');
        await until(() => expect(before.L(), before.trail()).toBe('S:new-,one-,two-'));
        await quiet();
        const renamed = list.rename(0, 'renamed');
        await before.api.answer('renameTodo');
        await renamed;
        await until(() => expect(before.L(), before.trail()).toBe('RENAMED!-,one-,two-'));
        await quiet();
        expected = [...before.api.requests].sort();
      } finally {
        before.close();
      }
      const run = await mount(cache, ['List']);
      try {
        const list = run.handles('List');
        list.add('new');
        await until(() => expect(run.L(), run.trail()).toBe('new-,one-,two-'));
        const renamed = list.rename(0, 'renamed');
        await until(() => expect(run.L(), run.trail()).toBe('renamed-,one-,two-'));
        await run.api.answer('addTodo');
        // The rename shows until its own answer: the row is the server's, with the written text.
        await until(() => expect(run.L(), run.trail()).toBe('renamed-,one-,two-'));
        await run.api.answer('renameTodo');
        expect(await run.outcome(renamed)).toMatch(/^ok .*"id":"s1".*"text":"RENAMED!"/);
        expect(run.api.sent('renameTodo'), run.trail()).toEqual([{ id: 's1', text: 'renamed' }]);
        await until(() => expect(run.L(), run.trail()).toBe('RENAMED!-,one-,two-'));
        await quiet();
        expect(run.L(), run.trail()).toBe('RENAMED!-,one-,two-');
        expect([...run.api.requests].sort(), run.trail()).toEqual(expected);
        expect(run.operations.filter((operation) => TEMPORARY.test(JSON.stringify(operation.variables)))).toEqual([]);
        expect(run.warnings.filter((text) => /matched nothing on screen/.test(text))).toEqual([]);
      } finally {
        run.close();
      }
    });

    it("a toggle of the new row (refetch: false), answered after the insert, shows the server's row toggled", async () => {
      const run = await mount(cache, ['List']);
      try {
        const list = run.handles('List');
        list.addNoRefetch('new');
        await until(() => expect(run.L(), run.trail()).toBe('new-,one-,two-'));
        const toggled = list.toggleNoRefetch(0);
        await until(() => expect(run.L(), run.trail()).toBe('new+,one-,two-'));
        await run.api.answer('addTodo');
        await run.api.answer('toggleTodo');
        expect(await run.outcome(toggled)).toMatch(/^ok .*"done":true.*"id":"s1"/);
        await until(() => expect(run.L(), run.trail()).toBe('S:new+,one-,two-'));
        expect(
          run.api.requests.filter((request) => request.startsWith('Q:')),
          run.trail(),
        ).toEqual(cache === 'Graphcache' ? ['Q:List_ScreenQuery', 'Q:List_ScreenQuery'] : ['Q:List_ScreenQuery']);
        expect(run.warnings.filter((text) => /matched nothing on screen/.test(text))).toEqual([]);
      } finally {
        run.close();
      }
    });

    it('keys at any depth of the variables are replaced: an input object, a list of keys', async () => {
      const run = await mount(cache, ['List']);
      try {
        const list = run.handles('List');
        list.addNoRefetch('new');
        await until(() => expect(run.L(), run.trail()).toBe('new-,one-,two-'));
        const moved = list.move(0);
        const tagged = list.tagAll();
        await quiet();
        expect(
          run.api.held.map((entry) => entry.name),
          run.trail(),
        ).toEqual(['addTodo']);
        await run.api.answer('addTodo');
        await run.api.answer('moveTodo');
        await run.api.answer('tagTodos');
        await Promise.all([moved, tagged]);
        expect(run.api.sent('moveTodo')).toEqual([{ input: { todoId: 's1', groupId: 'g1' } }]);
        expect(run.api.sent('tagTodos')).toEqual([{ input: { todoIds: ['s1', 't1', 't2'], tag: 'x' } }]);
        expect(run.operations.filter((operation) => TEMPORARY.test(JSON.stringify(operation.variables)))).toEqual([]);
      } finally {
        run.close();
      }
    });

    it('the insert fails: the waiting mutation is not sent, its call rejects saying why, its value goes, and useAction holds the error', async () => {
      const run = await mount(cache, ['List']);
      try {
        const list = run.handles('List');
        const added = list.add('new');
        await until(() => expect(run.L(), run.trail()).toBe('new-,one-,two-'));
        const renamed = list.rename(0, 'renamed');
        const acted = list.renameLater(0);
        await until(() => expect(run.L(), run.trail()).toBe('acted-,one-,two-'));
        await run.api.answer('addTodo', 'fail');
        expect(await run.outcome(added)).toMatch(/^rejected .*addTodo refused/);
        const said = await run.outcome(renamed);
        expect(said).toMatch(
          /^rejected tactiql: List_rename_renameTodoMutation was not sent: tactiql:temporary:\d+ is the key of the row List_add_addTodoMutation inserts, which failed\./,
        );
        expect(await acted).toBeUndefined();
        await until(() => expect(run.L(), run.trail()).toBe('one-,two-'));
        expect(run.view.text()).toMatch(/E\[tactiql: List_\w+_renameTodoMutation was not sent: .*failed/);
        await quiet();
        expect(
          run.api.held.map((entry) => entry.name),
          run.trail(),
        ).toEqual(['addTodo']);
        expect(
          run.api.requests.filter((request) => request.startsWith('M:')),
          run.trail(),
        ).toEqual(['M:List_add_addTodoMutation']);
      } finally {
        run.close();
      }
    });

    it("the insert's answer has no object to take the key from (a payload with null, a Boolean): the same, saying so", async () => {
      const run = await mount(cache, ['List']);
      try {
        const list = run.handles('List');
        list.save('new');
        await until(() => expect(run.L(), run.trail()).toBe('new-,one-,two-'));
        const renamed = list.rename(0, 'renamed');
        await run.api.answer('saveTodo', 'null');
        expect(await run.outcome(renamed)).toMatch(
          /^rejected tactiql: List_rename_renameTodoMutation was not sent: tactiql:temporary:\d+ is the key of the row List_save_saveTodoMutation inserts, which answered with no Todo to take the server's key from\./,
        );
        await until(() => expect(run.L(), run.trail()).toBe('one-,two-'));
        list.quickAdd('quick');
        await until(() => expect(run.L(), run.trail()).toBe('quick-,one-,two-'));
        const removed = list.removeNoRefetch(0);
        await until(() => expect(run.L(), run.trail()).toBe('one-,two-'));
        await run.api.answer('quickAdd');
        expect(await run.outcome(removed)).toMatch(
          /^rejected tactiql: List_removeNoRefetch_removeTodoMutation was not sent: tactiql:temporary:\d+ is the key of the row List_quickAdd_quickAddMutation inserts, which answered with no Todo to take the server's key from\./,
        );
        await quiet();
        expect(
          run.api.held.map((entry) => entry.name),
          run.trail(),
        ).toEqual(['saveTodo', 'quickAdd']);
        // The row the remove hid is back: the remove was not sent, and the list (asked after quickAdd) has it.
        await until(() => expect(run.L(), run.trail()).toBe('S:quick-,one-,two-'));
      } finally {
        run.close();
      }
    });

    it('several waiting on one insert are sent in the order they were called; one naming two inserts waits for both', async () => {
      const run = await mount(cache, ['List']);
      try {
        const list = run.handles('List');
        list.addNoRefetch('new');
        await until(() => expect(run.L(), run.trail()).toBe('new-,one-,two-'));
        const calls = [list.rename(0, 'renamed'), list.toggleNoRefetch(0), list.removeNoRefetch(0)];
        await until(() => expect(run.L(), run.trail()).toBe('one-,two-'));
        await run.api.answer('addTodo');
        await until(() =>
          expect(
            run.api.held.map((entry) => entry.name),
            run.trail(),
          ).toEqual(['addTodo', 'renameTodo', 'toggleTodo', 'removeTodo']),
        );
        expect([run.api.sent('renameTodo'), run.api.sent('toggleTodo'), run.api.sent('removeTodo')]).toEqual([
          [{ id: 's1', text: 'renamed' }],
          [{ id: 's1' }],
          [{ id: 's1' }],
        ]);
        for (const name of ['toggleTodo', 'renameTodo', 'removeTodo']) await run.api.answer(name);
        await Promise.all(calls);
        await until(() => expect(run.L(), run.trail()).toBe('one-,two-'));

        list.addNoRefetch('aa');
        list.addNoRefetch('bb');
        await until(() => expect(run.L(), run.trail()).toBe('bb-,aa-,one-,two-'));
        const tagged = list.tagAll();
        // Answered in the reverse order of the calls: the tag waits for both.
        await until(() => expect(run.api.held.filter((entry) => entry.name === 'addTodo').length).toBe(3));
        const second = run.api.held.filter((entry) => entry.name === 'addTodo')[2]!;
        const first = run.api.held.filter((entry) => entry.name === 'addTodo')[1]!;
        expect([first.args.text, second.args.text]).toEqual(['aa', 'bb']);
        second.open!('ok');
        await quiet();
        expect(run.api.sent('tagTodos'), run.trail()).toEqual([]);
        first.open!('ok');
        await run.api.answer('tagTodos');
        await tagged;
        expect(run.api.sent('tagTodos')).toEqual([{ input: { todoIds: ['s2', 's3', 't1', 't2'], tag: 'x' } }]);
        expect(run.operations.filter((operation) => TEMPORARY.test(JSON.stringify(operation.variables)))).toEqual([]);
      } finally {
        run.close();
      }
    });

    it('a chain: a group inserted, an item inserted into it, the item renamed, each sent with the key the one before was given', async () => {
      const run = await mount(cache, ['Groups']);
      try {
        const groups = run.handles('Groups');
        const group = groups.addGroup('work');
        await until(() => expect(run.G(), run.trail()).toBe('home:,work:'));
        const item = groups.addItem(1, 'task');
        await until(() => expect(run.G(), run.trail()).toBe('home:,work:task'));
        const renamed = groups.renameItem(1, 0, 'renamed');
        await quiet();
        expect(
          run.api.held.map((entry) => entry.name),
          run.trail(),
        ).toEqual(['addGroup']);
        await run.api.answer('addGroup');
        await run.api.answer('addItem');
        await run.api.answer('renameTodo');
        await Promise.all([group, item, renamed]);
        expect(run.api.sent('addItem')).toEqual([{ groupId: 'g2', text: 'task' }]);
        expect(run.api.sent('renameTodo')).toEqual([{ id: 's1', text: 'renamed' }]);
        expect(run.operations.filter((operation) => TEMPORARY.test(JSON.stringify(operation.variables)))).toEqual([]);
      } finally {
        run.close();
      }
    });

    it("a temporary key kept from before its insert answered is sent as the server's key at once; one no insert made is sent as it is, with a warning", async () => {
      const run = await mount(cache, ['List']);
      try {
        const list = run.handles('List');
        // A fresh client, no insert yet (a key kept across a reload): sent as it is, and said so.
        const reloaded = 'tactiql:temporary:999999';
        const early = list.renameById(reloaded, 'early');
        await until(() => expect(run.api.sent('renameTodo')).toEqual([{ id: reloaded, text: 'early' }]));
        expect(run.warnings.filter((text) => text.includes(reloaded) && text.includes('temporaryId()'))).toHaveLength(
          1,
        );
        await run.api.answer('renameTodo');
        expect(await run.outcome(early)).toMatch(/^rejected/);
        list.addNoRefetch('new');
        await until(() => expect(run.L(), run.trail()).toBe('new-,one-,two-'));
        const kept = (await list.idOf(0)) as string;
        expect(kept).toMatch(TEMPORARY);
        await run.api.answer('addTodo');
        await until(() => expect(run.L(), run.trail()).toBe('S:new-,one-,two-'));
        const renamed = list.renameById(kept, 'later');
        await until(() => expect(run.api.sent('renameTodo').slice(1)).toEqual([{ id: 's1', text: 'later' }]));
        await run.api.answer('renameTodo');
        await renamed;
        const made = `tactiql:temporary:${Number(/\d+$/.exec(kept)![0]) + 1000}`;
        const lone = list.renameById(made, 'lone');
        await until(() => expect(run.api.sent('renameTodo')).toHaveLength(3));
        expect(run.api.sent('renameTodo')[2]).toEqual({ id: made, text: 'lone' });
        expect(run.warnings.filter((text) => text.includes(made) && text.includes('temporaryId()'))).toEqual([
          `tactiql: List_renameById_renameTodoMutation is sent with ${made}, a key from temporaryId() of no insert that runs or was answered: the server has no object with that key.`,
        ]);
        await run.api.answer('renameTodo');
        expect(await run.outcome(lone)).toMatch(/^rejected/);
      } finally {
        run.close();
      }
    });

    it('the component that called unmounts while its mutation waits: the mutation is still sent', async () => {
      const run = await mount(cache, ['List', 'Adder']);
      try {
        run.handles('List').addNoRefetch('new');
        await until(() => expect(run.L(), run.trail()).toBe('new-,one-,two-'));
        const renamed = run.handles('Adder').rename(0, 'renamed');
        await until(() => expect(run.L(), run.trail()).toBe('renamed-,one-,two-'));
        run.leave('Adder');
        await run.api.answer('addTodo');
        await run.api.answer('renameTodo');
        expect(await run.outcome(renamed)).toMatch(/^ok .*"id":"s1".*"text":"RENAMED!"/);
        expect(run.api.sent('renameTodo')).toEqual([{ id: 's1', text: 'renamed' }]);
        await until(() => expect(run.L(), run.trail()).toBe('RENAMED!-,one-,two-'));
      } finally {
        run.close();
      }
    });

    it('a second remove of a row a running remove hides does not warn that it matched nothing', async () => {
      const run = await mount(cache, ['List']);
      try {
        const list = run.handles('List');
        const first = list.removeByKey('t1');
        await until(() => expect(run.L(), run.trail()).toBe('two-'));
        const second = list.removeByKey('t1');
        await run.api.answer('removeTodo', 'fail');
        await run.api.answer('removeTodo');
        await Promise.allSettled([first, second]);
        await until(() => expect(run.L(), run.trail()).toBe('two-'));
        expect(run.warnings.filter((text) => /matched nothing on screen/.test(text))).toEqual([]);
      } finally {
        run.close();
      }
    });
  });
});
