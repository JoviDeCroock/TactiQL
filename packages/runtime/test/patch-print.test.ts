/**
 * What `tactiql print <mutation>` says will be asked again after a mutation call, against what
 * the request log says was asked, name by name, for each scenario of `patch.ts`. The program
 * is the compiler's fixture `patch-print`: the views of those scenarios and one call per
 * scenario, as an app writes them (the help desk's schema). It is compiled, and the same
 * compiler gives print's verdict per query: `asks` of `tactiql print --json` (`mutationAsks`),
 * which is urql's document cache's; with Graphcache, the fixture is compiled as a project on
 * Graphcache is (`graphcache: true`) and print's verdict is its rule (a query that holds an
 * object of the result and reads a field the result does not carry), the patch's, `refetch`'s
 * and `remove`'s asks, and Graphcache's own lists. Then the compiled program runs with React against the help desk's server, every view mounted: `yes` must be
 * asked, `no` must not be, `may` (the data decides; print says on what) may be either, and
 * a failed call asks nothing. The snapshot is print's verdicts, each held against the log.
 */
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { normalizedCache as graphcache } from '../src/graphcache.ts';
import { Window } from 'happy-dom';
import { afterAll, describe, expect, it } from 'vitest';
import { Compiler, mutationAsks, patchReaches, resolveConfig, type LinkedOperation } from '../../compiler/src/index.ts';
import { requestLog, type RequestLog } from '../src/testing.ts';
import { helpdeskSDL, helpdeskServer } from './helpdesk.ts';
import { gate } from './optimistic.ts';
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
const { Component, Suspense, createElement: h } = await import('react');
const { createRoot } = await import('react-dom/client');
const { Provider } = await import('../src/react.ts');

const here = dirname(fileURLToPath(import.meta.url));
const fixture = join(here, '../../compiler/test/fixtures/patch-print');
const sources = join(here, '..', 'src');
const scratch = join(here, '.scratch', `patch-print-${process.pid}`);
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

/**
 * The fixture's modules, compiled and loaded from a build directory, and its operations as the
 * compiler links them. `graphcache`: compiled as a project on Graphcache.
 */
async function compile(graphcache: boolean) {
  const root = join(scratch, graphcache ? 'project-graphcache' : 'project');
  rmSync(root, { recursive: true, force: true });
  mkdirSync(join(root, 'src'), { recursive: true });
  const files = readdirSync(join(fixture, 'src')).filter((file) => file.endsWith('.tsx'));
  writeFileSync(join(root, 'schema.graphql'), readFileSync(join(fixture, 'schema.graphql'), 'utf8'));
  writeFileSync(join(root, 'tsconfig.json'), readFileSync(join(fixture, 'tsconfig.json'), 'utf8'));
  for (const file of files) writeFileSync(join(root, 'src', file), readFileSync(join(fixture, 'src', file), 'utf8'));
  const config = resolveConfig({
    root,
    schema: 'schema.graphql',
    backend: 'typescript',
    graphcache,
    mutationResults: 'shared',
  });
  const compiler = await Compiler.create(config);
  try {
    const result = compiler.check();
    const out = join(root, 'out', 'src');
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
    const queries = result.operations.filter((each) => each.kind === 'query');
    /**
     * Print's verdict per query after a mutation call, as `tactiql print <mutation> --json` gives
     * it (`asks`), by the project's rule. With Graphcache, beside its rule and the call's own
     * asks, Graphcache's own: it asks a query with a list of a type the result is an object of
     * again itself when that object is new to it, whatever `refetch` says (9.0.3): beside what
     * print says (tactiql's ask of an empty list of the type), not in its place.
     */
    const rules = new Map(
      result.operations
        .filter((each) => each.kind === 'mutation')
        .map((each) => [each.name, compiler.afterMutation(each, queries)] as const),
    );
    const verdicts = (operation: LinkedOperation) => {
      const reaches = operation.patch
        ? patchReaches(compiler.schema, operation.patch, operation.entities, queries)
        : [];
      const said = mutationAsks(operation, queries, reaches, rules.get(operation.name));
      if (!graphcache) return said;
      return said.map((verdict) => {
        const lists = (LISTS[verdict.query] ?? []).filter((type) => operation.typenames.includes(type));
        // Beside what tactiql asks (an empty list of the type: `list of Comment`), which print says: each is its own.
        const own = `it can hold ${lists.join(', ')} (Graphcache's own: a list of it, asked when the result is one it has not seen)`;
        return lists.length && verdict.asked !== 'yes'
          ? { ...verdict, asked: 'may' as const, why: [...(verdict.asked === 'may' ? verdict.why : []), own] }
          : verdict;
      });
    };
    const load = async <T>(file: string) => (await import(pathToFileURL(join(out, file)).href)) as T;
    return {
      diagnostics: result.diagnostics,
      operations: result.operations,
      verdicts,
      load,
      schema: readFileSync(join(fixture, 'schema.graphql'), 'utf8'),
    };
  } finally {
    compiler.close();
  }
}

type View = (props: { id?: string }) => string;
type Call = () => Promise<unknown>;
type Calls = (props: { id: string; refetch: false | readonly 'Ticket'[] }) => Record<string, Call>;

class Boundary extends Component<{ children?: unknown }, { error: Error | undefined }> {
  override state = { error: undefined as Error | undefined };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  override render() {
    return this.state.error ? h('p', null, `error: ${this.state.error.message}`) : (this.props.children as never);
  }
}

/** A compiled project's views and calls, as the scenarios mount them. */
async function app(project: Awaited<ReturnType<typeof compile>>) {
  const views: [string, View, { id?: string }][] = [];
  for (const name of ['Ticket', 'Tickets', 'CommentCount', 'OpenCount', 'Comments']) {
    const module = await project.load<Record<string, View>>(`${name}.ts`);
    views.push([name, module[name]!, name === 'Tickets' || name === 'OpenCount' ? {} : { id: 't1' }]);
  }
  const { Calls } = await project.load<{ Calls: Calls }>('calls.ts');
  return { ...project, views, Calls };
}

const apps = { document: await app(await compile(false)), Graphcache: await app(await compile(true)) };

/** The scenarios of `patch.ts`, by the call of `calls.tsx` each makes, and how its mutation ends. */
const scenarios: { name: string; call: string; refetch?: false | readonly 'Ticket'[]; ends?: 'fails' | 'twice' }[] = [
  { name: 'alone, on a mutation that returns an object', call: 'alone' },
  { name: 'beside optimistic', call: 'besideOptimistic' },
  { name: 'beside insert', call: 'besideInsert' },
  { name: 'beside remove', call: 'besideRemove' },
  { name: 'on a mutation that returns a list', call: 'list' },
  { name: 'on a mutation that returns a payload wrapper', call: 'payload' },
  { name: 'on a mutation that returns a scalar', call: 'scalar' },
  { name: 'where the result carries the field', call: 'carried' },
  { name: 'with refetch: false', call: 'refetchFalse' },
  { name: 'with refetch: []', call: 'refetchNone' },
  { name: "with refetch: ['Ticket']", call: 'refetchType' },
  { name: 'with refetch a variable that is false', call: 'refetchVariable', refetch: false },
  { name: "with refetch a variable that is ['Ticket']", call: 'refetchVariable', refetch: ['Ticket'] },
  { name: 'a failure', call: 'alone', ends: 'fails' },
  { name: "a second mutation's patch while the first is on its way", call: 'alone', ends: 'twice' },
];

/** The lists each query of the fixture holds, by the type of their items. */
const LISTS: Record<string, readonly string[]> = { TicketsQuery: ['Ticket'], CommentsQuery: ['Comment'] };

/**
 * The queries the mutation asked the server again, with the request log's reason: `cause.rule`
 * (`-` where it gives none), or `stale: patch` for a query asked for the server's value of a
 * patched field once no mutation that writes it runs any more.
 */
const asked = (log: RequestLog) =>
  new Map(
    log
      .filter(
        (entry) =>
          entry.kind === 'query' &&
          entry.outcome === 'network' &&
          (entry.reason === 'mutation' || (entry.reason === 'stale' && entry.cause?.name === 'patch')),
      )
      .map((entry) => [entry.operation, entry.reason === 'stale' ? 'stale: patch' : (entry.cause?.rule ?? '-')]),
  );
const settle = () => new Promise((resolve) => setTimeout(resolve, 150));

describe('tactiql print <mutation> against the request log, for each patch scenario', () => {
  it('compiles the fixture against the help desk the scenarios run on', () => {
    expect(apps.document.diagnostics).toEqual([]);
    expect(apps.Graphcache.diagnostics).toEqual([]);
    // The help desk's schema, but for `run`, which only the hand-written scenarios give.
    const strip = (sdl: string) =>
      sdl
        .replace(/^#.*\n/gm, '')
        .replace(/\(run: Int\)|, run: Int/g, '')
        .replace(/\s*"Nothing[^"]*"\s*ping: Boolean/, '')
        .replace(/\s+/g, ' ')
        .trim();
    expect(strip(apps.document.schema)).toBe(strip(helpdeskSDL));
  });

  for (const cache of ['document', 'Graphcache'] as const) {
    const rows: string[] = [];
    const { operations, verdicts: verdictsOf, views, Calls } = apps[cache];

    for (const scenario of scenarios) {
      it(`[${cache}] ${scenario.name}`, async () => {
        const server = helpdeskServer();
        const client = server.client(cache === 'Graphcache' ? graphcache() : undefined);
        const held: { calls?: Record<string, Call> } = {};
        function Host() {
          held.calls = Calls({ id: 't1', refetch: scenario.refetch ?? false });
          return null;
        }
        const container = window.document.createElement('div') as unknown as HTMLElement;
        const root = createRoot(container);
        const tree = h(
          Provider,
          { value: client } as never,
          h(
            Boundary,
            null,
            h(
              Suspense,
              { fallback: h('p', null, 'Loading') },
              ...views.map(([name, View, props]) => h('p', { key: name }, h(View as never, props))),
              h(Host, { key: 'host' }),
            ),
          ),
        );
        try {
          root.render(tree);
          await until(() => expect(held.calls && !container.textContent!.includes('Loading')).toBe(true));
          const before = container.textContent;
          expect(before).not.toMatch(/error/);
          const log = requestLog(client);
          const call = held.calls![scenario.call]!;
          const operation = operations.find(
            (each) => each.kind === 'mutation' && each.name.startsWith(`calls_${scenario.call}_`),
          )!;
          const verdicts = verdictsOf(operation);

          if (scenario.ends === 'fails') {
            server.fail = (request) => request.operation === operation.name;
            await expect(call()).rejects.toThrow('The server is down');
          } else if (scenario.ends === 'twice') {
            const first = gate();
            let calls = 0;
            server.hold = (request) =>
              request.operation === operation.name && calls++ === 0 ? first.promise : undefined;
            const a = call();
            const b = call();
            first.release();
            await Promise.all([a, b]);
          } else {
            await call();
          }
          // Wait for what print says will be asked, then for anything else.
          const expected =
            scenario.ends === 'fails'
              ? []
              : verdicts.filter((verdict) => verdict.asked === 'yes').map((verdict) => verdict.query);
          await until(() => expect(expected.filter((name) => !asked(log).has(name))).toEqual([]), 3000);
          await settle();
          const sent = asked(log);
          log.stop();

          for (const verdict of verdicts) {
            const was = sent.has(verdict.query);
            const say = scenario.ends === 'fails' ? 'no' : verdict.asked;
            rows.push(
              `${scenario.name} | ${verdict.query}: ${say}${say === 'no' || !verdict.why.length ? '' : ` (${verdict.why.join('; ')})`}`,
            );
            if (say === 'yes')
              expect(
                was,
                `${verdict.query}: print says it is asked (${verdict.why.join('; ')}); the log does not`,
              ).toBe(true);
            if (say === 'no')
              expect(
                was,
                `${verdict.query}: print says it is not asked; the log says it was (${sent.get(verdict.query)})`,
              ).toBe(false);
          }
          // No request print does not know of: every query the mutation asked is one of the project's.
          expect([...sent.keys()].filter((name) => !verdicts.some((verdict) => verdict.query === name))).toEqual([]);
          // And each says why, in words a person can read (`cause.rule`, or `stale: patch`).
          expect([...sent].filter(([, rule]) => rule === '-').map(([name]) => name)).toEqual([]);
        } finally {
          root.unmount();
        }
      });
    }

    // What print says for each scenario, name by name: the log was held against each line above.
    it(`[${cache}] print's verdicts`, () => {
      expect(rows.join('\n')).toMatchSnapshot();
    });
  }
});
