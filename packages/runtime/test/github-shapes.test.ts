/**
 * GitHub's shapes after a mutation whose result carries only the key of the issue a page shows:
 * `addReaction` (the page reads the issue's reaction groups, a list of objects without keys, and
 * a count with arguments under them), `addLabelsToLabelable` (`labels(first:)`, a field with
 * arguments) and `addComment` (`timelineItems(first:)`, a union under a field with arguments).
 * The program is the compiler's fixture `gh-shapes`, compiled as an app compiles it, run with
 * React against a server on its schema, with urql's document cache and with Graphcache.
 *
 * What holds on both caches: after a mutation settles, the page shows nothing of the issue
 * older than the mutation, and its query is asked once for it; with `refetch: false` it is not
 * asked, and shows what it showed.
 */
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { cacheExchange, Client, fetchExchange, type Exchange } from '@urql/core';
import { normalizedCache as graphcache } from '../src/graphcache.ts';
import { buildSchema, graphql } from 'graphql';
import { Window } from 'happy-dom';
import { afterAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import { Compiler, resolveConfig } from '../../compiler/src/index.ts';
import { afterCacheExchange } from '../src/reasons.ts';
import { requestLog } from '../src/testing.ts';
import { until } from './scenarios.ts';

// react-dom decides whether it can use the DOM when it loads, so the window comes first.
const window = new Window({ url: 'http://localhost/' });
for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event'] as const) {
  Object.defineProperty(globalThis, key, {
    value: key === 'window' ? window : window[key],
    configurable: true,
    writable: true,
  });
}
const { Suspense, createElement: h } = await import('react');
const { createRoot } = await import('react-dom/client');
const { Provider } = await import('../src/react.ts');

const here = dirname(fileURLToPath(import.meta.url));
const fixture = join(here, '../../compiler/test/fixtures/gh-shapes');
const sources = join(here, '..', 'src');
const scratch = join(here, '.scratch', `github-shapes-${process.pid}`);
afterAll(() => rmSync(scratch, { recursive: true, force: true }));
const sdl = readFileSync(join(fixture, 'schema.graphql'), 'utf8');

type Cache = 'document' | 'Graphcache';

/**
 * What the compiler writes once it lists a list without keys as carried (every query reads no
 * more of its items than the result selects): `reactionGroups` in the fields of the reacting
 * call's issue and comment (its `subject` is a Reactable).
 */
const listed = (code: string) =>
  code.replace(
    /(const \$tactiql_calls_reactShown_addReactionMutation = .*?"entities":\{)(.*?\}\})/,
    (_match, head: string, entities: string) =>
      head +
      entities.replace(
        /"(Issue|IssueComment)":\{"keys":\["id"\],"fields":\[\]\}/g,
        '"$1":{"keys":["id"],"fields":["reactionGroups"]}',
      ),
  );

/** The fixture compiled as a project on the cache is, its modules written as an app's build would. */
async function compile(cache: Cache, carried = false) {
  const root = join(scratch, `${cache}${carried ? '-carried' : ''}`);
  rmSync(root, { recursive: true, force: true });
  mkdirSync(join(root, 'src'), { recursive: true });
  const files = readdirSync(join(fixture, 'src'));
  writeFileSync(join(root, 'schema.graphql'), sdl);
  writeFileSync(join(root, 'tsconfig.json'), readFileSync(join(fixture, 'tsconfig.json'), 'utf8'));
  for (const file of files) writeFileSync(join(root, 'src', file), readFileSync(join(fixture, 'src', file), 'utf8'));
  // Said either way: the copy is under a package that depends on Graphcache, which the compiler would take as the app's.
  const config = resolveConfig({
    root,
    schema: 'schema.graphql',
    backend: 'typescript',
    graphcache: cache === 'Graphcache',
  });
  const compiler = await Compiler.create(config);
  try {
    compiler.writeSchemaModule();
    compiler.update({ created: [config.output] });
    const result = compiler.check();
    const out = join(root, 'out', 'src');
    mkdirSync(out, { recursive: true });
    for (const file of ['graphql.ts', ...files.filter((file) => file.endsWith('.tsx'))]) {
      const path = join(root, 'src', file);
      const compiled =
        (file === 'graphql.ts' ? undefined : compiler.transform(path, undefined, { verify: true })?.code) ??
        readFileSync(path, 'utf8');
      const code = carried && file === 'calls.tsx' ? listed(compiled) : compiled;
      if (carried && file === 'calls.tsx' && code === compiled)
        throw new Error("the reacting call's entities are not where the test looks for them");
      const resolved = code.replace(
        /(["'])@tactiql\/runtime(?:\/(\w+))?\1/g,
        (_match, quote: string, entry: string | undefined) =>
          `${quote}${join(sources, `${entry ?? 'index'}.ts`)}${quote}`,
      );
      writeFileSync(join(out, file.replace(/\.tsx$/, '.ts')), resolved);
    }
    const load = async <T>(file: string) => (await import(pathToFileURL(join(out, file)).href)) as T;
    const { IssuePage } = await load<{ IssuePage: (props: { id: string }) => string }>('IssuePage.ts');
    const { Calls } = await load<{ Calls: (props: { id: string }) => Record<string, () => Promise<unknown>> }>(
      'calls.ts',
    );
    const { ReactionBar } = await load<{ ReactionBar: (props: { id: string }) => string }>('ReactionBar.ts');
    return { diagnostics: result.diagnostics, IssuePage, Calls, ReactionBar };
  } finally {
    compiler.close();
  }
}

/** The issue I1 on a server of the fixture's schema; `requests` names each operation it answered. */
function server() {
  const schema = buildSchema(sdl);
  const reactions = new Map([
    ['THUMBS_UP', { count: 1, mine: false }],
    ['HEART', { count: 2, mine: false }],
  ]);
  const labels = ['triage'];
  const timeline: object[] = [{ __typename: 'IssueComment', id: 'C1', body: 'first', reactionGroups: [] }];
  let reactionIds = 0;
  const issue = () => ({
    __typename: 'Issue',
    id: 'I1',
    title: 'Crash on start',
    reactionGroups: [...reactions].map(([content, { count, mine }]) => ({
      __typename: 'ReactionGroup',
      content,
      viewerHasReacted: mine,
      reactors: () => ({ __typename: 'ReactorConnection', totalCount: count }),
    })),
    labels: () => ({
      __typename: 'LabelConnection',
      nodes: labels.map((name) => ({ __typename: 'Label', id: name, name })),
    }),
    timelineItems: () => ({ __typename: 'IssueTimelineConnection', nodes: [...timeline] }),
  });
  const root = {
    issue: ({ id }: { id: string }) => (id === 'I1' ? issue() : null),
    addReaction: ({ input }: { input: { content: string } }) => {
      const group = reactions.get(input.content)!;
      if (!group.mine) reactions.set(input.content, { count: group.count + 1, mine: true });
      return {
        reaction: { __typename: 'Reaction', id: `R${++reactionIds}`, content: input.content },
        subject: issue(),
      };
    },
    addLabelsToLabelable: ({ input }: { input: { labelIds: string[] } }) => {
      for (const name of input.labelIds) {
        labels.push(name);
        timeline.push({
          __typename: 'LabeledEvent',
          id: `L${timeline.length}`,
          label: { __typename: 'Label', id: name, name },
        });
      }
      return { labelable: issue() };
    },
    addComment: ({ input }: { input: { body: string } }) => {
      const comment = {
        __typename: 'IssueComment',
        id: `C${timeline.length + 1}`,
        body: input.body,
        reactionGroups: [],
      };
      timeline.push(comment);
      return { commentEdge: { node: comment }, subject: issue() };
    },
  };
  const requests: string[] = [];
  const fetch = async (_url: unknown, init?: { body?: unknown }) => {
    const body = JSON.parse(String(init?.body)) as {
      query: string;
      variables?: Record<string, unknown>;
      operationName?: string;
    };
    requests.push(body.operationName ?? /(?:query|mutation)\s+(\w+)/.exec(body.query)![1]!);
    await new Promise((resolve) => setTimeout(resolve, 5));
    const result = await graphql({ schema, source: body.query, variableValues: body.variables, rootValue: root });
    return new Response(JSON.stringify(result), { headers: { 'content-type': 'application/json' } });
  };
  return { fetch, requests };
}

/** Graphcache as the generated options give it: abstract types by the schema, the keyless types said. */
const keyless = () => null;
const withGraphcache = () =>
  graphcache({
    possibleTypes: {
      Node: ['IssueComment', 'Issue', 'Label', 'LabeledEvent', 'Reaction'],
      Reactable: ['Issue', 'IssueComment'],
      Labelable: ['Issue'],
      IssueTimelineItem: ['IssueComment', 'LabeledEvent'],
    },
    keys: {
      ReactionGroup: keyless,
      ReactorConnection: keyless,
      LabelConnection: keyless,
      IssueTimelineConnection: keyless,
      IssueCommentEdge: keyless,
      AddReactionPayload: keyless,
      AddLabelsToLabelablePayload: keyless,
      AddCommentPayload: keyless,
    },
  });

const BEFORE = 'Crash on start | THUMBS_UP:1:-,HEART:2:- | triage | comment first';
const scenarios: { call: string; shows: string; asked: number }[] = [
  { call: 'react', shows: 'Crash on start | THUMBS_UP:1:-,HEART:3:mine | triage | comment first', asked: 1 },
  {
    call: 'label',
    shows: 'Crash on start | THUMBS_UP:1:-,HEART:2:- | triage,bug | comment first,labeled bug',
    asked: 1,
  },
  {
    call: 'comment',
    shows: 'Crash on start | THUMBS_UP:1:-,HEART:2:- | triage | comment first,comment second',
    asked: 1,
  },
  // The result carries the groups under the issue, not its title, labels or timeline: asked.
  { call: 'reactShown', shows: 'Crash on start | THUMBS_UP:1:-,HEART:3:mine | triage | comment first', asked: 1 },
  // The app said `refetch: false`: the page keeps what it shows.
  { call: 'reactQuietly', shows: BEFORE, asked: 0 },
];

const apps = { document: await compile('document'), Graphcache: await compile('Graphcache') };
const carriedApps = { document: await compile('document', true), Graphcache: await compile('Graphcache', true) };

describe(
  "GitHub's shapes after a mutation that carries only the issue's key",
  () => {
    it('compile on both caches', () => {
      expect(apps.document.diagnostics).toEqual([]);
      expect(apps.Graphcache.diagnostics).toEqual([]);
      expect(carriedApps.document.diagnostics).toEqual([]);
      expect(carriedApps.Graphcache.diagnostics).toEqual([]);
    });

    for (const cache of ['document', 'Graphcache'] as const) {
      for (const scenario of scenarios) {
        it(`[${cache}] ${scenario.call}: the page shows the issue as the mutation left it, asked ${scenario.asked === 1 ? 'once' : 'not at all'}`, async () => {
          const { IssuePage, Calls } = apps[cache];
          const asked = await run(
            cache,
            () => IssuePage({ id: 'I1' }),
            Calls,
            BEFORE,
            scenario.call,
            scenario.shows,
            'IssuePageQuery',
          );
          expect(asked.count, asked.log).toBe(scenario.asked);
        });
      }
    }

    // A reaction bar with a query of its own reads the groups alone, which the reacting call's
    // result carries: asked once while the compiler does not list them as carried (the patch then
    // writes nothing of objects without keys), not at all once it does (written whole).
    for (const cache of ['document', 'Graphcache'] as const) {
      for (const carried of [false, true]) {
        it(`[${cache}] reactShown: the reaction bar shows the groups the server returned, asked ${carried ? 'not at all where the result lists them as carried' : 'once otherwise'}`, async () => {
          const { ReactionBar, Calls } = (carried ? carriedApps : apps)[cache];
          const asked = await run(
            cache,
            () => ReactionBar({ id: 'I1' }),
            Calls,
            'THUMBS_UP:1:-,HEART:2:-',
            'reactShown',
            'THUMBS_UP:1:-,HEART:3:mine',
            'ReactionBarQuery',
          );
          expect(asked.count, asked.log).toBe(carried ? 0 : 1);
        });
      }
    }
  },
  compileLimit(5),
);

/** Renders `show` with the calls on the cache, makes `call`, and counts the requests of `query` after it once the screen shows `after`. */
async function run(
  cache: Cache,
  show: () => string,
  Calls: (props: { id: string }) => Record<string, () => Promise<unknown>>,
  before: string,
  call: string,
  after: string,
  query: string,
) {
  const { fetch, requests } = server();
  const exchanges: Exchange[] = [
    cache === 'Graphcache' ? withGraphcache() : cacheExchange,
    afterCacheExchange(),
    fetchExchange,
  ];
  const client = new Client({
    url: 'http://127.0.0.1:9/graphql',
    exchanges,
    fetch: fetch as never,
    preferGetMethod: false,
  });
  const held: { calls?: Record<string, () => Promise<unknown>> } = {};
  function Page() {
    return h('p', null, show());
  }
  function Host() {
    held.calls = Calls({ id: 'I1' });
    return null;
  }
  const container = window.document.createElement('div') as unknown as HTMLElement;
  const root = createRoot(container);
  try {
    root.render(
      h(Provider, { value: client } as never, h(Suspense, { fallback: h('p', null, 'Loading') }, h(Page), h(Host))),
    );
    await until(() => expect(container.textContent).toBe(before));
    const log = requestLog(client);
    const sent = requests.length;
    await held.calls![call]!();
    await until(() => expect(container.textContent).toBe(after));
    // Anything more the mutation would ask has had its time.
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(container.textContent).toBe(after);
    const count = requests.slice(sent).filter((name) => name === query).length;
    const lines = log.lines.join('\n');
    log.stop();
    return { count, log: lines };
  } finally {
    root.unmount();
  }
}
