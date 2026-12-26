/**
 * A query mounted later: a screen shows a query, the app goes to another screen (the query is
 * unmounted, its result kept by the cache), something changes the data there (a mutation, a
 * subscription's event), and the app comes back. What the screen shows when it is back, and what
 * the server received from the change on, next to the same screen kept mounted through the change
 * (its twin). React and Preact, urql's document cache and Graphcache, a compiled app
 * (`later-mount.ts`) on a server that counts every request.
 *
 * The rows are of two kinds. "Asked": the twin asks the server (a list of the mutation's type, a
 * field the result does not carry, `refetch: ['User']`, other directive values, a patch of a field
 * the result lacks), and so does the later mount. "Not asked": the twin is patched in place and
 * sends nothing (a feed stable under the field, another todo's toggle, the todo's own toggle,
 * `refetch: false`, a subscription's event).
 *
 * The invariant: a later mount is answered without a request only where a view that had stayed
 * mounted would show the same data without being asked. Each row pins what both show and send;
 * `'as mounted'` is a row where the invariant holds. Where it does not today:
 *
 * - Document cache: in M2 the later mount starts the feed over at page one (React keeps the
 *   screen it replaces mounted for a moment; Preact does not). Where the twin is patched in place
 *   (N2, N3, N4, N5, M1, M3), what the view showed when it left answers the next mount, with the
 *   patches over it (`Retired` in optimistic.ts).
 * - Graphcache: the later mount asks where its twin does not (N1, N4, N5, A1) and does not ask
 *   where its twin does (M1).
 */
import { cacheExchange, fetchExchange, subscriptionExchange, type Client, type Exchange } from '@urql/core';
import { normalizedCache as graphcache } from '../src/graphcache.ts';
import { appendFileSync, rmSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import { lineOf, requestLog } from '../src/testing.ts';
import { build, scratch } from './compiled-project.ts';
import { frameworks, mount, sleep, type Framework } from './framework-views.ts';
import { CONFIG, createServer, FILES, SDL, type Handles, type Sent } from './later-mount.ts';
import { until } from './scenarios.ts';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false;

type App = Record<'ById' | 'List' | 'Comments' | 'Viewer' | 'Feed' | 'Watch' | 'Mutator', unknown> & {
  connect(options: object): { client: Client; setDirectives(values: object): void };
  handles: Handles;
};
const apps = new Map<Framework, App>();
beforeAll(async () => {
  for (const framework of frameworks)
    apps.set(framework, (await build('later-mount', framework, SDL, FILES, 'App.tsx', CONFIG)).exports as App);
}, compileLimit(10));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const caches = {
  'document cache': () => cacheExchange,
  Graphcache: () => graphcache({ keys: { TodoEdge: () => null, PageInfo: () => null, TodoConnection: () => null } }),
} satisfies Record<string, () => Exchange>;
type Cache = keyof typeof caches;

/** A request as the table writes it: the operation (its file's `App_` left out) and its variables, the country only when not the app's (CA). */
const line = (sent: Sent) =>
  [
    sent.operation.replace(/^App_/, ''),
    ...Object.entries(sent.variables)
      .filter(([key, value]) => !(key === 'inContext_country' && value === 'CA'))
      .map(([, value]) => String(value)),
  ].join(' ');

/** What one run saw: the first screen's text when it is back (or, kept mounted, after the change), and every request from the change on. */
interface Seen {
  shows: string;
  sent: string[];
}

/** A row of the table: what the screen shows and the requests, sorted (requests sent together arrive in either order). */
const seen = (shows: string, ...sent: string[]): Seen => ({ shows, sent: sent.sort() });

/**
 * Today, for one cache: the twin kept mounted, and the later mount. `'as mounted'` is the
 * invariant holding: the later mount shows what the twin shows and the server received the same.
 */
interface Pin {
  later: Seen | 'as mounted';
  mounted: Seen;
}

/** Where a row's screens differ from the plain case. */
interface World {
  app: App;
  handles: Handles;
  server: ReturnType<typeof createServer>;
  api: ReturnType<App['connect']>;
  /** A second client on the same server (the Provider switch). */
  other(): ReturnType<App['connect']>;
}

interface Row {
  name: string;
  kind: 'asked' | 'not asked' | 'more';
  /** The caches the case exists under. */
  caches: readonly Cache[];
  /** The first screen. */
  screen(app: App): [unknown, object?][];
  /** The screen in between (the Mutator is always there). */
  away(app: App): [unknown, object?][];
  /** Before leaving: what the first screen does once it shows its data. */
  before?(world: World): Promise<void>;
  /** The change. */
  act(world: World): Promise<void>;
  /** The client of the screen when it is back (the Provider switch). */
  back?(world: World): Client;
  /** Today, by cache (and by framework where the two differ). */
  today: Partial<Record<Cache, Pin | Record<Framework, Pin>>>;
}

const ROWS: Row[] = [];

const both = ['document cache', 'Graphcache'] as const;
const ById = (app: App, id = 't1'): [unknown, object?] => [app.ById, { id }];

ROWS.push(
  {
    name: 'N1 a feed stable under done, toggle(t1)',
    kind: 'not asked',
    caches: both,
    screen: (app) => [[app.Feed]],
    away: () => [],
    act: async ({ handles }) => void (await handles.toggle('t1')),
    today: {
      'document cache': {
        later: 'as mounted',
        mounted: seen('feed: t1 done, t2 open (more);', 'toggle_toggleMutation t1', 'feedPagesQuery null'),
      },
      Graphcache: {
        later: seen('feed: t1 done, t2 open (more);', 'toggle_toggleMutation t1', 'feedPagesQuery null'),
        mounted: seen('feed: t1 done, t2 open (more);', 'toggle_toggleMutation t1'),
      },
    },
  },
  {
    name: 'N2 the todo t1, toggle(t2): another todo',
    kind: 'not asked',
    caches: both,
    screen: (app) => [ById(app)],
    away: () => [],
    act: async ({ handles }) => void (await handles.toggle('t2')),
    today: {
      'document cache': { later: 'as mounted', mounted: seen('t1 one open by Ada;', 'toggle_toggleMutation t2') },
      Graphcache: {
        later: 'as mounted',
        mounted: seen('t1 one open by Ada;', 'toggle_toggleMutation t2', 'ByIdQuery t1'),
      },
    },
  },
  {
    name: 'N3 the todo t1, toggle(t1): its result carries what the screen reads',
    kind: 'not asked',
    caches: both,
    screen: (app) => [ById(app)],
    away: () => [],
    act: async ({ handles }) => void (await handles.toggle('t1')),
    today: {
      'document cache': { later: 'as mounted', mounted: seen('t1 one done by Ada;', 'toggle_toggleMutation t1') },
      Graphcache: { later: 'as mounted', mounted: seen('t1 one done by Ada;', 'toggle_toggleMutation t1') },
    },
  },
  {
    name: 'N4 the list, toggle(t1) with refetch: false',
    kind: 'not asked',
    caches: both,
    screen: (app) => [[app.List]],
    away: () => [],
    act: async ({ handles }) => void (await handles.toggleKeep('t1')),
    today: {
      'document cache': {
        later: 'as mounted',
        mounted: seen('list: t1 done, t2 open, t3 open;', 'toggleKeep_toggleMutation t1'),
      },
      Graphcache: {
        later: seen('list: t1 done, t2 open, t3 open;', 'toggleKeep_toggleMutation t1', 'ListQuery'),
        mounted: seen('list: t1 done, t2 open, t3 open;', 'toggleKeep_toggleMutation t1'),
      },
    },
  },
  {
    name: 'N5 the todo t1, a subscription on the other screen sends t1 changed',
    kind: 'not asked',
    caches: both,
    screen: (app) => [ById(app)],
    away: (app) => [[app.Watch, { id: 't1' }]],
    act: async ({ server }) => {
      await server.change('t1', 'live');
      await sleep(20);
    },
    today: {
      'document cache': { later: 'as mounted', mounted: seen('t1 live open by Ada;') },
      Graphcache: { later: seen('t1 live open by Ada;', 'ByIdQuery t1'), mounted: seen('t1 live open by Ada;') },
    },
  },
  {
    name: "A1 the list, toggle(t1): a list of the mutation's type",
    kind: 'asked',
    caches: both,
    screen: (app) => [[app.List]],
    away: () => [],
    act: async ({ handles }) => void (await handles.toggle('t1')),
    today: {
      'document cache': {
        later: 'as mounted',
        mounted: seen('list: t1 done, t2 open, t3 open;', 'toggle_toggleMutation t1', 'ListQuery'),
      },
      Graphcache: {
        later: seen('list: t1 done, t2 open, t3 open;', 'toggle_toggleMutation t1', 'ListQuery'),
        mounted: seen('list: t1 done, t2 open, t3 open;', 'toggle_toggleMutation t1'),
      },
    },
  },
  {
    name: 'A2 the comments of t1, toggle(t1): a field the result does not carry',
    kind: 'asked',
    caches: both,
    screen: (app) => [[app.Comments, { id: 't1' }]],
    away: () => [],
    act: async ({ handles }) => void (await handles.toggle('t1')),
    today: {
      'document cache': {
        later: 'as mounted',
        mounted: seen('comments: t1 done first;', 'toggle_toggleMutation t1', 'CommentsQuery t1'),
      },
      Graphcache: {
        later: 'as mounted',
        mounted: seen('comments: t1 done first;', 'toggle_toggleMutation t1', 'CommentsQuery t1'),
      },
    },
  },
  {
    name: 'A3 the viewer, toggle(t1) with refetch: [User]',
    kind: 'asked',
    caches: both,
    screen: (app) => [[app.Viewer]],
    away: () => [],
    act: async ({ handles }) => void (await handles.toggleUsers('t1')),
    today: {
      'document cache': {
        later: 'as mounted',
        mounted: seen('viewer: Ada 1;', 'toggleUsers_toggleMutation t1', 'ViewerQuery'),
      },
      Graphcache: {
        later: 'as mounted',
        mounted: seen('viewer: Ada 1;', 'toggleUsers_toggleMutation t1', 'ViewerQuery'),
      },
    },
  },
  {
    name: 'A4 the todo t1 in CA, toggle(t1) in US',
    kind: 'asked',
    caches: both,
    screen: (app) => [ById(app)],
    away: () => [],
    act: async ({ handles }) => void (await handles.toggleUS('t1')),
    today: {
      'document cache': {
        later: 'as mounted',
        mounted: seen('t1 one done by Ada;', 'toggleUS_toggleMutation t1 US', 'ByIdQuery t1'),
      },
      Graphcache: {
        later: 'as mounted',
        mounted: seen('t1 one done by Ada;', 'toggleUS_toggleMutation t1 US', 'ByIdQuery t1'),
      },
    },
  },
  {
    name: 'A5 the viewer, toggle(t1) with a patch of todoCount (one open todo less), a field the result lacks',
    kind: 'asked',
    caches: both,
    screen: (app) => [[app.Viewer]],
    away: () => [],
    act: async ({ handles }) => void (await handles.togglePatched('t1', 1)),
    today: {
      'document cache': {
        later: 'as mounted',
        mounted: seen('viewer: Ada 1;', 'togglePatched_toggleMutation t1', 'ViewerQuery'),
      },
      Graphcache: {
        later: 'as mounted',
        mounted: seen('viewer: Ada 1;', 'togglePatched_toggleMutation t1', 'ViewerQuery'),
      },
    },
  },
  {
    // The result returns the author without todoCount (the operation does not select it), and the
    // patch's count is wrong: the server's count (1) is what both show, the patch's never stays.
    name: 'A5b the viewer, toggle(t1) with a patch of todoCount the server does not agree with (7)',
    kind: 'asked',
    caches: both,
    screen: (app) => [[app.Viewer]],
    away: () => [],
    act: async ({ handles }) => void (await handles.togglePatched('t1', 7)),
    today: {
      'document cache': {
        later: 'as mounted',
        mounted: seen('viewer: Ada 1;', 'togglePatched_toggleMutation t1', 'ViewerQuery'),
      },
      Graphcache: {
        later: 'as mounted',
        mounted: seen('viewer: Ada 1;', 'togglePatched_toggleMutation t1', 'ViewerQuery'),
      },
    },
  },
  {
    name: 'M1 the todo t1, toggle(t2) then setAuthor(t1): the second asks',
    kind: 'more',
    caches: both,
    screen: (app) => [ById(app)],
    away: () => [],
    act: async ({ handles }) => {
      await handles.toggle('t2');
      await sleep(20);
      await handles.setAuthor('t1', 'Lin');
    },
    today: {
      'document cache': {
        later: 'as mounted',
        mounted: seen('t1 one open by Lin;', 'setAuthor_setAuthorMutation t1 Lin', 'toggle_toggleMutation t2'),
      },
      Graphcache: {
        later: seen('t1 one open by Lin;', 'setAuthor_setAuthorMutation t1 Lin', 'toggle_toggleMutation t2'),
        mounted: seen(
          't1 one open by Lin;',
          'setAuthor_setAuthorMutation t1 Lin',
          'toggle_toggleMutation t2',
          'ByIdQuery t1',
        ),
      },
    },
  },
  {
    name: 'M2 a feed of two pages, a todo added to the list on the other screen',
    kind: 'more',
    caches: both,
    screen: (app) => [[app.Feed]],
    away: (app) => [[app.List]],
    before: async ({ handles }) => {
      handles.more();
      await until(() => expect(document.querySelector('[data-screen]')?.textContent).toMatch(/t3/));
    },
    act: async ({ handles }) => void (await handles.add('four')),
    today: {
      'document cache': {
        later: seen('feed: t1 open, t2 open (more);', 'add_addTodoMutation four', 'ListQuery', 'feedPagesQuery null'),
        mounted: seen(
          'feed: t1 open, t2 open, t3 open, n1 open;',
          'add_addTodoMutation four',
          'ListQuery',
          'feedPagesQuery null',
          'feedPagesQuery t2',
        ),
      },
      Graphcache: {
        later: seen('feed: t1 open, t2 open (more);', 'add_addTodoMutation four', 'ListQuery', 'feedPagesQuery null'),
        mounted: seen(
          'feed: t1 open, t2 open, t3 open, n1 open;',
          'add_addTodoMutation four',
          'ListQuery',
          'feedPagesQuery null',
          'feedPagesQuery t2',
        ),
      },
    },
  },
  {
    name: 'M3 the todo t1 shown on the other screen too, toggle(t1)',
    kind: 'more',
    caches: both,
    screen: (app) => [ById(app)],
    away: (app) => [ById(app)],
    act: async ({ handles }) => void (await handles.toggle('t1')),
    today: {
      'document cache': { later: 'as mounted', mounted: seen('t1 one done by Ada;', 'toggle_toggleMutation t1') },
      Graphcache: { later: 'as mounted', mounted: seen('t1 one done by Ada;', 'toggle_toggleMutation t1') },
    },
  },
  {
    name: 'M4 the todo t1, toggle(t1), back under another client',
    kind: 'more',
    caches: both,
    screen: (app) => [ById(app)],
    away: () => [],
    act: async ({ handles }) => void (await handles.toggle('t1')),
    back: (world) => world.other().client,
    today: {
      'document cache': {
        later: 'as mounted',
        mounted: seen('t1 one done by Ada;', 'toggle_toggleMutation t1', 'ByIdQuery t1'),
      },
      Graphcache: {
        later: 'as mounted',
        mounted: seen('t1 one done by Ada;', 'toggle_toggleMutation t1', 'ByIdQuery t1'),
      },
    },
  },
  {
    name: "M5 the todo t1, toggle(t1), then the api's directives set to US",
    kind: 'more',
    caches: both,
    screen: (app) => [ById(app)],
    away: () => [],
    act: async ({ handles, api }) => {
      await handles.toggle('t1');
      await sleep(20);
      api.setDirectives({ inContext: { country: 'US' } });
    },
    today: {
      'document cache': {
        later: 'as mounted',
        mounted: seen('t1 one done by Ada;', 'toggle_toggleMutation t1', 'ByIdQuery t1 US'),
      },
      Graphcache: {
        later: 'as mounted',
        mounted: seen('t1 one done by Ada;', 'toggle_toggleMutation t1', 'ByIdQuery t1 US'),
      },
    },
  },
);

/** A file to write what each row saw to, instead of comparing it (how the table was measured). */
const measured = process.env.LATER_MOUNT_MEASURE;

describe.each(frameworks)('a query mounted later: %s', (framework) => {
  const world = (cache: Cache): World => {
    const app = apps.get(framework)!;
    const server = createServer();
    const connect = () =>
      app.connect({
        url: 'http://127.0.0.1:9/graphql',
        fetch: server.fetch,
        preferGetMethod: false,
        directives: { inContext: { country: 'CA' } },
        exchanges: [
          caches[cache](),
          subscriptionExchange({ forwardSubscription: server.forwardSubscription as never }),
          fetchExchange,
        ],
      });
    return { app, handles: app.handles, server, api: connect(), other: connect };
  };

  const run = async (row: Row, cache: Cache, kept: boolean): Promise<Seen & { log: string[] }> => {
    // One view at a time: the twin runs once the later mount's view is gone.
    const view = mount(framework);
    try {
      return await runIn(view, row, cache, kept);
    } finally {
      view.unmount();
    }
  };

  const runIn = async (
    view: ReturnType<typeof mount>,
    row: Row,
    cache: Cache,
    kept: boolean,
  ): Promise<Seen & { log: string[] }> => {
    const { h } = view;
    const each = (list: [unknown, object?][], prefix: string) =>
      list.map(([component, props], index) => h(component, { key: `${prefix}${index}`, ...props }));
    const w = world(cache);
    const screen = () => h('div', { key: 'screen', 'data-screen': '' }, ...each(row.screen(w.app), 's'));
    const show = (client: Client, ...parts: unknown[]) =>
      view.render(client, ...parts, h(w.app.Mutator, { key: 'mutator' }));
    const first = () => document.querySelector('[data-screen]')?.textContent ?? '';
    /** The screen shows its data (`;` ends each component's text), nothing is loading, and nothing more comes for a moment. */
    const settled = async (screenShown = true) => {
      // Quiet: neither the text nor the requests change for 80 ms (a feed's next page, a refetch),
      // and no fallback is up. React shows a fallback for 300 ms at least, and keeps the screen it
      // replaces mounted under it until then: a mutation meanwhile reaches the queries of that screen.
      for (let last = ''; ;) {
        await until(() => {
          expect(view.text()).not.toMatch(/Loading/);
          if (screenShown) expect(first()).toMatch(/;$/);
        });
        const now = `${view.text()}|${w.server.requests.length}`;
        if (now === last) break;
        last = now;
        await sleep(80);
      }
    };
    const log = requestLog(w.api.client);
    show(w.api.client, screen());
    await settled();
    await row.before?.(w);
    await settled();
    if (!kept) {
      show(w.api.client, h('div', { key: 'away' }, ...each(row.away(w.app), 'a')));
      await settled(false);
    } else {
      show(w.api.client, screen(), h('div', { key: 'away' }, ...each(row.away(w.app), 'a')));
      await settled();
    }
    const from = w.server.requests.length;
    const logged = log.length;
    await row.act(w);
    await sleep(60);
    const client = row.back?.(w) ?? w.api.client;
    if (!kept) show(client, screen());
    else show(client, screen(), h('div', { key: 'away' }, ...each(row.away(w.app), 'a')));
    await settled();
    // Sorted: requests sent together arrive in either order.
    return { shows: first(), sent: w.server.requests.slice(from).map(line).sort(), log: log.slice(logged).map(lineOf) };
  };

  describe.each(Object.keys(caches) as Cache[])('%s', (cache) => {
    const rows = ROWS.filter((row) => row.caches.includes(cache));
    it.each(rows.map((row) => [row.name, row] as const))(
      '%s',
      async (_name, row) => {
        const later = await run(row, cache, false);
        const mounted = await run(row, cache, true);
        const saw = {
          later: { shows: later.shows, sent: later.sent },
          mounted: { shows: mounted.shows, sent: mounted.sent },
        };
        if (measured) {
          appendFileSync(measured, `${JSON.stringify({ framework, cache, row: row.name, ...saw, log: later.log })}\n`);
          return;
        }
        const pinned = row.today[cache]!;
        const pin = 'react' in pinned ? pinned[framework] : pinned;
        expect(saw).toEqual({ later: pin.later === 'as mounted' ? pin.mounted : pin.later, mounted: pin.mounted });
      },
      compileLimit(2),
    );
  });
});
