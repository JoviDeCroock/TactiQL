/**
 * What `tactiql print <mutation>` says is asked again after a mutation call (`mutationAsks`, as
 * `tactiql print --json` gives it) against what the request log says was asked, for the calls of
 * the optimistic and list scenarios: an optimistic value, an insert into a list and into a
 * feed, a remove from a list and from a feed, the rule alone, a list result, a result that
 * moves a link, `refetch: false` and `refetch: ['Todo']`, an insert with `refetch: false` (into a
 * list and into a feed: asked nothing), and a failed call. The program is
 * the compiler's fixture `print-scenarios`, as an app writes it: a list, a todo by id, a feed
 * with its second page loaded (`loadMore()`), and an `api.live()` query read outside any
 * component; it is compiled (tsrs, the CLI's default), and runs with React against the server
 * of `optimistic.ts`, everything mounted.
 *
 * The contract, per scenario and query: print's `yes` is asked, `no` is not, `may` (the data
 * decides: print says on what) is either, a failed call asks nothing. Every request a mutation
 * causes has a `cause.rule`; with urql's document cache, in print's words, and a query print
 * names that is not asked is in the mutation's `skipped`. A feed asked again is asked for every
 * page it has loaded. With Graphcache the app is compiled as a project on Graphcache is
 * (`graphcache: true`), and print's verdict is its rule (a query that holds an object of the
 * result and reads a field the result does not carry, `reads Todo.text`, or shows no object of a
 * type of the result at a link or in a list of it, `link to User from Todo`: in the log's words too),
 * the call's own (its `refetch`, `remove`, `insert`) and Graphcache's own asks (see `verdicts`).
 */
import { appendFileSync, cpSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { effect } from '@preact/signals-core';
import { cacheExchange } from '@urql/core';
import { normalizedCache as graphcache } from '../src/graphcache.ts';
import { buildSchema, printSchema } from 'graphql';
import { Window } from 'happy-dom';
import { afterAll, describe, expect, it } from 'vitest';
import { compileLimit, lookUntil } from '../../../vitest.shared.ts';
import {
  Compiler,
  mutationAsks,
  resolveConfig,
  type AfterMutation,
  type LinkedOperation,
  type MutationAsk,
  type MutationCache,
} from '../../compiler/src/index.ts';
import { afterCacheExchange } from '../src/reasons.ts';
import { requestLog } from '../src/testing.ts';
import { createServer, optimisticSDL } from './optimistic.ts';
import { until } from './scenarios.ts';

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
const { act } = await import('react');
const { Provider } = await import('../src/react.ts');
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const here = dirname(fileURLToPath(import.meta.url));
const fixture = join(here, '../../compiler/test/fixtures/print-scenarios');
const sources = join(here, '..', 'src');
const scratch = join(here, '.scratch', `print-scenarios-${process.pid}`);
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

type Backend = 'tsrs' | 'typescript';

type Rule = { readonly cache: MutationCache; readonly rows: readonly AfterMutation[] };

/**
 * The fixture compiled by one backend: its operations, the rule after each mutation as print has
 * it (by the mutation's name), and (with `out`) its modules written as an app's build would.
 * `graphcache`: compiled as a project on Graphcache.
 */
async function compile(backend: Backend, out?: string, graphcache = false) {
  const root = join(scratch, `${backend}${graphcache ? '-graphcache' : ''}`);
  rmSync(root, { recursive: true, force: true });
  mkdirSync(root, { recursive: true });
  cpSync(fixture, root, { recursive: true });
  // Said either way: the copy is under a package that depends on Graphcache, which the compiler would take as the app's.
  const config = resolveConfig({ root, schema: 'schema.graphql', backend, signals: true, graphcache });
  const started = performance.now();
  const compiler = await Compiler.create(config);
  try {
    const result = compiler.check();
    const files = readdirSync(join(root, 'src')).filter((file) => /\.tsx?$/.test(file) && !file.startsWith('graphql'));
    if (out) {
      mkdirSync(out, { recursive: true });
      for (const file of ['graphql.ts', ...files]) {
        const path = join(root, 'src', file);
        const code =
          (file === 'graphql.ts' ? undefined : compiler.transform(path, undefined, { verify: true })?.code) ??
          readFileSync(path, 'utf8');
        const resolved = code.replace(
          /(["'])@tactiql\/runtime(?:\/(\w+))?\1/g,
          (_match, quote: string, entry: string | undefined) =>
            `${quote}${join(sources, `${entry ?? 'index'}.ts`)}${quote}`,
        );
        writeFileSync(join(out, file.replace(/\.tsx$/, '.ts')), resolved);
      }
    }
    const queries = queriesOf(result.operations);
    const rules = new Map<string, Rule>(
      result.operations
        .filter((each) => each.kind === 'mutation')
        .map((each) => [each.name, compiler.afterMutation(each, queries)] as const),
    );
    return { diagnostics: result.diagnostics, operations: result.operations, rules, ms: performance.now() - started };
  } finally {
    compiler.close();
  }
}

const queriesOf = (linked: readonly LinkedOperation[]) => linked.filter((operation) => operation.kind === 'query');

/**
 * Print's verdict per query (`asks` of `tactiql print --json`), by the project's rule (`rule`). With
 * Graphcache, beside its rule and the call's own asks (its `refetch`, `remove`, `insert`),
 * Graphcache's own: it asks every query that can hold a type again itself when the result has an
 * object of it the cache has not seen (9.0.3: `addTodo`'s new todo, `assign`'s new author),
 * whatever `refetch` says. Which objects are new only the cache knows: "may".
 */
function verdicts(
  operation: LinkedOperation,
  queries: readonly LinkedOperation[],
  cache: Cache,
  rule: Rule | undefined,
): MutationAsk[] {
  const said = mutationAsks(operation, queries, [], rule);
  if (cache === 'document') return said;
  return said.map((verdict) => {
    const held = (queries.find((query) => query.name === verdict.query)?.typenames ?? []).filter((type) =>
      operation.typenames.includes(type),
    );
    return held.length && verdict.asked === 'no'
      ? {
          ...verdict,
          asked: 'may' as const,
          why: [`it can hold ${held.join(', ')} (Graphcache's own: when the result has one it has not seen)`],
        }
      : verdict;
  });
}

type Cache = 'document' | 'Graphcache';

/** The scenarios, by the call each makes (`calls.tsx`, `Feed.tsx`), and how its mutation ends. */
const scenarios: { name: string; call: string; fails?: boolean }[] = [
  { name: 'an optimistic value', call: 'optimistic' },
  { name: 'an optimistic value, the mutation fails', call: 'optimistic', fails: true },
  { name: 'the rule alone (rename)', call: 'plain' },
  { name: 'an insert into a list', call: 'insert' },
  { name: 'an insert into a feed', call: 'insertIntoFeed' },
  { name: 'a new object, nothing inserted', call: 'added' },
  { name: 'a remove from lists', call: 'remove' },
  { name: 'a remove from a feed', call: 'removeFromFeed' },
  { name: 'a removal, nothing removed', call: 'removed' },
  { name: 'a list result (setAll)', call: 'all' },
  { name: 'a result that moves a link (assign)', call: 'moved' },
  { name: 'refetch: false', call: 'quiet' },
  { name: "refetch: ['Todo']", call: 'typed' },
  { name: 'a union result the code narrows (retitle)', call: 'narrowed' },
  { name: 'a union result the code does not narrow (star)', call: 'unnarrowed' },
  { name: 'an insert into a list with refetch: []', call: 'insertNone' },
  { name: 'an insert into a list with refetch: false', call: 'insertQuiet' },
  { name: 'an insert into a feed with refetch: false', call: 'insertIntoFeedQuiet' },
];

/** The mutation operation of a call (one per call site: `calls_optimistic_…`, `Feed_insertIntoFeed_…`). */
const operationOf = (operations: readonly LinkedOperation[], call: string) => {
  const found = operations.find(
    (each) => each.kind === 'mutation' && new RegExp(`^(calls|Feed)_${call}_`).test(each.name),
  );
  if (!found)
    throw new Error(
      `no operation of the call ${call}: ${operations
        .filter((each) => each.kind === 'mutation')
        .map((each) => each.name)
        .join(', ')}`,
    );
  return found;
};

/** The app a compile wrote to `out`: its operations, rules and components. */
async function app(compiled: Awaited<ReturnType<typeof compile>>, out: string) {
  const load = async <T>(file: string) => (await import(pathToFileURL(join(out, file)).href)) as T;
  const { Todos } = await load<{ Todos: () => string }>('Todos.ts');
  const { Detail } = await load<{ Detail: (props: { id: string }) => string }>('Detail.ts');
  const { Feed } = await load<{ Feed: (props: { out: Record<string, unknown> }) => string }>('Feed.ts');
  const { Calls } = await load<{ Calls: (props: { out: Record<string, unknown> }) => string }>('calls.ts');
  /**
   * The live query (`export const current = connect(client).live(...)` in `live.ts`) made anew
   * for a client: the compiled module, its `client` import the one given.
   */
  let made = 0;
  async function liveFor(client: unknown) {
    const name = `live-${++made}.ts`;
    (globalThis as { tactiqlClient?: unknown }).tactiqlClient = client;
    const code = readFileSync(join(out, 'live.ts'), 'utf8');
    expect(code).toContain("import { client } from './client';");
    writeFileSync(
      join(out, name),
      code.replace(
        "import { client } from './client';",
        'const client = (globalThis as { tactiqlClient?: never }).tactiqlClient!;',
      ),
    );
    const module = await load<{ current: { dispose(): void }; shown: () => string }>(name);
    return { dispose: () => module.current.dispose(), text: module.shown };
  }
  return { ...compiled, queries: queriesOf(compiled.operations), Todos, Detail, Feed, Calls, liveFor };
}

const tsrs = await compile('tsrs', join(scratch, 'app'));
const typescript = await compile('typescript');
const onGraphcache = await compile('tsrs', join(scratch, 'app-graphcache'), true);
const apps = {
  document: await app(tsrs, join(scratch, 'app')),
  Graphcache: await app(onGraphcache, join(scratch, 'app-graphcache')),
};
const operations = tsrs.operations;

/** With `TACTIQL_PRINT_TABLE=<file>`, the tables and the compile times go to that file. */
const report = (text: string) => {
  const file = process.env.TACTIQL_PRINT_TABLE;
  if (file) appendFileSync(file, `${text}\n\n`);
};

const wait = (ms: number) => act(() => new Promise<void>((resolve) => setTimeout(resolve, ms)));

/**
 * After a mutation: until its asks are all out and answered. A feed asked again asks its second
 * page once the first answered, so a feed with one page asked is not done; then nothing more may
 * come for 150 ms, the time an ask the rule does not make has to show (a stall only gives it more).
 */
async function settled(log: ReturnType<typeof requestLog>): Promise<void> {
  const asks = () =>
    log.filter(
      (each) =>
        (each.kind === 'query' || each.kind === 'page') && each.outcome === 'network' && each.reason !== 'mount',
    );
  const feedsWhole = () => {
    const pages = new Map<string, number>();
    for (const each of asks())
      if (each.kind === 'page') pages.set(each.operation, (pages.get(each.operation) ?? 0) + 1);
    return [...pages.values()].every((count) => count >= 2);
  };
  await lookUntil(
    async () => {
      const before = asks().length;
      await wait(150);
      return feedsWhole() && asks().length === before;
    },
    (done) => done,
    { timeout: 20_000, every: 1 },
  );
}

describe('tactiql print <mutation> against the request log: optimistic values, inserts, removes, feeds, api.live', () => {
  it('compiles the fixture against the schema of the server it runs on, the same by either backend', () => {
    expect(tsrs.diagnostics).toEqual([]);
    expect(typescript.diagnostics).toEqual([]);
    expect(onGraphcache.diagnostics).toEqual([]);
    const strip = (sdl: string) => printSchema(buildSchema(sdl));
    expect(strip(readFileSync(join(fixture, 'schema.graphql'), 'utf8'))).toBe(strip(optimisticSDL));
    for (const scenario of scenarios) {
      const of = (linked: readonly LinkedOperation[]) =>
        mutationAsks(operationOf(linked, scenario.call), queriesOf(linked));
      expect(of(typescript.operations), scenario.name).toEqual(of(operations));
    }
    report(`compiled in ${Math.round(tsrs.ms)} ms (tsrs), ${Math.round(typescript.ms)} ms (typescript)`);
  });

  it('says an insert with refetch: false asks no query again, its list included', () => {
    for (const call of ['insertQuiet', 'insertIntoFeedQuiet']) {
      const asks = mutationAsks(operationOf(operations, call), queriesOf(operations));
      expect(
        asks.filter((ask) => ask.asked !== 'no'),
        call,
      ).toEqual([]);
      expect(
        operationOf(operations, call).insertsInto?.map((target) => target.quiet),
        call,
      ).toEqual(['you said refetch: false; the row is at the start until the list is next asked']);
    }
  });

  for (const cache of ['document', 'Graphcache'] as const) {
    it(
      `[${cache}] every scenario: print's yes is asked, no is not, may is either; each ask says why`,
      async () => {
        const table: string[] = [
          '| scenario | query | print says | request log says | agree |',
          '| --- | --- | --- | --- | --- |',
        ];
        const disagreements: string[] = [];
        const { operations, queries, rules, Todos, Detail, Feed, Calls, liveFor } = apps[cache];
        for (const scenario of scenarios) {
          const operation = operationOf(operations, scenario.call);
          const said = verdicts(operation, queries, cache, rules.get(operation.name));
          const server = createServer();
          const client = server.client(cache === 'Graphcache' ? graphcache() : cacheExchange, afterCacheExchange());
          const calls: Record<string, unknown> = {};
          const container = window.document.createElement('div') as unknown as HTMLElement;
          const screen = createRoot(container);
          const live = await liveFor(client);
          const reading = effect(() => void live.text());
          try {
            await act(async () =>
              screen.render(
                h(
                  Provider,
                  { value: client } as never,
                  h(
                    Suspense,
                    { fallback: 'Loading' },
                    h('p', { key: 'todos' }, h(Todos as never)),
                    h('p', { key: 'detail' }, h(Detail as never, { id: 't1' })),
                    h('p', { key: 'feed' }, h(Feed as never, { out: calls })),
                    h('p', { key: 'calls' }, h(Calls as never, { out: calls })),
                  ),
                ),
              ),
            );
            await until(() =>
              expect(calls.optimistic && !container.textContent!.includes('Loading') && live.text() !== '-').toBe(true),
            );
            // The feed's second page.
            await act(async () => void (await (calls.more as () => Promise<void>)()));
            await until(() => expect(container.querySelectorAll('p')[2]!.textContent!.match(/:[ox]/g)).toHaveLength(4));
            await wait(50);
            const mounted = new Set(server.requests.map((request) => request.operation));
            const log = requestLog(client);
            if (scenario.fails) server.fail = (request) => request.operation === operation.name;
            const call = calls[scenario.call] as () => Promise<unknown>;
            await act(async () => void (await call().catch(() => undefined)));
            await settled(log);
            const entry = log.find((each) => each.kind === 'mutation')!;
            const sent = log.filter(
              (each) =>
                (each.kind === 'query' || each.kind === 'page') &&
                each.outcome === 'network' &&
                each.reason !== 'mount',
            );
            for (const each of sent) {
              expect(
                each.cause?.rule ?? (each.reason === 'stale' ? each.cause?.name : undefined),
                `${scenario.name} › ${each.operation}: ${each.reason} without a cause.rule`,
              ).toBeTruthy();
            }
            const asked = new Map<string, string[]>();
            for (const each of sent)
              asked.set(each.operation, [
                ...(asked.get(each.operation) ?? []),
                each.cause?.rule ?? `${each.reason} (${each.cause?.name})`,
              ]);
            // The mutation's own asks, in its rule's words; a feed's consistency (a later page whose
            // parameter moved once page one changed) is the feed's own rule.
            const ruledBy = new Map<string, string[]>();
            for (const each of sent)
              if (each.reason === 'mutation')
                ruledBy.set(each.operation, [...(ruledBy.get(each.operation) ?? []), each.cause?.rule ?? '-']);
            const pages = new Map<string, number>();
            for (const each of sent)
              if (each.kind === 'page') pages.set(each.operation, (pages.get(each.operation) ?? 0) + 1);
            const skipped = new Map<string, string[]>();
            for (const skip of entry?.skipped ?? [])
              skipped.set(skip.operation, [...(skipped.get(skip.operation) ?? []), skip.rule]);
            for (const verdict of said) {
              if (!mounted.has(verdict.query)) continue;
              const says = scenario.fails ? 'no' : verdict.asked;
              const printed =
                says === 'no'
                  ? 'not asked again'
                  : `${says === 'yes' ? 'asked again' : 'may be asked again'}: ${verdict.why.join('; ')}`;
              const was = asked.has(verdict.query);
              const ran = was
                ? `asked ×${asked.get(verdict.query)!.length}: ${[...new Set(asked.get(verdict.query))].join('; ')}`
                : skipped.has(verdict.query)
                  ? `left alone: ${skipped.get(verdict.query)!.join('; ')}`
                  : 'not asked';
              const agree = says === 'may' || (says === 'yes') === was;
              table.push(
                `| ${scenario.name} | ${verdict.query} | ${printed} | ${ran} | ${agree ? (says === 'may' ? 'conditional' : 'yes') : '**NO**'} |`,
              );
              if (!agree)
                disagreements.push(`${scenario.name} › ${verdict.query}: print "${printed}", runtime "${ran}"`);
              // A feed asked again is asked for both pages it has.
              if (pages.has(verdict.query) && pages.get(verdict.query)! < 2)
                disagreements.push(
                  `${scenario.name} › ${verdict.query}: asked for ${pages.get(verdict.query)} of its 2 pages`,
                );
              if (scenario.fails) continue;
              const base = (words: string) => words.replace(/ \(.*\)$/, '').replace(/\(.*$/, '');
              // With Graphcache, the rule's own asks (`reads Todo.text`, a null link or an empty list:
              // `link to User from Todo`, `list of Todo`) in print's words; Graphcache's own have none of print's.
              if (cache !== 'document') {
                for (const rule of new Set(ruledBy.get(verdict.query))) {
                  const own = rule.startsWith('reads ') || rule.startsWith('link to ') || rule.startsWith('list of ');
                  if (own && !verdict.why.some((why) => base(why) === base(rule)))
                    disagreements.push(
                      `${scenario.name} › ${verdict.query}: the log says "${rule}", print "${verdict.why.join('; ')}"`,
                    );
                }
                continue;
              }
              if (was) {
                for (const rule of new Set(ruledBy.get(verdict.query))) {
                  if (!verdict.why.some((why) => base(why) === base(rule)))
                    disagreements.push(
                      `${scenario.name} › ${verdict.query}: the log says "${rule}", print "${verdict.why.join('; ')}"`,
                    );
                }
              } else if (says !== 'no' && !skipped.has(verdict.query)) {
                disagreements.push(
                  `${scenario.name} › ${verdict.query}: print "${printed}"; not asked, and not in the mutation's skipped`,
                );
              }
            }
            log.stop();
          } finally {
            reading();
            live.dispose();
            await act(async () => screen.unmount());
          }
        }
        report(`[${cache}]\n${table.join('\n')}`);
        expect(disagreements).toEqual([]);
      },
      compileLimit(7),
    );
  }
});
