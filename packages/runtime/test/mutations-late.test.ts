/**
 * The store of mutations, subscription events and `api.accept()` (optimistic.ts) loads where the
 * app uses one (`installMutations()`, which the compiler writes in the module). Loaded after
 * queries mounted (the chunk of a lazy route), it decides for the views mounted before it, and for
 * a view that left before it loaded, as it does when it was there from the start: the same screen,
 * the same requests. It keeps each client's state apart, on a server too.
 *
 * React only: the registry and the store are below the bindings, which call them alike.
 */
import { cacheExchange, fetchExchange, subscriptionExchange, type Client } from '@urql/core';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Window } from 'happy-dom';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import { build, scratch } from './compiled-project.ts';
import { CONFIG, createServer, SDL, type Sent } from './later-mount.ts';
import { until } from './scenarios.ts';

const window = new Window({ url: 'http://localhost/' });
for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event'] as const) {
  Object.defineProperty(globalThis, key, {
    value: key === 'window' ? window : window[key],
    configurable: true,
    writable: true,
  });
}
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false;
const react = await import('react');
const reactDOM = await import('react-dom/client');
const h = react.createElement as (...args: any[]) => any;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const FILES: Record<string, string> = {
  'Screen.tsx': `import { connect, defineQuery, startQuery } from './graphql';
export { connect };
export const byId = defineQuery((query, id: string) => query.todo({ id }));
/** A todo by id: what the toggle's result carries. */
export function ById({ id }: { id: string }) {
  const todo = startQuery().todo({ id });
  return <p>{todo ? \`\${todo.id} \${todo.text} \${todo.done ? 'done' : 'open'}\` : 'none'};</p>;
}
/** A todo's comments: a field the toggle's result does not carry, so the refetch rule asks again. */
export function Comments({ id }: { id: string }) {
  const todo = startQuery().todo({ id });
  return <p>comments: {todo ? \`\${todo.id} \${todo.done ? 'done' : 'open'} \${todo.comments.map((comment) => comment.body).join('/')}\` : '-'};</p>;
}
`,
  'Mutator.tsx': `import { startMutation } from './graphql';
export const handles: { toggle?: (id: string) => Promise<unknown> } = {};
export function Mutator() {
  const mutation = startMutation();
  handles.toggle = (id) => mutation.toggle({ id }).then((todo) => todo?.done);
  return null;
}
`,
  'List.tsx': `import { startQuery } from './graphql';
/** Every todo's text: a list an insert adds to. */
export function List() {
  const todos = startQuery().todos;
  return <p>list: {todos.map((todo) => todo.text).join(', ')};</p>;
}
`,
  'Adder.tsx': `import { startMutation, startQuery, temporaryId } from './graphql';
export const adds: { add?: (text: string) => Promise<unknown> } = {};
/** Adds a todo at the end of the list, which shows it while the mutation runs. */
export function Adder() {
  const query = startQuery();
  const mutation = startMutation();
  adds.add = (text) => mutation.addTodo({ text }, { insert: { into: query.todos, value: { id: temporaryId(), text, done: false }, at: 'end' } });
  return <p>adder: {query.todos.length};</p>;
}
`,
  'Optimist.tsx': `import { startMutation } from './graphql';
export const optimist: { toggle?: (id: string, done: boolean) => Promise<unknown> } = {};
/** Toggles a todo, which shows done while the mutation runs. */
export function Optimist() {
  const mutation = startMutation();
  optimist.toggle = (id, done) => mutation.toggle({ id }, { optimistic: { id, done } });
  return null;
}
`,
  'Watch.tsx': `import { startSubscription } from './graphql';
export function Watch({ id }: { id: string }) {
  const changed = startSubscription().todoChanged({ id });
  return <p>watch: {changed ? changed.text : 'waiting'};</p>;
}
`,
  'Accept.tsx': `import type { connect } from './graphql';
export function accept(api: ReturnType<typeof connect>, result: unknown) {
  api.accept(result, { refetch: ['Todo'] });
}
`,
};

let out: string;
beforeAll(async () => {
  out = (await build('mutations-late', 'react', SDL, FILES, 'Screen.tsx', CONFIG)).out;
}, compileLimit(10));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

/** A fresh runtime (nothing installed) and the compiled modules on it: a module's import installs what it needs. */
async function fresh() {
  vi.resetModules();
  const load = (file: string) => import(pathToFileURL(join(out, file)).href) as Promise<Record<string, any>>;
  const screen = await load('Screen.tsx');
  const bindings = await import('../src/react.ts');
  const features = await import('../src/features.ts');
  const optimistic = await import('../src/optimistic.ts');
  const views = await import('../src/views.ts');
  const { normalizedCache } = await import('../src/graphcache.ts');
  return { load, screen, bindings, features, optimistic, views, normalizedCache };
}

const line = (sent: Sent) =>
  [
    sent.operation,
    ...Object.entries(sent.variables)
      .filter(([key]) => key !== 'inContext_country')
      .map(([, value]) => String(value)),
  ].join(' ');

/**
 * One app, its server and its screens (one per client): what a test renders and waits on. `late`:
 * the modules with a mutation or a subscription are imported once the screens' queries mounted,
 * else before anything renders.
 */
async function world(late: boolean, cache: 'document' | 'Graphcache' = 'document') {
  const runtime = await fresh();
  const server = createServer();
  /** Requests whose answer the server holds back, by operation name: their data is as it was when they came. */
  const holding = new Map<string, () => void>();
  const held = new Set<string>();
  /** The requests whose answer the client does not have yet. */
  let open = 0;
  const fetch = async (url: unknown, init?: { body?: unknown }) => {
    open++;
    try {
      return await answered(url, init);
    } finally {
      open--;
    }
  };
  const answered = async (url: unknown, init?: { body?: unknown }) => {
    const answer = server.fetch(url, init);
    const body = JSON.parse(String(init?.body)) as { query: string };
    const name = /^\s*(?:query|mutation) (\w+)/.exec(body.query)?.[1] ?? '';
    if (!held.has(name)) return answer;
    held.delete(name);
    await new Promise<void>((resolve) => holding.set(name, resolve));
    return answer;
  };
  /** Holds the answer of the next request of `operation`; what it returns releases it once it was asked. */
  const hold = (operation: string) => {
    held.add(operation);
    return async () => {
      await until(() => expect(holding.has(operation)).toBe(true));
      holding.get(operation)!();
      holding.delete(operation);
    };
  };
  const connect = () =>
    runtime.screen.connect({
      url: 'http://127.0.0.1:9/graphql',
      fetch,
      preferGetMethod: false,
      directives: { inContext: { country: 'CA' } },
      exchanges: [
        cache === 'Graphcache' ? runtime.normalizedCache() : cacheExchange,
        subscriptionExchange({ forwardSubscription: server.forwardSubscription as never }),
        fetchExchange,
      ],
    }).client as Client;
  const loaded = new Map<string, Record<string, any>>();
  const load = async (file: string) => {
    if (!loaded.has(file)) loaded.set(file, await runtime.load(file));
    return loaded.get(file)!;
  };
  if (!late) for (const file of ['Mutator.tsx', 'Watch.tsx', 'Adder.tsx', 'Optimist.tsx']) await load(file);
  const roots: { container: HTMLElement; root: ReturnType<typeof reactDOM.createRoot> }[] = [];
  const mount = () => {
    const container = document.createElement('div') as unknown as HTMLElement;
    document.body.appendChild(container as never);
    const root = reactDOM.createRoot(container as never);
    roots.push({ container, root });
    return {
      render: (client: Client, ...children: any[]) =>
        root.render(
          h(
            react.StrictMode,
            null,
            h(
              runtime.bindings.Provider,
              { value: client },
              h(
                runtime.bindings.QueryBoundary,
                {
                  pending: h('p', null, 'Loading'),
                  fallback: (error: Error) => h('p', null, `Error: ${error.message}`),
                },
                ...children,
              ),
            ),
          ),
        ),
      text: () => container.textContent ?? '',
    };
  };
  /** Nothing loading, every request answered, and neither the screens nor the requests change for 80 ms. */
  const settled = async () => {
    for (let last = ''; ;) {
      await until(() => expect(open).toBe(0));
      await until(() => expect(roots.map(({ container }) => container.textContent).join('|')).not.toMatch(/Loading/));
      const now = `${roots.map(({ container }) => container.textContent).join('|')}|${server.requests.length}`;
      if (now === last) break;
      last = now;
      await sleep(80);
    }
  };
  const close = () => {
    for (const { root, container } of roots) {
      root.unmount();
      container.remove();
    }
  };
  return { ...runtime, server, hold, connect, load, mount, settled, close, sent: () => server.requests.map(line) };
}

type World = Awaited<ReturnType<typeof world>>;

/** Runs a scenario installed from the start and installed late: what it shows and sends, and whether the store was there when it ended. */
async function both(scenario: (w: World) => Promise<unknown>, cache: 'document' | 'Graphcache' = 'document') {
  const outcomes = [];
  for (const late of [false, true]) {
    const w = await world(late, cache);
    try {
      const shown = await scenario(w);
      outcomes.push({ shown, sent: w.sent(), store: !!w.features.features.store });
    } finally {
      w.close();
    }
  }
  return outcomes;
}

// First, before anything rendered: React's work left by a screen of another test reads `window`, which this one hides.
describe('the store of mutations on a server', () => {
  it(
    "keeps each request's client apart: a result one accepts makes only its own data older",
    async () => {
      const w = await world(true);
      const value = Object.getOwnPropertyDescriptor(globalThis, 'window');
      Object.defineProperty(globalThis, 'window', { value: undefined, configurable: true, writable: true });
      try {
        const api = (client: Client) => w.screen.connect(client);
        const [one, other] = [w.connect(), w.connect()];
        // Two requests rendering at once, each with its own client: the first accepts a server action's result.
        const cached = { requestPolicy: 'cache-first' };
        await api(one).fetch(w.screen.byId, 't1', cached);
        await api(other).fetch(w.screen.byId, 't1', cached);
        expect(w.features.features.store).toBeUndefined();
        const { accept } = await w.load('Accept.tsx');
        accept(api(one), { toggle: { __typename: 'Todo', id: 't1', done: true } });
        const before = w.sent().length;
        // The other request's client answers from its cache; the one that accepted asks the network once.
        await api(other).fetch(w.screen.byId, 't1', cached);
        expect(w.sent().slice(before)).toEqual([]);
        await api(one).fetch(w.screen.byId, 't1', cached);
        expect(w.sent().slice(before)).toEqual(['Screen_byIdQuery t1']);
        expect(w.optimistic.overlayCount(other)).toBe(0);
      } finally {
        Object.defineProperty(globalThis, 'window', value!);
        w.close();
      }
    },
    compileLimit(2),
  );
});

describe('the store of mutations loaded after queries mounted', () => {
  it(
    'decides for the views mounted before it as for its own: the same screen and requests',
    async () => {
      const [early, late] = await both(async (w) => {
        const { ById, Comments } = w.screen;
        const client = w.connect();
        const view = w.mount();
        view.render(
          client,
          h(ById, { key: 'a', id: 't1' }),
          h(Comments, { key: 'b', id: 't1' }),
          h(ById, { key: 'c', id: 't2' }),
        );
        await w.settled();
        const { Mutator, handles } = await w.load('Mutator.tsx');
        view.render(
          client,
          h(ById, { key: 'a', id: 't1' }),
          h(Comments, { key: 'b', id: 't1' }),
          h(ById, { key: 'c', id: 't2' }),
          h(Mutator, { key: 'm' }),
        );
        await w.settled();
        const before = w.sent().length;
        expect(await handles.toggle('t1')).toBe(true);
        await until(() => expect(view.text()).toContain('comments: t1 done first'));
        await w.settled();
        return { text: view.text(), after: w.sent().slice(before) };
      });
      // The toggle, and the comments asked again (the result does not carry them); the todo it returned is patched.
      expect(early!.shown).toEqual({
        text: 't1 one done;comments: t1 done first;t2 two open;',
        after: ['Mutator_toggle_toggleMutation t1', 'Screen_CommentsQuery t1'],
      });
      expect(late).toEqual(early);
    },
    compileLimit(2),
  );

  it(
    'decides for a view that left before it loaded as for one that left under it',
    async () => {
      const [early, late] = await both(async (w) => {
        const { ById } = w.screen;
        const client = w.connect();
        const view = w.mount();
        view.render(client, h(ById, { key: 'a', id: 't1' }), h(ById, { key: 'c', id: 't2' }));
        await w.settled();
        // The todo t1 leaves the screen; urql's document cache keeps its result.
        view.render(client, h(ById, { key: 'c', id: 't2' }));
        await w.settled();
        const { Mutator, handles } = await w.load('Mutator.tsx');
        view.render(client, h(ById, { key: 'c', id: 't2' }), h(Mutator, { key: 'm' }));
        await w.settled();
        await handles.toggle('t1');
        await w.settled();
        const before = w.sent().length;
        view.render(client, h(ById, { key: 'a', id: 't1' }), h(ById, { key: 'c', id: 't2' }), h(Mutator, { key: 'm' }));
        await until(() => expect(view.text()).toContain('t1 one done'));
        await w.settled();
        return { text: view.text(), remount: w.sent().slice(before) };
      });
      // The rule left t1 alone (the result carries what it shows): its next mount shows what the view that left kept, patched, and asks nothing.
      expect(early!.shown).toEqual({ text: 't1 one done;t2 two open;', remount: [] });
      expect(late).toEqual(early);
    },
    compileLimit(2),
  );

  // The lists of `insert` and `remove` load with the module that calls one (`installLists()`), here with the store.
  it(
    'shows a row an insert adds while it runs as when its lists were there from the start, with the same requests',
    async () => {
      const [early, late] = await both(async (w) => {
        const client = w.connect();
        const view = w.mount();
        const { List } = await w.load('List.tsx');
        view.render(client, h(List, { key: 'l' }));
        await w.settled();
        const { Adder, adds } = await w.load('Adder.tsx');
        view.render(client, h(List, { key: 'l' }), h(Adder, { key: 'a' }));
        await w.settled();
        const before = w.sent().length;
        // The answer is held: the row shows while the mutation runs.
        const release = w.hold('Adder_add_addTodoMutation');
        const added = adds.add('four');
        await until(() => expect(view.text()).toContain('list: one, two, three, four;'));
        const running = view.text();
        await release();
        await added;
        await w.settled();
        return { running, text: view.text(), after: w.sent().slice(before), lists: !!w.features.features.lists };
      });
      // The row shows while the mutation runs; once it settled, each list it went into is asked again.
      const text = 'list: one, two, three, four;adder: 4;';
      expect(early!.shown).toEqual({
        running: text,
        text,
        after: ['Adder_add_addTodoMutation four', 'ListQuery', 'AdderQuery'],
        lists: true,
      });
      expect(late).toEqual(early);
    },
    compileLimit(2),
  );

  // An optimistic value and `patch` load with the module that writes one (`installPatches()`), here with the store.
  it(
    'shows an optimistic value while its mutation runs as when its patches were there from the start, with the same requests',
    async () => {
      const [early, late] = await both(async (w) => {
        const { ById } = w.screen;
        const client = w.connect();
        const view = w.mount();
        view.render(client, h(ById, { key: 'a', id: 't1' }));
        await w.settled();
        const { Optimist, optimist } = await w.load('Optimist.tsx');
        view.render(client, h(ById, { key: 'a', id: 't1' }), h(Optimist, { key: 'o' }));
        await w.settled();
        const before = w.sent().length;
        const release = w.hold('Optimist_toggle_toggleMutation');
        const toggled = optimist.toggle('t1', true);
        await until(() => expect(view.text()).toBe('t1 one done;'));
        await release();
        await toggled;
        await w.settled();
        return { text: view.text(), after: w.sent().slice(before), patches: !!w.features.features.patches };
      });
      // The todo shows done while the toggle runs and after: its result carries what the screen shows, so nothing is asked again.
      expect(early!.shown).toEqual({
        text: 't1 one done;',
        after: ['Optimist_toggle_toggleMutation t1'],
        patches: true,
      });
      expect(late).toEqual(early);
    },
    compileLimit(2),
  );

  it(
    "patches the screen with a subscription's event before any mutation ran",
    async () => {
      const [early, late] = await both(async (w) => {
        const { ById } = w.screen;
        const client = w.connect();
        const view = w.mount();
        view.render(client, h(ById, { key: 'a', id: 't1' }));
        await w.settled();
        const { Watch } = await w.load('Watch.tsx');
        view.render(client, h(ById, { key: 'a', id: 't1' }), h(Watch, { key: 'w', id: 't1' }));
        await until(() => expect(w.sent().some((sent) => /todoChanged/i.test(sent))).toBe(true));
        await w.server.change('t1', 'uno');
        await until(() => expect(view.text()).toContain('watch: uno'));
        await w.settled();
        return view.text();
      });
      expect(early!.shown).toBe('t1 uno open;watch: uno;');
      expect(late).toEqual(early);
    },
    compileLimit(2),
  );

  // The document cache and Graphcache: which answer is newer is told differently by each (a refetch the document cache asks; Graphcache's own data).
  // normalizedCache() installs the store as the client is made: with Graphcache only the mutation's module comes late.
  it.each(['document', 'Graphcache'] as const)(
    "takes a query's answer held on the wire while the store loaded and a mutation of its object ran as when the store was there: %s",
    async (cache) => {
      const [early, late] = await both(async (w) => {
        const { ById, Comments } = w.screen;
        const client = w.connect();
        const view = w.mount();
        view.render(client, h(ById, { key: 'a', id: 't1' }));
        await w.settled();
        // The comments' request goes out now, and its answer (t1 open) comes after the toggle settled.
        const release = w.hold('Screen_CommentsQuery');
        view.render(client, h(ById, { key: 'a', id: 't1' }), h(Comments, { key: 'b', id: 't1' }));
        await until(() => expect(w.sent()).toContain('Screen_CommentsQuery t1'));
        // The mutation's component beside the screen, which waits on the comments.
        const { Mutator, handles } = await w.load('Mutator.tsx');
        w.mount().render(client, h(Mutator));
        await until(() => expect(handles.toggle).toBeTypeOf('function'));
        // The toggle settled; the screen still waits on the comments (the document cache's) or shows t1 done (Graphcache's).
        expect(await handles.toggle('t1')).toBe(true);
        await release();
        // The comments come as they were, then as they are: asked again, a moment later on a slow machine.
        await until(() => expect(view.text()).toContain('comments: t1 done'));
        await w.settled();
        return view.text();
      }, cache);
      expect(early!.shown).toBe('t1 one done;comments: t1 done first;');
      // The held comments are asked again (their answer is older than the toggle, which does not carry them). The todo,
      // hidden while the boundary waited on them, shows the toggle's patch again and is not asked (retired-views.test.ts
      // holds that in the order of StrictMode's effects that once asked it).
      const sent = [
        'Screen_ByIdQuery t1',
        'Screen_CommentsQuery t1',
        'Mutator_toggle_toggleMutation t1',
        'Screen_CommentsQuery t1',
      ];
      // On Graphcache it is asked once (`stale: patch`) when the 0 ms check of the view shown again runs before React's
      // passive effects, which read the patched todo from the cache: on a slow machine, early and late alike. A wasted
      // request of the runtime's, not of when the store loads: allowed here, once and last.
      const asked = (run: { sent: string[] }) =>
        cache === 'Graphcache' && run.sent.length === sent.length + 1 && run.sent.at(-1) === 'Screen_ByIdQuery t1'
          ? run.sent.slice(0, -1)
          : run.sent;
      expect(asked(early!)).toEqual(sent);
      expect({ ...late!, sent: asked(late!) }).toEqual({ ...early!, sent });
    },
    compileLimit(2),
  );

  it(
    'keeps two clients apart: a mutation on one changes nothing the other shows or asks',
    async () => {
      const [early, late] = await both(async (w) => {
        const { ById, Comments } = w.screen;
        const [one, other] = [w.connect(), w.connect()];
        const [first, second] = [w.mount(), w.mount()];
        first.render(one, h(Comments, { key: 'b', id: 't1' }));
        second.render(other, h(Comments, { key: 'b', id: 't1' }), h(ById, { key: 'a', id: 't1' }));
        await w.settled();
        const { Mutator, handles } = await w.load('Mutator.tsx');
        first.render(one, h(Comments, { key: 'b', id: 't1' }), h(Mutator, { key: 'm' }));
        await w.settled();
        const before = w.sent().length;
        await handles.toggle('t1');
        await until(() => expect(first.text()).toContain('t1 done'));
        await w.settled();
        return { first: first.text(), second: second.text(), after: w.sent().slice(before) };
      });
      // The toggle, and the first client's comments asked again; the other client shows what it had.
      expect(early!.shown).toEqual({
        first: 'comments: t1 done first;',
        second: 'comments: t1 open first;t1 one open;',
        after: ['Mutator_toggle_toggleMutation t1', 'Screen_CommentsQuery t1'],
      });
      expect(late).toEqual(early);
    },
    compileLimit(2),
  );
});
