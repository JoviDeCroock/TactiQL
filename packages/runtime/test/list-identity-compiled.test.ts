/**
 * One list on the server is one list on screen: an insert shows in every mounted reader of the field with the same
 * argument values, however the code wrote them (a literal, a constant, a component's prop, a definition's argument, a
 * default the schema gives written out or left out, an input object's keys in another order), in `api.watch` and
 * `api.live` too, and in no reader with other values (another limit, null where the insert's list left the argument
 * out). The inserts say `refetch: false`: on urql's document cache nothing is asked, during the call or after it.
 * React and Preact (the binding hands each reader its data), the document cache and Graphcache (which shows the
 * inserted row from its own cache once the answer is in, and asks the lists itself after a new object).
 */
import { cacheExchange as documentCache, Client, fetchExchange } from '@urql/core';
import { Window } from 'happy-dom';
import { buildSchema, graphql } from 'graphql';
import { afterAll, describe, expect, it } from 'vitest';
import { rmSync } from 'node:fs';
import { normalizedCache as graphcache } from '../src/graphcache.ts';
import { afterCacheExchange } from '../src/index.ts';
import { build, scratch, viewOf, type Framework } from './compiled-project.ts';
import { mount } from './held-app.ts';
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
type Query { items(tag: String, limit: Int = 10, filter: Filter): [Item!]! }
type Mutation { addItem(tag: String!, text: String!): Item! removeItem(id: ID!): Boolean! }
input Filter { status: Status = OPEN, label: String }
enum Status { OPEN DONE }
type Item { id: ID! text: String! }
`;

const row = (marker: string, list: string) => `<p>${marker}[{${list}.map((item) => item.text).join(',')}]</p>`;
const screen = (marker: string, read: string, head = '') => `import { startQuery } from './graphql';
${head}
export function Screen(props: { tag?: string }) {
  const query = startQuery();
  return ${row(marker, read)};
}
`;

/** Each reader is a component of its own: its own query, its own document. */
const files: Record<string, string> = {
  'Add.tsx': `import { startMutation, startQuery, temporaryId } from './graphql';
export const handles: Record<string, (text?: string) => Promise<unknown>> = {};
export function Screen() {
  const query = startQuery();
  const mutation = startMutation();
  handles.a = (text) => mutation.addItem({ tag: 'a', text }, { insert: { into: query.items({ tag: 'a' }), value: { id: temporaryId(), text } }, refetch: false });
  handles.f = (text) => mutation.addItem({ tag: 'f', text }, { insert: { into: query.items({ tag: 'f', filter: { label: 'x', status: 'OPEN' } }), value: { id: temporaryId(), text } }, refetch: false });
  handles.out = () => { const item = query.items({ tag: 'a' }).find((each) => each.text === 'one')!; return mutation.removeItem({ id: item.id }, { remove: { from: query.items({ tag: 'a' }), value: item }, refetch: false }); };
  handles.z = (text) => mutation.addItem({ tag: 'z', text }, { insert: { into: query.items({}), value: { id: temporaryId(), text } }, refetch: false });
  return ${row('a', "query.items({ tag: 'a' })")};
}
`,
  'Constant.tsx': screen('b', 'query.items({ tag: TAG })', "const TAG = 'a';"),
  'Prop.tsx': screen('c', "query.items({ tag: props.tag ?? 'a' })"),
  'Definition.tsx': `import { defineQuery, startQuery } from './graphql';
export const byTag = defineQuery((query, tag: string) => query.items({ tag }));
export function Screen() {
  const items = startQuery(byTag, 'a');
  return ${row('d', 'items')};
}
`,
  'Written.tsx': screen('e', "query.items({ tag: 'a', limit: 10 })"),
  'Other.tsx': screen(
    'n',
    "[...query.items({ tag: 'a', limit: 5 }), ...query.items({ tag: 'b' }), ...query.items({ tag: null })]",
  ),
  'Left.tsx': screen('g', "query.items({ tag: 'f', filter: { label: 'x' } })"),
  'Order.tsx': `import { defineQuery, startQuery } from './graphql';
export const byLabel = defineQuery((query, label: string) => query.items({ tag: 'f', filter: { status: 'OPEN', label } }));
export function Screen() {
  const items = startQuery(byLabel, 'x');
  return ${row('h', 'items')};
}
`,
  'Absent.tsx': screen('x', 'query.items({ limit: 10 })'),
  'Outside.ts': `import type { Client } from '@urql/core';
import { effect, signal } from '@preact/signals-core';
import { connect, defineQuery, temporaryId } from './graphql';
import { byTag } from './Definition';
const texts = (items: readonly { text: string }[] | undefined) => (items ?? []).map((item) => item.text).join(',');
/** The client the live query asks: each test gives its own. */
export const clients = signal<Client | null>(null);
export const live = connect(clients).live(byTag, 'a');
export const liveText = () => texts(live.data.value);
/** The list read with a literal, outside a component, and an insert into it there. */
export const byLiteral = defineQuery((query) => query.items({ tag: 'a' }));
export const literal = connect(clients).live(byLiteral);
export const literalText = () => texts(literal.data.value);
/** A live query asks while something reads it. */
export const follow = () => effect(() => void literal.data.value);
export const add = (text: string) => connect(clients.value!).mutation.addItem({ tag: 'a', text }, { insert: { into: literal.data.value!, value: { id: temporaryId(), text } }, refetch: false });
export const watch = (client: Client, seen: string[]) => connect(client).watch(byTag, 'a', (result) => void seen.push(texts(result.data)));
`,
  'index.tsx': `export * as Add from './Add';
export * as Constant from './Constant';
export * as Prop from './Prop';
export * as Definition from './Definition';
export * as Written from './Written';
export * as Other from './Other';
export * as Left from './Left';
export * as Order from './Order';
export * as Absent from './Absent';
export * as Outside from './Outside';
`,
};
const SCREENS = ['Add', 'Constant', 'Prop', 'Definition', 'Written', 'Other', 'Left', 'Order', 'Absent'] as const;

const schema = buildSchema(sdl);
function server(documents?: ReadonlyMap<string, string>) {
  let items = [
    { id: 'a1', text: 'one', tag: 'a' },
    { id: 'f1', text: 'eff', tag: 'f' },
    { id: 'z1', text: 'zed', tag: 'z' },
    { id: 'b1', text: 'bee', tag: 'b' },
  ];
  let made = 0;
  const requests: string[] = [];
  const held: (() => void)[] = [];
  const rootValue = {
    // No tag at all is the list of z; tag null is a list of its own (empty).
    items: (args: { tag?: string | null; limit: number }) =>
      items.filter((item) => item.tag === (args.tag === undefined ? 'z' : args.tag)).slice(0, args.limit),
    addItem: (args: { tag: string; text: string }) =>
      new Promise((resolve) =>
        held.push(() => {
          const item = { id: `s${++made}`, text: `S:${args.text}`, tag: args.tag };
          items = [item, ...items];
          resolve(item);
        }),
      ),
    removeItem: (args: { id: string }) =>
      new Promise((resolve) =>
        held.push(() => {
          items = items.filter((item) => item.id !== args.id);
          resolve(true);
        }),
      ),
  };
  const fetch = async (_url: unknown, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as {
      query?: string;
      documentId?: string;
      variables?: Record<string, unknown>;
    };
    // A stripped document is sent by its id: the server has the text (a persisted operations manifest).
    const source = body.query || documents?.get(body.documentId!) || '';
    requests.push(/(?:query|mutation)\s+(\w+)/.exec(source)?.[1] ?? '?');
    const result = await graphql({ schema, source, variableValues: body.variables, rootValue });
    return new Response(JSON.stringify(result), { headers: { 'content-type': 'application/json' } });
  };
  return { fetch, requests, held };
}

// Both bindings: each hands its readers their data; both caches: Graphcache shows the answer from its own cache.
describe.each<Framework>(['react', 'preact'])('%s', (framework) => {
  describe.each(['document cache', 'Graphcache'] as const)('%s', (cache) => {
    it('shows an insert in every reader of the list, however its arguments are written, and in no other', async () => {
      const { exports } = await build('list-identity', framework, sdl, files, 'index.tsx', { signals: true });
      const api = server();
      const client = new Client({
        url: 'http://localhost/graphql',
        exchanges: [
          cache === 'Graphcache' ? graphcache(exports.graphcache ?? {}) : documentCache,
          afterCacheExchange(),
          fetchExchange,
        ],
        fetch: api.fetch as never,
        preferGetMethod: false,
      });
      const view = await viewOf(framework, window as never);
      const { h, bindings } = view;
      const watched: string[] = [];
      const stop = exports.Outside.watch(client, watched) as () => void;
      exports.Outside.clients.value = client;
      const shows = (marker: string) => new RegExp(`(?<![\\w])${marker}\\[([^\\]]*)\\]`).exec(view.text())?.[1];
      const trail = () =>
        `requests: ${api.requests.join(',')}; screen: ${view.text()}; watch: ${watched.at(-1)}; live: ${exports.Outside.liveText()}`;
      view.render(
        h(
          bindings.Provider,
          { value: client },
          h(
            bindings.QueryBoundary,
            { pending: 'loading' },
            ...SCREENS.map((name) => h(exports[name].Screen, { key: name })),
          ),
        ),
      );
      try {
        await until(() =>
          expect([shows('a'), shows('h'), shows('x'), watched.at(-1), exports.Outside.liveText()], trail()).toEqual([
            'one',
            'eff',
            'zed',
            'one',
            'one',
          ]),
        );
        const mounted = api.requests.length;
        const same = (text: string) => ({ a: text, b: text, c: text, d: text, e: text });
        const lists = () => ({ a: shows('a'), b: shows('b'), c: shows('c'), d: shows('d'), e: shows('e') });
        const added = [exports.Add.handles.a('new'), exports.Add.handles.f('new'), exports.Add.handles.z('new')];
        await until(() => {
          expect(lists(), trail()).toEqual(same('new,one'));
          expect([shows('g'), shows('h'), shows('x')], trail()).toEqual(['new,eff', 'new,eff', 'new,zed']);
          expect([watched.at(-1), exports.Outside.liveText()], trail()).toEqual(['new,one', 'new,one']);
        });
        // Another limit, another tag, and null where the list left the argument out: other lists.
        expect(shows('n'), trail()).toBe('one,bee');
        expect(
          api.requests.slice(mounted).map((name) => name.endsWith('Mutation')),
          trail(),
        ).toEqual([true, true, true]);
        for (const answer of api.held.splice(0)) answer();
        await Promise.all(added);
        await until(() => {
          expect(lists(), trail()).toEqual(same('S:new,one'));
          expect([shows('g'), shows('h'), shows('x')], trail()).toEqual(['S:new,eff', 'S:new,eff', 'S:new,zed']);
          expect([watched.at(-1), exports.Outside.liveText()], trail()).toEqual(['S:new,one', 'S:new,one']);
        });
        // The document cache asks nothing; Graphcache asks the lists of items itself after the new objects.
        if (cache === 'document cache') {
          expect(
            api.requests.slice(mounted).filter((name) => !name.includes('Mutation')),
            trail(),
          ).toEqual([]);
          expect(shows('n'), trail()).toBe('one,bee');
        }
        // `remove: { from }` the same list: every reader of it hides the row, another list keeps it.
        const before = api.requests.length;
        const removed = exports.Add.handles.out();
        await until(() => {
          expect(lists(), trail()).toEqual(same('S:new'));
          expect([watched.at(-1), exports.Outside.liveText()], trail()).toEqual(['S:new', 'S:new']);
        });
        expect(shows('n'), trail()).toMatch(/(^|,)one(,|$)/);
        for (const answer of api.held.splice(0)) answer();
        await removed;
        await until(() => expect(lists(), trail()).toEqual(same('S:new')));
        if (cache === 'document cache')
          expect(api.requests.slice(before), trail()).toEqual([expect.stringMatching(/removeItem/)]);
      } finally {
        stop();
        exports.Outside.clients.value = null;
        view.unmount();
      }
    });

    // Two feeds over feed(tag: 'f'), the tag of one a prop: the same list.
    it('shows an insert at the start of one feed in another whose page one is the same list, and a remove from it in both', async () => {
      const run = await mount(framework, cache, ['Feed', 'FeedProp']);
      try {
        await until(() => expect([run.shows('F'), run.shows('G')], run.trail()).toEqual(['f1,f2', 'f1,f2']));
        const mounted = run.api.requests.length;
        const added = run.handles('Feed').add('new');
        await until(() => expect([run.shows('F'), run.shows('G')], run.trail()).toEqual(['new,f1,f2', 'new,f1,f2']));
        await run.api.answer('addTodo');
        await added;
        // refetch: false: the row stays at the start until the feeds are next asked (Graphcache asks them after a new object).
        if (cache === 'document cache') {
          await until(() =>
            expect([run.shows('F'), run.shows('G')], run.trail()).toEqual(['S:new,f1,f2', 'S:new,f1,f2']),
          );
          expect(run.api.requests.slice(mounted), run.trail()).toEqual(['M:Feed_add_addTodoMutation']);
        } else await until(() => expect(run.shows('G'), run.trail()).toBe(run.shows('F')));
        const removed = run.handles('Feed').removeFrom('f1');
        await until(() =>
          expect(
            [run.shows('F'), run.shows('G')].map((shown) => shown!.split(',').includes('f1')),
            run.trail(),
          ).toEqual([false, false]),
        );
        await run.api.answer('removeTodo');
        await removed;
        await until(() => expect(run.shows('G'), run.trail()).toBe(run.shows('F')));
      } finally {
        run.close();
      }
    });
  });
});

// Compiled without documents (`persisted.stripDocuments`, production builds): the queries carry their list fields'
// arguments beside them, and the readers are found as with documents. Outside components (a binding's development build
// does not run beside NODE_ENV=production): an insert into `api.live`'s list read with a literal shows in `api.watch`
// of the definition that reads it with a variable.
describe('stripped documents', () => {
  it('shows an insert in every reader of the list', async () => {
    const plain = await build('list-identity', 'react', sdl, files, 'index.tsx', { signals: true });
    const documents = new Map<string, string>();
    for (const code of Object.values(plain.compiled)) {
      for (const [, id, text] of code.matchAll(/"id":"([0-9a-f]{64})","document":("(?:[^"\\]|\\.)*")/g))
        documents.set(id!, JSON.parse(text!) as string);
    }
    // Production: a stripped document is no error there (the module's live queries make theirs when it is imported).
    const previous = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    const { exports } = await build('list-identity-stripped', 'react', sdl, files, 'index.tsx', {
      signals: true,
      persisted: { stripDocuments: true },
    });
    const api = server(documents);
    const client = new Client({
      url: 'http://localhost/graphql',
      exchanges: [documentCache, afterCacheExchange(), fetchExchange],
      fetch: api.fetch as never,
      preferGetMethod: false,
    });
    const watched: string[] = [];
    const stop = exports.Outside.watch(client, watched) as () => void;
    exports.Outside.clients.value = client;
    const unfollow = exports.Outside.follow() as () => void;
    const trail = () =>
      `requests: ${api.requests.join(',')}; watch: ${watched.at(-1)}; literal: ${exports.Outside.literalText()}`;
    try {
      await until(() => expect([exports.Outside.literalText(), watched.at(-1)], trail()).toEqual(['one', 'one']));
      const added = exports.Outside.add('new');
      await until(() =>
        expect([exports.Outside.literalText(), watched.at(-1)], trail()).toEqual(['new,one', 'new,one']),
      );
      for (const answer of api.held.splice(0)) answer();
      await added;
      await until(() =>
        expect([exports.Outside.literalText(), watched.at(-1)], trail()).toEqual(['S:new,one', 'S:new,one']),
      );
      // The two queries, once each: nothing is asked for the insert.
      expect(api.requests.filter((name) => !name.includes('Mutation')).sort(), trail()).toEqual([
        'Definition_byTagQuery',
        'Outside_byLiteralQuery',
      ]);
    } finally {
      stop();
      unfollow();
      exports.Outside.clients.value = null;
      process.env.NODE_ENV = previous;
    }
  });
});
