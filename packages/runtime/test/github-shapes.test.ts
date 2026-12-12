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
import { cacheExchange as graphcache } from '@urql/exchange-graphcache';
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
  Object.defineProperty(globalThis, key, { value: key === 'window' ? window : window[key], configurable: true, writable: true });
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

/** The fixture compiled as a project on the cache is, its modules written as an app's build would. */
async function compile(cache: Cache) {
  const root = join(scratch, cache);
  rmSync(root, { recursive: true, force: true });
  mkdirSync(join(root, 'src'), { recursive: true });
  const files = readdirSync(join(fixture, 'src'));
  writeFileSync(join(root, 'schema.graphql'), sdl);
  writeFileSync(join(root, 'tsconfig.json'), readFileSync(join(fixture, 'tsconfig.json'), 'utf8'));
  for (const file of files) writeFileSync(join(root, 'src', file), readFileSync(join(fixture, 'src', file), 'utf8'));
  // Said either way: the copy is under a package that depends on Graphcache, which the compiler would take as the app's.
  const config = resolveConfig({ root, schema: 'schema.graphql', backend: 'typescript', graphcache: cache === 'Graphcache' });
  const compiler = await Compiler.create(config);
  try {
    compiler.writeSchemaModule();
    compiler.update({ created: [config.output] });
    const result = compiler.check();
    const out = join(root, 'out', 'src');
    mkdirSync(out, { recursive: true });
    for (const file of ['graphql.ts', ...files.filter((file) => file.endsWith('.tsx'))]) {
      const path = join(root, 'src', file);
      const code = (file === 'graphql.ts' ? undefined : compiler.transform(path, undefined, { verify: true })?.code) ?? readFileSync(path, 'utf8');
      const resolved = code.replace(/(["'])@nogql\/runtime(?:\/(\w+))?\1/g, (_match, quote: string, entry: string | undefined) => `${quote}${join(sources, `${entry ?? 'index'}.ts`)}${quote}`);
      writeFileSync(join(out, file.replace(/\.tsx$/, '.ts')), resolved);
    }
    const load = async <T,>(file: string) => (await import(pathToFileURL(join(out, file)).href)) as T;
    const { IssuePage } = await load<{ IssuePage: (props: { id: string }) => string }>('IssuePage.ts');
    const { Calls } = await load<{ Calls: (props: { id: string }) => Record<string, () => Promise<unknown>> }>('calls.ts');
    return { diagnostics: result.diagnostics, IssuePage, Calls };
  } finally {
    compiler.close();
  }
}

/** The issue I1 on a server of the fixture's schema; `requests` names each operation it answered. */
function server() {
  const schema = buildSchema(sdl);
  const reactions = new Map([['THUMBS_UP', { count: 1, mine: false }], ['HEART', { count: 2, mine: false }]]);
  const labels = ['triage'];
  const timeline: object[] = [{ __typename: 'IssueComment', id: 'C1', body: 'first', reactionGroups: [] }];
  let reactionIds = 0;
  const issue = () => ({
    __typename: 'Issue',
    id: 'I1',
    title: 'Crash on start',
    reactionGroups: [...reactions].map(([content, { count, mine }]) => ({ __typename: 'ReactionGroup', content, viewerHasReacted: mine, reactors: () => ({ __typename: 'ReactorConnection', totalCount: count }) })),
    labels: () => ({ __typename: 'LabelConnection', nodes: labels.map((name) => ({ __typename: 'Label', id: name, name })) }),
    timelineItems: () => ({ __typename: 'IssueTimelineConnection', nodes: [...timeline] }),
  });
  const root = {
    issue: ({ id }: { id: string }) => (id === 'I1' ? issue() : null),
    addReaction: ({ input }: { input: { content: string } }) => {
      const group = reactions.get(input.content)!;
      if (!group.mine) reactions.set(input.content, { count: group.count + 1, mine: true });
      return { reaction: { __typename: 'Reaction', id: `R${++reactionIds}`, content: input.content }, subject: issue() };
    },
    addLabelsToLabelable: ({ input }: { input: { labelIds: string[] } }) => {
      for (const name of input.labelIds) {
        labels.push(name);
        timeline.push({ __typename: 'LabeledEvent', id: `L${timeline.length}`, label: { __typename: 'Label', id: name, name } });
      }
      return { labelable: issue() };
    },
    addComment: ({ input }: { input: { body: string } }) => {
      const comment = { __typename: 'IssueComment', id: `C${timeline.length + 1}`, body: input.body, reactionGroups: [] };
      timeline.push(comment);
      return { commentEdge: { node: comment }, subject: issue() };
    },
  };
  const requests: string[] = [];
  const fetch = async (_url: unknown, init?: { body?: unknown }) => {
    const body = JSON.parse(String(init?.body)) as { query: string; variables?: Record<string, unknown>; operationName?: string };
    requests.push(body.operationName ?? /(?:query|mutation)\s+(\w+)/.exec(body.query)![1]!);
    await new Promise((resolve) => setTimeout(resolve, 5));
    const result = await graphql({ schema, source: body.query, variableValues: body.variables, rootValue: root });
    return new Response(JSON.stringify(result), { headers: { 'content-type': 'application/json' } });
  };
  return { fetch, requests };
}

/** Graphcache as the generated options give it: abstract types by the schema, the keyless types said. */
const keyless = () => null;
const withGraphcache = () => graphcache({
  possibleTypes: { Node: ['IssueComment', 'Issue', 'Label', 'LabeledEvent', 'Reaction'], Reactable: ['Issue', 'IssueComment'], Labelable: ['Issue'], IssueTimelineItem: ['IssueComment', 'LabeledEvent'] },
  keys: { ReactionGroup: keyless, ReactorConnection: keyless, LabelConnection: keyless, IssueTimelineConnection: keyless, IssueCommentEdge: keyless, AddReactionPayload: keyless, AddLabelsToLabelablePayload: keyless, AddCommentPayload: keyless },
});

const BEFORE = 'Crash on start | THUMBS_UP:1:-,HEART:2:- | triage | comment first';
const scenarios: { call: string; shows: string; asked: number }[] = [
  { call: 'react', shows: 'Crash on start | THUMBS_UP:1:-,HEART:3:mine | triage | comment first', asked: 1 },
  { call: 'label', shows: 'Crash on start | THUMBS_UP:1:-,HEART:2:- | triage,bug | comment first,labeled bug', asked: 1 },
  { call: 'comment', shows: 'Crash on start | THUMBS_UP:1:-,HEART:2:- | triage | comment first,comment second', asked: 1 },
  // The app said `refetch: false`: the page keeps what it shows.
  { call: 'reactQuietly', shows: BEFORE, asked: 0 },
];

const apps = { document: await compile('document'), Graphcache: await compile('Graphcache') };

describe("GitHub's shapes after a mutation that carries only the issue's key", () => {
  it('compile on both caches', () => {
    expect(apps.document.diagnostics).toEqual([]);
    expect(apps.Graphcache.diagnostics).toEqual([]);
  });

  for (const cache of ['document', 'Graphcache'] as const) {
    for (const scenario of scenarios) {
      it(`[${cache}] ${scenario.call}: the page shows the issue as the mutation left it, asked ${scenario.asked === 1 ? 'once' : 'not at all'}`, async () => {
        const { IssuePage, Calls } = apps[cache];
        const { fetch, requests } = server();
        const exchanges: Exchange[] = [cache === 'Graphcache' ? withGraphcache() : cacheExchange, afterCacheExchange(), fetchExchange];
        const client = new Client({ url: 'http://127.0.0.1:9/graphql', exchanges, fetch: fetch as never, preferGetMethod: false });
        const held: { calls?: Record<string, () => Promise<unknown>> } = {};
        function Page() {
          return h('p', null, IssuePage({ id: 'I1' }));
        }
        function Host() {
          held.calls = Calls({ id: 'I1' });
          return null;
        }
        const container = window.document.createElement('div') as unknown as HTMLElement;
        const root = createRoot(container);
        try {
          root.render(h(Provider, { value: client } as never, h(Suspense, { fallback: h('p', null, 'Loading') }, h(Page), h(Host))));
          await until(() => expect(container.textContent).toBe(BEFORE));
          const log = requestLog(client);
          const sent = requests.length;
          await held.calls![scenario.call]!();
          await until(() => expect(container.textContent).toBe(scenario.shows));
          // Anything more the mutation would ask has had its time.
          await new Promise((resolve) => setTimeout(resolve, 100));
          expect(container.textContent).toBe(scenario.shows);
          expect(requests.slice(sent).filter((name) => name === 'IssuePageQuery'), log.lines.join('\n')).toHaveLength(scenario.asked);
          log.stop();
        } finally {
          root.unmount();
        }
      });
    }
  }
}, compileLimit(5));
