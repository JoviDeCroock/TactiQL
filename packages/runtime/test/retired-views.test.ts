/**
 * What a view that left the screen leaves behind under urql's document cache (`Retired` in
 * optimistic.ts): the bounds (50 views a client, 8 patches over one key), and what lets it go
 * (a server's payload for the key, the client being replaced). Let go, the key's next mount is a
 * plain miss, as without it: it asks. Nothing is kept on a server. The cases where it answers a
 * later mount are the table of later-mount.test.ts.
 */
import { cacheExchange, fetchExchange, type Client } from '@urql/core';
import { readFileSync, rmSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import { restore } from '../src/hydration.ts';
import { retiredKeys, watch } from '../src/views.ts';
import { requestLog } from '../src/testing.ts';
import { build, scratch } from './compiled-project.ts';
import { frameworks, mount, sleep, type Framework } from './framework-views.ts';
import { CONFIG, createServer, FILES, SDL, type Handles, type Sent } from './later-mount.ts';
import { until } from './scenarios.ts';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false;

type App = Record<'ById' | 'List' | 'Comments' | 'Mutator', unknown> & {
  connect(options: object): { client: Client };
  handles: Handles;
};
const apps = new Map<Framework, App>();
beforeAll(async () => {
  for (const framework of frameworks)
    apps.set(framework, (await build('retired-views', framework, SDL, FILES, 'App.tsx', CONFIG)).exports as App);
}, compileLimit(10));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

/** A request as later-mount.test.ts writes it: the operation without its file's `App_`, and its variables but the app's country. */
const line = (sent: Sent) =>
  [
    sent.operation.replace(/^App_/, ''),
    ...Object.entries(sent.variables)
      .filter(([key, value]) => !(key === 'inContext_country' && value === 'CA'))
      .map(([, value]) => String(value)),
  ].join(' ');

describe.each(frameworks)('views that left the screen: %s', (framework) => {
  /** An app on the document cache: its screen is the todos by id given to `show`, with the Mutator beside them. */
  const world = (more = 0) => {
    const app = apps.get(framework)!;
    const server = createServer(more);
    const connect = () =>
      app.connect({
        url: 'http://127.0.0.1:9/graphql',
        fetch: server.fetch,
        preferGetMethod: false,
        directives: { inContext: { country: 'CA' } },
        exchanges: [cacheExchange, fetchExchange],
      }).client;
    const view = mount(framework);
    const client = connect();
    /** The todos by id, or the list of every todo. */
    const show = (ids: readonly string[] | 'list', under = client) =>
      view.render(
        under,
        view.h(
          'div',
          { key: 'screen', 'data-screen': '' },
          ...(ids === 'list'
            ? [view.h(app.List, { key: 'list' })]
            : ids.map((id, index) => view.h(app.ById, { key: `s${index}`, id }))),
        ),
        view.h(app.Mutator, { key: 'mutator' }),
      );
    const screen = () => document.querySelector('[data-screen]')?.textContent ?? '';
    /**
     * Nothing loading, and neither the screen nor the requests change for 80 ms: that nothing more
     * follows. It is no wait for a request (a busy machine may not have rendered in 80 ms): a test
     * waits for the requests and log lines it expects first (`until`).
     */
    const settled = async () => {
      for (let last = ''; ;) {
        await until(() => expect(view.text()).not.toMatch(/Loading/));
        const now = `${view.text()}|${server.requests.length}`;
        if (now === last) break;
        last = now;
        await sleep(80);
      }
    };
    const sentFrom = (from: number) => server.requests.slice(from).map(line).sort();
    return { app, server, client, connect, view, show, screen, settled, sentFrom };
  };

  it.each([
    [49, false],
    [50, true],
  ])(
    'keeps 50 views a client: %i more after the todo t1 left, it asks for t1 again: %s',
    async (more, asks) => {
      const w = world();
      try {
        w.show(['t1']);
        await w.settled();
        w.show(Array.from({ length: more }, (_, index) => `x${index}`));
        await w.settled();
        w.show([]);
        await w.settled();
        expect(retiredKeys(w.client)).toHaveLength(Math.min(more + 1, 50));
        const from = w.server.requests.length;
        // Another todo's toggle: urql's cache lets go of t1's result; a view that stayed mounted is patched and asks nothing.
        await w.app.handles.toggle('t2');
        await sleep(60);
        const sends = asks ? ['ByIdQuery t1', 'toggle_toggleMutation t2'] : ['toggle_toggleMutation t2'];
        w.show(['t1']);
        await until(() => expect(w.screen()).toBe('t1 one open by Ada;'));
        await until(() => expect(w.sentFrom(from)).toEqual(sends));
        await w.settled();
        expect(w.screen()).toBe('t1 one open by Ada;');
        expect(w.sentFrom(from)).toEqual(sends);
      } finally {
        w.view.unmount();
      }
    },
    compileLimit(2),
  );

  it.each([
    [8, false],
    [9, true],
  ])(
    'keeps a view under 8 patches over one key: after toggles of %i of its todos that ask nothing, its next mount asks: %s',
    async (toggles, asks) => {
      // Ten todos: each toggle patches another one, so the patches stay over the list's key together.
      const w = world(7);
      const ids = Array.from({ length: 10 }, (_, index) => `t${index + 1}`);
      try {
        w.show('list');
        await w.settled();
        w.show([]);
        await w.settled();
        const from = w.server.requests.length;
        for (const id of ids.slice(0, toggles)) {
          await w.app.handles.toggleKeep(id);
          await sleep(20);
        }
        await sleep(60);
        expect(retiredKeys(w.client)).toHaveLength(asks ? 0 : 1);
        const list = `list: ${ids.map((id, index) => `${id} ${index < toggles ? 'done' : 'open'}`).join(', ')};`;
        const sends = [
          ...ids.slice(0, toggles).map((id) => `toggleKeep_toggleMutation ${id}`),
          ...(asks ? ['ListQuery'] : []),
        ].sort();
        w.show('list');
        await until(() => expect(w.screen()).toBe(list));
        await until(() => expect(w.sentFrom(from)).toEqual(sends));
        await w.settled();
        expect(w.screen()).toBe(list);
        expect(w.sentFrom(from)).toEqual(sends);
      } finally {
        w.view.unmount();
      }
    },
    compileLimit(2),
  );

  it.each([
    ['left', false],
    ['kept mounted', true],
  ])(
    'shows what the server last said for its own key after a refetch of the query with other variables: the todo t1 %s',
    async (_name, kept) => {
      const w = world();
      const log = requestLog(w.client);
      try {
        w.show(['t1']);
        await w.settled();
        w.show(kept ? ['t1'] : []);
        await w.settled();
        // urql's cache lets go of t1's result (another todo's toggle), and t1 changes on the server, which says so to no one.
        const from = w.server.requests.length;
        await w.app.handles.toggle('t2');
        await w.server.change('t1', 'changed');
        w.show(kept ? ['t1', 't2'] : ['t2']);
        // t2's mount asks: its request is in the log before the refetch's lines are counted from here.
        await until(() => expect(w.sentFrom(from)).toEqual(['ByIdQuery t2', 'toggle_toggleMutation t2']));
        await w.settled();
        const logged = log.length;
        await w.app.handles.refetchById.t2!();
        await w.settled();
        // The first screen mounts again (not the todo t2's view given another id).
        if (!kept) {
          w.show([]);
          await w.settled();
        }
        // The refetch is `refetch`; the screen shown again is a `mount` the cache answered with what the screen showed.
        const lines = ['query App_ByIdQuery (refetch)', ...(kept ? [] : ['query App_ByIdQuery (mount) [cache: kept]'])];
        w.show(['t1']);
        await until(() => expect(w.screen()).toBe('t1 one open by Ada;'));
        await until(() => expect(log.lines.slice(logged)).toEqual(lines));
        await w.settled();
        expect(w.screen()).toBe('t1 one open by Ada;');
        expect(w.sentFrom(from)).toEqual(['ByIdQuery t2', 'ByIdQuery t2', 'toggle_toggleMutation t2']);
        expect(log.lines.slice(logged)).toEqual(lines);
      } finally {
        w.view.unmount();
      }
    },
    compileLimit(2),
  );

  it(
    'logs a mount answered with what a screen that left showed as the debugging guide writes it, with the patches over it',
    async () => {
      const guide = readFileSync(new URL('../../../docs/guide/debugging.md', import.meta.url), 'utf8');
      const passage = guide.slice(
        guide.indexOf("Under urql's document cache, a query that mounts where a screen left"),
      );
      const [plain, patched] = [...passage.slice(0, passage.indexOf('\n\n')).matchAll(/`(\[cache: kept[^`]*\])`/g)].map(
        (form) => form[1],
      );
      expect([plain, patched]).toEqual(['[cache: kept]', '[cache: kept, 2 patches]']);
      const w = world();
      const log = requestLog(w.client);
      try {
        w.show('list');
        await w.settled();
        w.show([]);
        await w.settled();
        // Two todos of the list toggled: two patches over its key, confirmed, and nothing asked.
        await w.app.handles.toggleKeep('t1');
        await w.app.handles.toggleKeep('t2');
        await sleep(60);
        const logged = log.length;
        w.show('list');
        await until(() => expect(w.screen()).toBe('list: t1 done, t2 done, t3 open;'));
        await until(() => expect(log.lines.slice(logged)).toEqual([`query App_ListQuery (mount) ${patched}`]));
        await w.settled();
        expect(w.screen()).toBe('list: t1 done, t2 done, t3 open;');
        expect(log.lines.slice(logged)).toEqual([`query App_ListQuery (mount) ${patched}`]);
        expect(log.slice(logged).map((entry) => entry.outcome)).toEqual(['cache']);
        // It leaves again, and no mutation follows: the cache still holds the key and answers alone, the plain form.
        w.show([]);
        await w.settled();
        const again = log.length;
        w.show('list');
        await until(() => expect(log.lines.slice(again)).toEqual([`query App_ListQuery (mount) [cache]`]));
        await w.settled();
        expect(log.lines.slice(again)).toEqual([`query App_ListQuery (mount) [cache]`]);
      } finally {
        w.view.unmount();
      }
    },
    compileLimit(2),
  );

  it(
    'lets go of the key a server sends a payload for: its data is newer than what the view showed',
    async () => {
      const w = world();
      try {
        w.show(['t1']);
        await w.settled();
        w.show([]);
        await w.settled();
        const [key] = retiredKeys(w.client);
        expect(key).toBeTypeOf('number');
        const at = Date.now();
        restore(w.client, { results: { [key!]: { at, data: JSON.stringify({ todo: null }) } }, sentAt: at });
        expect(retiredKeys(w.client)).toEqual([]);
      } finally {
        w.view.unmount();
      }
    },
    compileLimit(2),
  );

  it(
    'lets go of what a client kept once a view mounts under another one (a Provider switch), its old screen leaving after the switch included',
    async () => {
      const w = world();
      const next = w.connect();
      try {
        w.show(['t1']);
        await w.settled();
        w.show([]);
        await w.settled();
        expect(retiredKeys(w.client)).toHaveLength(1);
        // The app replaces its client: the next screen mounts under the new one as the first one's views leave.
        w.show(['t2']);
        await w.settled();
        w.show(['t3'], next);
        await w.settled();
        expect(retiredKeys(w.client)).toEqual([]);
        w.show([], next);
        await w.settled();
        expect(retiredKeys(next)).toHaveLength(1);
        expect(retiredKeys(w.client)).toEqual([]);
      } finally {
        w.view.unmount();
      }
    },
    compileLimit(2),
  );
});

// React only: StrictMode runs a revealed view's effects twice, a view that leaves at once; Preact has none.
describe('a view a boundary hid, shown again under StrictMode: react', () => {
  it(
    'asks nothing for a todo a mutation patched while it was hidden, whichever comes first: the timer that checks it or its read of the cache',
    async () => {
      const app = apps.get('react')!;
      const server = createServer();
      /** The comments' answer waits for `release` (data as it was when they came: from before the toggle). */
      let release: (() => void) | undefined;
      let holdComments = false;
      const fetch = async (url: unknown, init?: { body?: unknown }) => {
        const answer = server.fetch(url as never, init as never);
        if (holdComments && /query App_CommentsQuery/.test(String(init?.body))) {
          holdComments = false;
          await new Promise<void>((resolve) => (release = resolve));
        }
        return answer;
      };
      const client = app.connect({
        url: 'http://127.0.0.1:9/graphql',
        fetch,
        preferGetMethod: false,
        directives: { inContext: { country: 'CA' } },
        exchanges: [cacheExchange, fetchExchange],
      }).client;
      const view = mount('react');
      const other = mount('react');
      const show = (...children: unknown[]) =>
        view.commit(view.h(view.StrictMode, null, view.app(client, ...children)));
      try {
        show(view.h(app.ById, { key: 'a', id: 't1' }));
        await until(() => expect(view.text()).toBe('t1 one open by Ada;'));
        other.render(client, other.h(app.Mutator));
        await until(() => expect(app.handles.toggle).toBeTypeOf('function'));
        // The comments' request holds the boundary: the todo is hidden.
        holdComments = true;
        show(view.h(app.ById, { key: 'a', id: 't1' }), view.h(app.Comments, { key: 'b', id: 't1' }));
        await until(() => expect(release).toBeTypeOf('function'));
        // Hidden (React keeps it in the page, out of sight), its effects cleaned up: the view left.
        expect(view.text()).toBe('t1 one open by Ada;Loading');
        expect(await app.handles.toggle('t1')).toBe(true);
        const from = server.requests.length;
        // The losing order, forced: a timer of 0 ms runs right after the commit that shows the todo
        // again, before React's passive effects (scheduled on setImmediate), where urql's hook reads
        // the cache. On its own either comes first, by how long the commit took.
        const timer = globalThis.setTimeout;
        globalThis.setTimeout = ((callback: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) =>
          ms
            ? timer(callback, ms, ...args)
            : (queueMicrotask(() => callback(...args)), timer(() => {}, 0))) as typeof setTimeout;
        try {
          release!();
          await until(() => expect(view.text()).toBe('t1 one done by Ada;comments: t1 done first;'));
        } finally {
          globalThis.setTimeout = timer;
        }
        // Nothing more follows: neither the screen nor the requests change for 80 ms.
        for (let last = ''; ; await sleep(80)) {
          const now = `${view.text()}|${server.requests.length}`;
          if (now === last) break;
          last = now;
        }
        // The comments asked again (their answer is older than the toggle, which does not carry them); the todo is patched.
        expect(server.requests.slice(from).map(line)).toEqual(['CommentsQuery t1']);
      } finally {
        view.unmount();
        other.unmount();
      }
    },
    compileLimit(2),
  );
});

describe('on a server', () => {
  it("keeps nothing of a view that leaves: there is no window, and a request's client sees no mutation after it", () => {
    const client = apps.get('react')!.connect({
      url: 'http://127.0.0.1:9/graphql',
      fetch: () => Promise.reject(new Error('no request')),
      exchanges: [cacheExchange, fetchExchange],
    }).client;
    const leave = (key: number) =>
      watch(client, {
        shown: () => [[key, { todo: null }] as const],
        loading: () => false,
        changed: () => {},
        reexecute: () => false,
      })();
    const { window } = globalThis as { window?: unknown };
    delete (globalThis as { window?: unknown }).window;
    try {
      leave(1);
    } finally {
      (globalThis as { window?: unknown }).window = window;
    }
    expect(retiredKeys(client)).toEqual([]);
    // In the browser, the same view is kept.
    leave(2);
    expect(retiredKeys(client)).toEqual([2]);
  });
});
