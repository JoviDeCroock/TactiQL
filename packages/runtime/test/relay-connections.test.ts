/**
 * Inserts into and removes from a Relay connection as GitHub declares one (the compiler's
 * fixture `connections`: `Issue.labels` a nullable `LabelConnection`, its `edges` and `nodes`
 * nullable lists of nullable items), compiled by tsrs and run with React on urql's document
 * cache and on Graphcache with the `keys` tactiql generates. Each of the three ways a page names
 * the list (`issue.labels({ first: 10 })`, its `?.nodes`, its `?.edges`) takes a label the
 * repository has (query data as the value), a new one (a literal), and a remove from that list
 * alone: the repository's own list of labels keeps it. Requests are counted by operation: an
 * insert or remove asks its list once the mutation succeeds, and nothing before. A page that
 * shows the count and the edges' cursors beside the rows is asked again whatever refetch says,
 * and an edge inserted at the end has the cursor of the edge that was last.
 */
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  Client,
  cacheExchange,
  fetchExchange,
  subscriptionExchange,
  type Exchange,
  type ExecutionResult,
} from '@urql/core';
import { normalizedCache as graphcache } from '../src/graphcache.ts';
import { buildSchema, execute, parse } from 'graphql';
import { Window } from 'happy-dom';
import { afterAll, describe, expect, it } from 'vitest';
import {
  Compiler,
  generateGraphcacheModule,
  mutationAsks,
  resolveConfig,
  SchemaModel,
  type LinkedOperation,
} from '../../compiler/src/index.ts';
import { requestLog } from '../src/testing.ts';
import { quiet, until } from './scenarios.ts';

const window = new Window({ url: 'http://localhost/' });
for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event'] as const) {
  Object.defineProperty(globalThis, key, {
    value: key === 'window' ? window : window[key],
    configurable: true,
    writable: true,
  });
}
const { Suspense, createElement: h, act } = await import('react');
const { createRoot } = await import('react-dom/client');
const { Provider } = await import('../src/react.ts');
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const here = dirname(fileURLToPath(import.meta.url));
const fixture = join(here, '../../compiler/test/fixtures/connections');
const sources = join(here, '..', 'src');
const scratch = join(here, '.scratch', `relay-connections-${process.pid}`);
afterAll(() => rmSync(scratch, { recursive: true, force: true }));
const sdl = readFileSync(join(fixture, 'schema.graphql'), 'utf8');
const scalars = { DateTime: 'string' };
const PAGES = [
  'LabelsByConnection',
  'LabelsByNodes',
  'LabelsByEdges',
  'LabelsCounted',
  'LabelsQuiet',
  'LabelsLocal',
  'LabelsLive',
  'LabelsLiveCounted',
  'StargazersEdge',
] as const;

/** The fixture compiled by tsrs, the pages and the generated modules written as an app's build would. */
async function compile(out: string) {
  const root = join(scratch, 'tsrs');
  mkdirSync(root, { recursive: true });
  cpSync(fixture, root, { recursive: true });
  const config = resolveConfig({ root, schema: 'schema.graphql', backend: 'tsrs', scalars });
  const compiler = await Compiler.create(config);
  try {
    compiler.writeSchemaModule();
    compiler.update({ created: [config.output] });
    const result = compiler.check();
    mkdirSync(out, { recursive: true });
    for (const file of ['graphql.ts', ...PAGES.map((page) => `${page}.tsx`)]) {
      const path = join(root, 'src', file);
      const code =
        (file === 'graphql.ts' ? undefined : compiler.transform(path, undefined, { verify: true })?.code) ??
        readFileSync(path, 'utf8');
      const resolved = code.replace(
        /(["'])@tactiql\/runtime(?:\/(\w+))?\1/g,
        (_match, quote: string, entry: string | undefined) =>
          `${quote}${join(sources, `${entry ?? 'index'}.ts`)}${quote}`,
      );
      writeFileSync(join(out, file), (file.endsWith('.tsx') ? '/** @jsxImportSource react */\n' : '') + resolved);
    }
    writeFileSync(
      join(out, 'graphql.cache.ts'),
      generateGraphcacheModule(SchemaModel.fromSDL(sdl), { keyFields: ['id'], schema: false }),
    );
    return result;
  } finally {
    compiler.close();
  }
}

const out = join(scratch, 'app');
const { diagnostics, operations } = await compile(out);
const modules = Object.fromEntries(
  await Promise.all(
    PAGES.map(
      async (page) =>
        [page, (await import(pathToFileURL(join(out, `${page}.tsx`)).href)) as Record<string, unknown>] as const,
    ),
  ),
);
const pages: Record<string, unknown> = {
  ...Object.fromEntries(PAGES.map((page) => [page, modules[page]![page]])),
  LabelsLiveRefetched: modules.LabelsLiveCounted!.LabelsLiveRefetched,
};
const generated = (await import(pathToFileURL(join(out, 'graphql.cache.ts')).href)) as {
  graphcache: Record<string, unknown>;
};

/**
 * What `tactiql print` says is asked again after the mutation `name`: the queries it names as asked or
 * maybe asked. Each query the runtime asks after a mutation has to be one of them (see `run`).
 */
const printed = (name: string) => {
  const mutation = operations.find((operation) => operation.name === name) as LinkedOperation | undefined;
  if (!mutation) throw new Error(`no operation ${name}`);
  const queries = operations.filter((operation) => operation.kind === 'query');
  return mutationAsks(mutation, queries)
    .filter((ask) => ask.asked !== 'no')
    .map((ask) => ask.query);
};

interface Label {
  __typename: 'Label';
  id: string;
  name: string;
  color: string;
  description: string | null;
}

/** GitHub's shapes, served: a repository with three labels, issue 1 labelled bug, issue 2 bug and docs. A mutation's answer is held until the test releases it. */
function createServer() {
  const label = (id: string, name: string, color: string): Label => ({
    __typename: 'Label',
    id,
    name,
    color,
    description: null,
  });
  const labels = [label('L1', 'bug', 'd73a4a'), label('L2', 'docs', '0075ca'), label('L3', 'ui', '0e8a16')];
  const issue = (id: string, number: number, on: string[]) => ({
    __typename: 'Issue' as const,
    id,
    number,
    title: `issue ${number}`,
    viewerCanLabel: true,
    reactionGroups: [],
    on,
  });
  const issues = [issue('I1', 1, ['L1']), issue('I2', 2, ['L1', 'L2'])];
  /** A connection as GitHub's: edges with cursors, nodes, pageInfo and the count of all of it. */
  const connection = (list: readonly Label[], first?: number) => {
    const shown = list.slice(0, first ?? list.length);
    return {
      __typename: 'LabelConnection',
      edges: shown.map((node) => ({ __typename: 'LabelEdge', cursor: `cursor:${node.id}`, node })),
      nodes: shown,
      pageInfo: {
        __typename: 'PageInfo',
        endCursor: shown.length ? `cursor:${shown.at(-1)!.id}` : null,
        startCursor: shown.length ? `cursor:${shown[0]!.id}` : null,
        hasNextPage: shown.length < list.length,
        hasPreviousPage: false,
      },
      totalCount: list.length,
    };
  };
  const issueObject = (found: (typeof issues)[number]) => ({
    ...found,
    labels: ({ first }: { first?: number }) =>
      connection(
        found.on.map((id) => labels.find((each) => each.id === id)!),
        first,
      ),
  });
  const viewer = { __typename: 'User' as const, id: 'U1', login: 'octocat' };
  /** Who starred the repository, and when: hubot, and the viewer once addStar ran. */
  const stars = [
    { node: { __typename: 'User' as const, id: 'U2', login: 'hubot' }, starredAt: '2026-01-01T00:00:00Z' },
  ];
  const repository = {
    __typename: 'Repository',
    id: 'R1',
    name: 'hello',
    stargazerCount: 0,
    viewerHasStarred: false,
    stargazers: ({ first }: { first?: number }) => {
      const shown = stars.slice(0, first ?? stars.length);
      return {
        __typename: 'StargazerConnection',
        edges: shown.map((star) => ({ __typename: 'StargazerEdge', cursor: `cursor:${star.node.id}`, ...star })),
        nodes: shown.map((star) => star.node),
        pageInfo: {
          __typename: 'PageInfo',
          endCursor: null,
          startCursor: null,
          hasNextPage: shown.length < stars.length,
          hasPreviousPage: false,
        },
        totalCount: stars.length,
      };
    },
    issue: ({ number }: { number: number }) => {
      const found = issues.find((each) => each.number === number);
      return found ? issueObject(found) : null;
    },
    labels: ({ first }: { first?: number }) => connection(labels, first),
  };
  /** The subscriptions open: each event is executed against the schema with their document and variables. */
  const streams: {
    query: string;
    variables: Record<string, unknown>;
    observer: { next(result: ExecutionResult): void };
  }[] = [];
  const server = {
    /** The operations asked, by name, in the order they were sent (subscriptions are not: they come as events). */
    asked: [] as string[],
    /** The mutations' payload names no labelable (`labelable: null`), as a server may answer. */
    answersNull: false,
    /** A label put on (or taken off) issue `number` on the server, and the event of it sent to every open stream of `field`. */
    async event(field: 'labelAdded' | 'labelRemoved', number: number, id: string) {
      const found = issues.find((each) => each.number === number)!;
      found.on = field === 'labelAdded' ? [...found.on, id] : found.on.filter((each) => each !== id);
      const label = labels.find((each) => each.id === id)!;
      for (const stream of streams.filter((each) => each.query.includes(`${field}(`))) {
        stream.observer.next(
          (await execute({
            schema,
            document: parse(stream.query),
            rootValue: { [field]: () => label },
            variableValues: stream.variables,
          })) as ExecutionResult,
        );
      }
    },
    release: () => {},
    held: Promise.resolve(),
    flight: 0,
    hold() {
      server.held = new Promise<void>((resolve) => (server.release = resolve));
    },
    issue: (number: number) =>
      issues
        .find((each) => each.number === number)!
        .on.map((id) => labels.find((each) => each.id === id)!.name)
        .join(' '),
    client(...exchanges: Exchange[]) {
      const forwardSubscription = (request: { query?: string; variables?: Record<string, unknown> }) => ({
        subscribe(observer: { next(result: ExecutionResult): void }) {
          const stream = { query: request.query ?? '', variables: request.variables ?? {}, observer };
          streams.push(stream);
          return { unsubscribe: () => void streams.splice(streams.indexOf(stream), 1) };
        },
      });
      return new Client({
        url: 'http://localhost/graphql',
        exchanges: [...exchanges, subscriptionExchange({ forwardSubscription }), fetchExchange],
        fetch,
        requestPolicy: 'cache-first',
        preferGetMethod: false,
      });
    },
  };
  const schema = buildSchema(sdl);
  const labelled = (input: { labelableId: string; labelIds: string[] }, add: boolean) => {
    const found = issues.find((each) => each.id === input.labelableId);
    if (!found) return { labelable: null };
    found.on = add
      ? [...found.on, ...input.labelIds.filter((id) => !found.on.includes(id))]
      : found.on.filter((id) => !input.labelIds.includes(id));
    return { clientMutationId: null, labelable: server.answersNull ? null : issueObject(found) };
  };
  const rootValue = {
    repository: ({ owner, name }: { owner: string; name: string }) =>
      owner === 'octo' && name === 'hello' ? repository : null,
    viewer: () => viewer,
    addStar: () => {
      stars.push({ node: viewer, starredAt: '2026-12-12T10:00:00Z' });
      return { clientMutationId: null, starrable: repository };
    },
    addLabelsToLabelable: ({ input }: { input: { labelableId: string; labelIds: string[] } }) => labelled(input, true),
    removeLabelsFromLabelable: ({ input }: { input: { labelableId: string; labelIds: string[] } }) =>
      labelled(input, false),
    // A label made in the repository, and (this server's way) put on issue 1 at once.
    createLabel: ({ input }: { input: { name: string; color: string } }) => {
      const made = label(`L${labels.length + 1}`, input.name, input.color);
      labels.push(made);
      issues[0]!.on.push(made.id);
      return { clientMutationId: null, label: made };
    },
  };
  const fetch = async (_url: unknown, init?: { body?: unknown }): Promise<Response> => {
    server.flight++;
    try {
      const body = JSON.parse(String(init?.body)) as {
        query: string;
        operationName?: string;
        variables?: Record<string, unknown>;
      };
      const mutation = body.query.trimStart().startsWith('mutation');
      server.asked.push(body.operationName ?? /^\s*\w+\s+(\w+)/.exec(body.query)?.[1] ?? '?');
      if (mutation) await server.held;
      return Response.json(
        JSON.parse(
          JSON.stringify(
            await execute({ schema, document: parse(body.query), rootValue, variableValues: body.variables ?? {} }),
          ),
        ),
      );
    } finally {
      server.flight--;
    }
  };
  return server;
}

const caches: [string, () => Exchange[]][] = [
  ['document cache', () => [cacheExchange]],
  ['Graphcache with the generated keys', () => [graphcache({ ...generated.graphcache })]],
];

/** What a page shows: the issue's labels, the repository's, and (LabelsCounted) the count line. */
function shown(container: HTMLElement) {
  const names = (selector: string) =>
    [...container.querySelectorAll(`${selector} li`)].map((li) => li.firstChild?.textContent ?? '').join(' ');
  const count = container.querySelector('#count')?.textContent;
  return `${names('#labels')} | ${names('#all')}${count ? ` | ${count}` : ''}`;
}

/**
 * Mounts `page`, clicks the button `click` finds with the mutation's answer held, and returns
 * what shows and what was asked while it is held, and once it answered and every request is in:
 * `asks` requests in all (the mutation's included), counted rather than waited for.
 */
async function run(
  exchanges: Exchange[],
  page: keyof typeof pages & string,
  click: (container: HTMLElement) => Element | null | undefined,
  asks: number,
  answersNull = false,
) {
  const server = createServer();
  server.answersNull = answersNull;
  const client = server.client(...exchanges);
  const log = requestLog(client);
  const container = window.document.createElement('div') as unknown as HTMLElement;
  const screen = createRoot(container);
  try {
    await act(async () =>
      screen.render(
        h(Provider, { value: client } as never, h(Suspense, { fallback: 'Loading' }, h(pages[page] as never))),
      ),
    );
    await until(() => expect(container.querySelector('#labels')).not.toBeNull());
    await act(() => quiet(20));
    const before = shown(container);
    server.asked.length = 0;
    server.hold();
    await act(async () => void (click(container) as unknown as { click(): void }).click());
    await until(() => expect(shown(container)).not.toBe(before));
    await act(() => quiet(20));
    const held = { shows: shown(container), asked: [...server.asked] };
    server.release();
    await until(() => expect(server.asked.length).toBeGreaterThanOrEqual(asks), 10_000);
    await until(() => expect(server.flight).toBe(0), 10_000);
    await act(() => quiet(30));
    await until(() => expect(server.flight).toBe(0));
    const after = { shows: shown(container), asked: [...server.asked] };
    // tactiql print never says less than the runtime does: each query asked after the mutation is one print names.
    const mutation = after.asked[0]!;
    expect(
      after.asked.slice(1).filter((name) => !printed(mutation).includes(name)),
      `asked after ${mutation} but not in tactiql print`,
    ).toEqual([]);
    // Why each query was asked after the mutation, as the request log says.
    const rules = log
      .filter((entry) => entry.kind === 'query' && entry.outcome === 'network' && entry.cause?.rule !== undefined)
      .map((entry) => `${entry.operation}: ${entry.cause!.rule}`);
    return { before, held, after, server, rules };
  } finally {
    log.stop();
    await act(async () => screen.unmount());
  }
}

/**
 * Mounts `page` and sends the server's events one at a time: what shows after each, and what
 * was asked from its event to the next (subscriptions are not requests).
 */
async function live(
  exchanges: Exchange[],
  page: keyof typeof pages & string,
  events: readonly ['labelAdded' | 'labelRemoved', number, string, number?][],
) {
  const server = createServer();
  const client = server.client(...exchanges);
  const container = window.document.createElement('div') as unknown as HTMLElement;
  const screen = createRoot(container);
  try {
    await act(async () =>
      screen.render(
        h(Provider, { value: client } as never, h(Suspense, { fallback: 'Loading' }, h(pages[page] as never))),
      ),
    );
    await until(() => expect(container.querySelector('#labels')).not.toBeNull());
    await act(() => quiet(20));
    const steps = [{ shows: shown(container), asked: [] as string[] }];
    // An event's fourth: the requests it is to ask, counted rather than waited for.
    for (const [field, number, id, asks = 0] of events) {
      server.asked.length = 0;
      await act(async () => server.event(field, number, id));
      await until(() => expect(server.asked.length).toBeGreaterThanOrEqual(asks), 10_000);
      await act(() => quiet(30));
      await until(() => expect(server.flight).toBe(0));
      await act(() => quiet(20));
      steps.push({ shows: shown(container), asked: [...server.asked] });
    }
    return steps;
  } finally {
    await act(async () => screen.unmount());
  }
}

/** The button of the repository's label `name` (add it to the issue), or of the issue's (remove it). */
const add = (name: string) => (container: HTMLElement) =>
  [...container.querySelectorAll('#all button')].find((button) => button.textContent === name);
const drop = (name: string) => (container: HTMLElement) =>
  [...container.querySelectorAll('#labels li')]
    .find((li) => li.firstChild?.textContent === name)
    ?.querySelector('button');

describe('an insert into a Relay connection, as GitHub declares one', () => {
  it('compiles the connection, its nodes and its edges; refuses an edge field, a keyless holder and data without a read field', () => {
    const errors = diagnostics
      .filter((diagnostic) => diagnostic.severity === 'error')
      .map((diagnostic) => `${diagnostic.file.split('/').pop()} ${diagnostic.code}[${diagnostic.recipe}]`);
    expect(errors.sort()).toEqual([
      'LabelsData.tsx TACTIQL1129[data]',
      ...Array(4).fill('LabelsLocalErrors.tsx TACTIQL1127[derived]'),
      'Reactors.tsx TACTIQL1127[keyless]',
      'Stargazers.tsx TACTIQL1129[edge]',
      'StargazersEdgeErrors.tsx TACTIQL1129[edge]',
      'StargazersEdgeErrors.tsx TACTIQL1129[edge]',
      'StargazersEdgeErrors.tsx TACTIQL1129[literal]',
    ]);
    const warnings = diagnostics
      .filter((diagnostic) => diagnostic.severity === 'warning')
      .map((diagnostic) => `${diagnostic.file.split('/').pop()} ${diagnostic.code}`);
    expect(warnings.filter((warning) => warning.includes('TACTIQL1363'))).toEqual([
      'LabelsCounted.tsx TACTIQL1363',
      'LabelsCounted.tsx TACTIQL1363',
    ]);
    expect(warnings.filter((warning) => warning.includes('TACTIQL1364'))).toEqual([
      'LabelsLiveCounted.tsx TACTIQL1364',
      'LabelsLiveCounted.tsx TACTIQL1364',
    ]);
    const counted = Object.fromEntries(
      operations
        .filter((operation) => (operation as LinkedOperation).counted)
        .map((operation) => [operation.name, (operation as LinkedOperation).counted]),
    );
    // An edge's own field a page reads (starredAt, given with insert.edge) is counted as the cursor is: no result carries it.
    expect(counted).toEqual({
      LabelsCounted_addLabelsToLabelableMutation: { insert: true },
      LabelsCounted_removeLabelsFromLabelableMutation: { remove: true },
      StargazersEdge_star_addStarMutation: { insert: true },
    });
  });

  for (const [cacheName, exchanges] of caches) {
    for (const page of ['LabelsByConnection', 'LabelsByNodes', 'LabelsByEdges'] as const) {
      it(`${cacheName}, ${page}: a label of the repository shows in the issue's list at once, and the list is asked once it is added`, async () => {
        const { before, held, after } = await run(exchanges(), page, add('ui'), 2);
        expect(before).toBe('bug | bug docs ui');
        expect(held).toEqual({ shows: 'ui bug | bug docs ui', asked: [`${page}_addLabelsToLabelableMutation`] });
        expect(after).toEqual({
          shows: 'bug ui | bug docs ui',
          asked: [`${page}_addLabelsToLabelableMutation`, `${page}Query`],
        });
      });
      it(`${cacheName}, ${page}: a new label (a literal) shows at once`, async () => {
        const { held, after } = await run(exchanges(), page, (container) => container.querySelector('#create'), 2);
        expect(held).toEqual({ shows: 'new bug | bug docs ui', asked: [`${page}_create_createLabelMutation`] });
        expect(after).toEqual({
          shows: 'bug new | bug docs ui new',
          asked: [`${page}_create_createLabelMutation`, `${page}Query`],
        });
      });
      it(`${cacheName}, ${page}: a remove from the issue's list leaves the repository's list alone`, async () => {
        const { held, after } = await run(exchanges(), page, drop('bug'), 2);
        expect(held).toEqual({ shows: ' | bug docs ui', asked: [`${page}_removeLabelsFromLabelableMutation`] });
        expect(after).toEqual({
          shows: ' | bug docs ui',
          asked: [`${page}_removeLabelsFromLabelableMutation`, `${page}Query`],
        });
      });
    }

    // The query that holds the issue is asked for the remove, once, whether or not the result names
    // the issue (`labelable` is a nullable Labelable): print's link reason is the result's to meet
    // (`when the result names an Issue`), the remove's the query's (`when it holds the Issue`).
    it(`${cacheName}: a remove from the issue's list asks the query that holds the issue once, for the remove, also when the result names no issue`, async () => {
      const asked = ['LabelsByNodes_removeLabelsFromLabelableMutation', 'LabelsByNodesQuery'];
      for (const answersNull of [false, true]) {
        const { after, rules } = await run(exchanges(), 'LabelsByNodes', drop('bug'), 2, answersNull);
        expect({ answersNull, asked: after.asked, rules }).toEqual({
          answersNull,
          asked,
          rules: ['LabelsByNodesQuery: Label removed'],
        });
      }
    });

    it(`${cacheName}: an edge inserted at the end has the last edge's cursor; with refetch: false the count is asked again`, async () => {
      const { before, held, after, server } = await run(exchanges(), 'LabelsCounted', add('ui'), 2);
      expect(before).toBe('bug docs | bug docs ui | 2 labels, after cursor:L2');
      // The row shows at once; the count is the server's, and a page asked after the last cursor asks what it asked before.
      expect(held).toEqual({
        shows: 'bug docs ui | bug docs ui | 2 labels, after cursor:L2',
        asked: ['LabelsCounted_addLabelsToLabelableMutation'],
      });
      expect(after).toEqual({
        shows: 'bug docs ui | bug docs ui | 3 labels, after cursor:L3',
        asked: ['LabelsCounted_addLabelsToLabelableMutation', 'LabelsCountedQuery'],
      });
      expect(server.issue(2)).toBe('bug docs ui');
    });

    it(`${cacheName}: an insert into the const that holds the nodes, and a remove from the nodes a destructuring took, change the issue's list`, async () => {
      const added = await run(exchanges(), 'LabelsLocal', add('ui'), 2);
      expect(added.held).toEqual({
        shows: 'ui bug | bug docs ui',
        asked: ['LabelsLocal_addLabelsToLabelableMutation'],
      });
      expect(added.after).toEqual({
        shows: 'bug ui | bug docs ui',
        asked: ['LabelsLocal_addLabelsToLabelableMutation', 'LabelsLocalQuery'],
      });
      const removed = await run(exchanges(), 'LabelsLocal', drop('bug'), 2);
      expect(removed.held).toEqual({
        shows: ' | bug docs ui',
        asked: ['LabelsLocal_removeLabelsFromLabelableMutation'],
      });
      expect(removed.after).toEqual({
        shows: ' | bug docs ui',
        asked: ['LabelsLocal_removeLabelsFromLabelableMutation', 'LabelsLocalQuery'],
      });
    });

    it(`${cacheName}: a subscription puts each label added into the issue's list and takes each removed out of it alone, asking nothing`, async () => {
      expect(
        await live(exchanges(), 'LabelsLive', [
          ['labelAdded', 1, 'L3'],
          ['labelRemoved', 1, 'L1'],
        ]),
      ).toEqual([
        { shows: 'bug | bug docs ui', asked: [] },
        { shows: 'bug ui | bug docs ui', asked: [] },
        { shows: 'ui | bug docs ui', asked: [] },
      ]);
    });

    it(`${cacheName}: a count beside the rows events change stays the one from before them (TACTIQL1364), unless refetch asks the list on each event`, async () => {
      expect(
        await live(exchanges(), 'LabelsLiveCounted', [
          ['labelAdded', 2, 'L3'],
          ['labelRemoved', 2, 'L1'],
        ]),
      ).toEqual([
        { shows: 'bug docs |  | 2 labels', asked: [] },
        { shows: 'bug docs ui |  | 2 labels', asked: [] },
        { shows: 'docs ui |  | 2 labels', asked: [] },
      ]);
      expect(await live(exchanges(), 'LabelsLiveRefetched', [['labelAdded', 2, 'L3', 1]])).toEqual([
        { shows: 'bug docs |  | 2 labels', asked: [] },
        { shows: 'bug docs ui |  | 3 labels', asked: ['LabelsLiveCounted_LabelsLiveRefetchedQuery'] },
      ]);
    });

    it(`${cacheName}: an insert into edges with a field of their own gives it with edge: { starredAt }, and the row shows at once`, async () => {
      const { before, held, after } = await run(
        exchanges(),
        'StargazersEdge',
        (container) => container.querySelector('#star'),
        2,
      );
      expect(before).toBe('hubot since 2026-01-01T00:00:00Z | ');
      expect(held).toEqual({
        shows: 'octocat since 2026-12-12T09:00:00Z hubot since 2026-01-01T00:00:00Z | ',
        asked: ['StargazersEdge_star_addStarMutation'],
      });
      expect(after).toEqual({
        shows: 'hubot since 2026-01-01T00:00:00Z octocat since 2026-12-12T10:00:00Z | ',
        asked: ['StargazersEdge_star_addStarMutation', 'StargazersEdgeQuery'],
      });
    });

    it(`${cacheName}: an existing label (query data) with refetch: false shows at once and asks nothing again, whatever the result has`, async () => {
      const { before, held, after, server } = await run(exchanges(), 'LabelsQuiet', add('ui'), 1);
      expect(before).toBe('bug | bug docs ui');
      expect(held).toEqual({ shows: 'ui bug | bug docs ui', asked: ['LabelsQuiet_addLabelsToLabelableMutation'] });
      // The result has the issue, no label: the row is the server's label already, and stays where the insert put it.
      expect(after).toEqual({ shows: 'ui bug | bug docs ui', asked: ['LabelsQuiet_addLabelsToLabelableMutation'] });
      expect(server.issue(1)).toBe('bug ui');
    });

    it(`${cacheName}: a remove with refetch: false from a list whose count a page reads is asked again`, async () => {
      const { held, after } = await run(exchanges(), 'LabelsCounted', drop('bug'), 2);
      expect(held).toEqual({
        shows: 'docs | bug docs ui | 2 labels, after cursor:L2',
        asked: ['LabelsCounted_removeLabelsFromLabelableMutation'],
      });
      expect(after).toEqual({
        shows: 'docs | bug docs ui | 1 labels, after cursor:L2',
        asked: ['LabelsCounted_removeLabelsFromLabelableMutation', 'LabelsCountedQuery'],
      });
    });
  }
});
