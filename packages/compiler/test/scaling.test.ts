import { Session } from 'node:inspector/promises';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import {
  applyEdit,
  countRequests as countEditRequests,
  EDITS,
  generate,
  measureEdit,
  type EditCost,
} from '../bench/app.ts';
import {
  BuildSession,
  Compiler,
  hoverAt,
  operationsNamed,
  resolveConfig,
  why,
  type BackendName,
} from '../src/index.ts';
import { operationsIncluding } from '../src/reports/scope.ts';
import { runtimeStub } from './projectRuntime.ts';

const fixture = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'app');
const HOOK = `import { startQuery } from './graphql';\nexport function useData() { return startQuery().todo({ id: 'x' })!; }\n`;

/**
 * Round trips per module of plain code reading schema data through the project's own non-generic helpers: 49.05, one more
 * per program (20 modules) than 49 with interfaces, which is the alias symbol that names the generated `Todo`.
 */
const PLAIN_REQUESTS = 49.05;
/**
 * The same modules, each importing a package that makes no form (lodash), in a program that has react-hook-form: 48.9.
 * They pay nothing for the form rule; a module that does pay for it shows as about 52 or 53.
 */
const FORMS_IN_PROGRAM_REQUESTS = 49;

/**
 * What these tests count (round trips, summaries, the CPU time of this process) is the compiler's own work, which has no
 * code of its own per checker: they run on one. The two checkers' answers are held to the same results by the tests
 * that compile on both (compiler.test.ts, soundness.test.ts and the edit matrix's cut).
 */
const BACKEND: BackendName = 'typescript';

/** A project with the fixture's schema and the given modules under `src/`, and the given packages of this one installed. */
function project(files: Record<string, string>, packages: readonly string[] = []): string {
  const root = mkdtempSync(join(tmpdir(), 'tactiql-scaling-'));
  mkdirSync(join(root, 'src'));
  for (const name of packages) {
    mkdirSync(dirname(join(root, 'node_modules', name)), { recursive: true });
    symlinkSync(join(import.meta.dirname, '..', 'node_modules', name), join(root, 'node_modules', name));
  }
  copyFileSync(runtimeStub, join(root, 'src', 'runtime.d.ts'));
  for (const name of ['schema.graphql', 'tsconfig.json']) copyFileSync(join(fixture, name), join(root, name));
  for (const [name, text] of Object.entries(files)) writeFileSync(join(root, 'src', name), text);
  return root;
}

describe('scaling', () => {
  const backend = BACKEND;
  const roots: string[] = [];
  afterAll(() => {
    for (const root of roots) rmSync(root, { recursive: true, force: true });
  });

  const compilerFor = async (files: Record<string, string>, packages: readonly string[] = []) => {
    const root = project(files, packages);
    roots.push(root);
    return { root, compiler: await Compiler.create(resolveConfig({ root, schema: 'schema.graphql', backend })) };
  };

  /** Counts the synchronous round trips to the checker process from here on. */
  const countRequests = (compiler: Compiler, method?: string) => {
    const counter = { requests: 0 };
    const transport = (
      compiler as unknown as { api: { client: { transport: { requestSync: (...args: unknown[]) => unknown } } } }
    ).api.client.transport;
    const send = transport.requestSync.bind(transport);
    transport.requestSync = (...args: unknown[]) => {
      if (method === undefined || method === args[0]) counter.requests++;
      return send(...args);
    };
    return counter;
  };

  // Compare two sizes once for deterministic request counts. Only CPU measurements need
  // a warmup and repeated samples to account for scheduling on different cores. `check` looks at
  // what the first run of the larger size compiled, after it is measured: no compile of its own.
  const growth = async (
    metric: 'requests' | 'cpu',
    files: (size: number) => Record<string, string>,
    size: number,
    run: (compiler: Compiler, root: string) => void,
    check?: (compiler: Compiler, root: string) => void,
  ) => {
    const measure = async (n: number, runs: number, inspect?: typeof check) => {
      let best = { ms: Infinity, requests: 0 };
      for (let attempt = 0; attempt < runs; attempt++) {
        const { root, compiler } = await compilerFor(files(n));
        try {
          const counter = countRequests(compiler);
          const start = process.cpuUsage();
          run(compiler, root);
          const used = process.cpuUsage(start);
          const ms = (used.user + used.system) / 1000;
          if (ms < best.ms) best = { ms, requests: counter.requests };
          if (attempt === 0) inspect?.(compiler, root);
        } finally {
          compiler.close();
        }
      }
      return best;
    };
    let checked = false;
    const compare = async (runs: number) => {
      const small = await measure(size, runs);
      const large = await measure(size * 2, runs, checked ? undefined : check);
      checked = true;
      return { cpu: large.ms / small.ms, requests: large.requests / Math.max(1, small.requests), small, large };
    };
    if (metric === 'requests') return compare(1);
    await measure(Math.max(1, Math.floor(size / 8)), 1);
    let best = await compare(2);
    for (let round = 1; round < 3 && best.cpu >= 2.5; round++) {
      const result = await compare(2);
      if (result.cpu < best.cpu) best = result;
    }
    return best;
  };

  it(
    'asks once per snapshot about the declaration and properties shared by eight callers',
    async () => {
      const read = 'export function read(props: { todo: { text: string }; label: string }) { return props.todo.text; }';
      const files: Record<string, string> = { 'Read.ts': read };
      for (let i = 0; i < 8; i++) {
        files[`Page${i}.ts`] = `import { startQuery } from './graphql'; import { read } from './Read';
export function page${i}() { return read({ todo: startQuery().todo({ id: 'x' })!, label: 'a' }); }`;
      }
      const { root, compiler } = await compilerFor(files);
      try {
        const counts = countEditRequests(compiler, { expandBatches: true });
        const check = (field: string, removed: string) => {
          counts.clear();
          const result = compiler.check();
          expect(result.diagnostics).toEqual([]);
          expect(result.operations).toHaveLength(8);
          for (const operation of result.operations) {
            expect(operation.document).toContain(field);
            expect(operation.document).not.toContain(removed);
          }
          expect(counts.get('getSignatureFromDeclaration')).toBe(1);
          expect(counts.get('getTypeOfPropertyOfType')).toBe(2);
        };
        check('text', 'done');
        compiler.update({
          overlay: {
            [join(root, 'src', 'Read.ts')]: read
              .replace('text: string', 'done: boolean')
              .replace('todo.text', 'todo.done'),
          },
        });
        check('done', 'text');
      } finally {
        compiler.close();
      }
    },
    compileLimit(1),
  );

  // Up to 4000 calls in 600 functions: each call's reads are merged into the hook's query.
  const bulk = (count: number) => ({
    'Owner.ts': HOOK,
    'Bulk.ts': `import { useData } from './Owner';\n${Array.from(
      { length: count },
      (_, n) =>
        `export function f${n}() { return [${Array.from({ length: n % 3 ? 7 : 6 }, () => 'useData().text').join(', ')}]; }`,
    ).join('\n')}\n`,
  });

  it('compiles a module with thousands of calls of a hook in linear time', async () => {
    const growing = await growth(
      'cpu',
      bulk,
      300,
      (compiler, root) => {
        compiler.transform(join(root, 'src', 'Owner.ts'));
        compiler.transform(join(root, 'src', 'Bulk.ts'));
      },
      (compiler, root) => {
        const owner = compiler.transform(join(root, 'src', 'Owner.ts'))!;
        // Every caller's reads are merged into the hook's selection: one field, no fragments.
        expect(owner.diagnostics).toEqual([]);
        expect(owner.operations[0]!.document).not.toContain('fragment');
        expect(owner.operations[0]!.document).toMatch(/\btext\b/);
        expect(owner.operations[0]!.fragments).toHaveLength(4000);
      },
    );
    expect(growing.cpu, JSON.stringify(growing)).toBeLessThan(3);
    expect(growing.requests, JSON.stringify(growing)).toBeLessThan(2.5);
  });

  it('records what a module with thousands of calls of a hook depends on with work per module, not per call', async () => {
    // Counted, not timed, so that load cannot hide it: the test-reads check asks the key plan
    // at each of the operation's spreads (one per call), and each lookup asks whether a file
    // is a test. A module's key plan is walked once per snapshot, and a file is matched
    // against the `tests` globs once: the same at 200 calls as at 4000.
    const work = async (count: number) => {
      const { root, compiler } = await compilerFor(bulk(count));
      try {
        compiler.transform(join(root, 'src', 'Owner.ts'));
        compiler.transform(join(root, 'src', 'Bulk.ts'));
        return { ...compiler.recordingWork, files: compiler.projectFiles().length };
      } finally {
        compiler.close();
      }
    };
    const [small, large] = [await work(30), await work(600)];
    expect(large.planWalks, JSON.stringify({ small, large })).toBe(small.planWalks);
    expect(large.testMatches, JSON.stringify({ small, large })).toBe(small.testMatches);
    expect(large.planWalks).toBeLessThanOrEqual(large.files);
    expect(large.testMatches).toBeLessThanOrEqual(large.files);
  });

  it('compiles calls of a method many classes of the project declare in time that does not grow with their number', async () => {
    // `count` classes with a `render(todo)` method and as many
    // unrelated ones with a `render()`, and 40 modules that each call one on an instance made
    // there (`new C7().render(todo)`). Which method runs is decided where the instance is made:
    // twice the classes must not take twice the time, nor ask the checker twice as often.
    const files = (count: number) => {
      const out: Record<string, string> = {
        'impl.ts': `import type { Todo } from './graphql';\n${Array.from({ length: count }, (_, n) => `export class C${n} { render(todo: Todo) { return 'c${n}' + todo.text; } }`).join('\n')}\n`,
        'unrelated.ts': `${Array.from({ length: count }, (_, n) => `export class U${n} { render() { return 'u${n}'; } }`).join('\n')}\n`,
      };
      for (let n = 0; n < 40; n++) {
        out[`site${n}.ts`] =
          `import { startQuery, type Todo } from './graphql';\nimport { C${n % count} } from './impl';\n` +
          `function row(todo: Todo) { return new C${n % count}().render(todo); }\n` +
          `export function Site${n}() { return startQuery().todos({ limit: 1 }).map((todo) => row(todo)); }\n`;
      }
      return out;
    };
    const growing = await growth(
      'cpu',
      files,
      100,
      (compiler, root) => {
        for (let n = 0; n < 40; n++) compiler.transform(join(root, 'src', `site${n}.ts`));
      },
      (compiler, root) => {
        const site = compiler.transform(join(root, 'src', 'site3.ts'))!;
        expect(site.diagnostics).toEqual([]);
        expect(site.operations[0]!.document).toMatch(/\btext\b/);
      },
    );
    expect(growing.requests, JSON.stringify(growing)).toBeLessThan(1.3);
    expect(growing.cpu, JSON.stringify(growing)).toBeLessThan(2.2);
  });

  it(
    'looks up computed member names together and keeps them in order with plain names',
    async () => {
      const keys = Array.from({ length: 64 }, (_, i) => `const k${i} = 'field${i}';`);
      const fields = keys.map((_, i) => `[k${i}]: ${i}`);
      const { compiler } = await compilerFor({
        'Registry.ts': `${keys.join('\n')}
const key = 'render';
const names = { method: 'render' } as const;
export const entries = [{ render: 1 }, { [key]: 2 }, { ${fields.join(', ')} }, { [names.method]: 3 }, { render: 4 }];`,
      });
      try {
        const counts = countEditRequests(compiler);
        const values = (name: string) =>
          compiler.membersNamed(name).map(({ value }) => value?.getText(value.getSourceFile()));
        expect(values('render')).toEqual(['1', '2', '3', '4']);
        expect(values('field63')).toEqual(['63']);
        expect((counts.get('getTypeAtLocation') ?? 0) + (counts.get('getTypeAtLocations') ?? 0)).toBe(1);
      } finally {
        compiler.close();
      }
    },
    compileLimit(1),
  );

  it(
    'gathers the implementations a type admits without comparing each with every other',
    async () => {
      // `count` classes that extend `Cell`, and one call of `render` on a parameter typed `Cell`. Comparing two functions
      // reads where both start: how often a node's start is read tells how many are compared, on any machine.
      const starts = async (count: number) => {
        const { root, compiler } = await compilerFor({
          'cell.ts': `import type { Todo } from './graphql';\nexport class Cell { render(todo: Todo): unknown { return todo.id; } }\n`,
          'impl.ts': `import type { Todo } from './graphql';\nimport { Cell } from './cell';\n${Array.from(
            { length: count },
            (_, n) => `export class C${n} extends Cell { render(todo: Todo) { return todo.text; } }`,
          ).join('\n')}\n`,
          'site.ts':
            `import { startQuery, type Todo } from './graphql';\nimport type { Cell } from './cell';\n` +
            `function row(cell: Cell, todo: Todo) { return cell.render(todo); }\n` +
            `export function site(cell: Cell) { return startQuery().todos({ limit: 1 }).map((todo) => row(cell, todo)); }\n`,
        });
        const site = join(root, 'src', 'site.ts');
        const { sourceFile } = (
          compiler as unknown as { analysisOf(file: string): { sourceFile: { statements: object[] } } }
        ).analysisOf(site);
        let owner = Object.getPrototypeOf(sourceFile.statements[0]!) as object;
        while (!Object.hasOwn(owner, 'pos')) owner = Object.getPrototypeOf(owner) as object;
        const start = Object.getOwnPropertyDescriptor(owner, 'pos')!;
        let reads = 0;
        Object.defineProperty(owner, 'pos', {
          ...start,
          get() {
            reads++;
            return start.get!.call(this);
          },
        });
        try {
          const { diagnostics, operations } = compiler.transform(site)!;
          expect(diagnostics).toEqual([]);
          expect(operations[0]!.document).toMatch(/\btext\b/);
        } finally {
          Object.defineProperty(owner, 'pos', start);
          compiler.close();
        }
        return reads;
      };
      const [small, large] = [await starts(100), await starts(200)];
      expect(large / small, `${small} and ${large} reads`).toBeLessThan(2.2);
    },
    compileLimit(1),
  );

  it('asks the checker which implementations a type admits once, not at every call', async () => {
    // `count` classes implementing `Cell`, a list of one of
    // each, and 40 modules that call `cell.render(todo)` on a parameter typed `Cell` with the
    // list's items. Every implementation runs at every call; which ones a `Cell` admits is asked
    // once, so twice the classes must not take twice the round trips at each of the 40 calls.
    const files = (count: number) => {
      const out: Record<string, string> = {
        'cell.ts': `import type { Todo } from './graphql';\nexport interface Cell { render(todo: Todo): unknown }\n`,
        'impl.ts': `import type { Todo } from './graphql';\nimport type { Cell } from './cell';\n${Array.from(
          { length: count },
          (_, n) =>
            `export class C${n} implements Cell { render(todo: Todo) { return 'c${n}' + ${n % 2 ? 'todo.done' : 'todo.text'}; } }`,
        ).join('\n')}\n`,
        'registry.ts':
          `import type { Cell } from './cell';\nimport { ${Array.from({ length: count }, (_, n) => `C${n}`).join(', ')} } from './impl';\n` +
          `export const cells: Cell[] = [${Array.from({ length: count }, (_, n) => `new C${n}()`).join(', ')}];\n`,
      };
      for (let n = 0; n < 40; n++) {
        out[`site${n}.ts`] =
          `import { startQuery, type Todo } from './graphql';\nimport type { Cell } from './cell';\nimport { cells } from './registry';\n` +
          `function row(cell: Cell, todo: Todo) { return cell.render(todo); }\n` +
          `export function Site${n}() { return startQuery().todos({ limit: 1 }).map((todo) => cells.map((cell) => row(cell, todo))); }\n`;
      }
      return out;
    };
    const growing = await growth(
      'requests',
      files,
      100,
      (compiler, root) => {
        for (let n = 0; n < 40; n++) compiler.transform(join(root, 'src', `site${n}.ts`));
      },
      (compiler, root) => {
        const site = compiler.transform(join(root, 'src', 'site3.ts'))!;
        expect(site.diagnostics).toEqual([]);
        expect(site.operations[0]!.document).toMatch(/\bdone\b/);
        expect(site.operations[0]!.document).toMatch(/\btext\b/);
      },
    );
    expect(growing.requests, JSON.stringify(growing)).toBeLessThan(1.5);
  });

  it(
    'walks a module once to find what is handed to memo, not once for each of its functions',
    async () => {
      // Every node of a module four times as long is met by each of four times as many functions otherwise: sixteen times.
      const visits = async (n: number): Promise<number> => {
        const { root, compiler } = await compilerFor({
          'Rows.tsx':
            `import type { Todo } from './graphql';\n` +
            Array.from(
              { length: n },
              (_, i) =>
                `export function Row${i}({ todo }: { todo: Todo }) {\n  return <li title={todo.id}>{todo.text}</li>;\n}\n`,
            ).join(''),
        });
        try {
          const file = join(root, 'src', 'Rows.tsx');
          const { program } = compiler as unknown as {
            program: { getSourceFile(file: string): { forEachChild(visit: (node: unknown) => void): void } };
          };
          const source = program.getSourceFile(file);
          let walks = 0;
          const walk = source.forEachChild.bind(source);
          source.forEachChild = (visit) => {
            walks++;
            walk(visit);
          };
          compiler.transform(file, readFileSync(file, 'utf8'));
          return walks;
        } finally {
          compiler.close();
        }
      };
      expect(await visits(24)).toBe(await visits(6));
    },
    compileLimit(6),
  );

  it(
    'looks up once what an import that resolves nowhere may name, not once for each module that reaches it',
    async () => {
      const lookups = async (n: number): Promise<number> => {
        const files: Record<string, string> = {
          'Shared.ts': `import type { Todo } from './graphql';\nimport './missing';\nexport const text = (todo: Todo) => todo.text;\n`,
        };
        for (let i = 0; i < n; i++)
          files[`Page${i}.ts`] =
            `import { startQuery } from './graphql';\nimport { text } from './Shared';\nexport function page${i}() { return text(startQuery().todo({ id: 'x' })!); }\n`;
        const { root, compiler } = await compilerFor(files);
        try {
          const index = (
            compiler as unknown as { callerIndex(): { unresolvedImportsOf(file: string): unknown } }
          ).callerIndex();
          const asked: string[] = [];
          const ask = index.unresolvedImportsOf.bind(index);
          index.unresolvedImportsOf = (file) => {
            asked.push(file);
            return ask(file);
          };
          for (const name of Object.keys(files)) {
            const file = join(root, 'src', name);
            const { dependencies } = compiler.transform(file, files[name])!;
            expect(dependencies).toContain(join(root, 'src', 'missing.ts'));
          }
          return asked.filter((file) => file.endsWith('Shared.ts')).length;
        } finally {
          compiler.close();
        }
      };
      expect(await lookups(4)).toBe(1);
    },
    compileLimit(3),
  );

  it('asks the checker no more for a function a factory returns than for a function called by name', async () => {
    // `count` factories each returning a closure (`make7()(todo)`), against as many functions
    // called by name (`cell7(todo)`): following what a factory returns reads its body, which
    // the checker already gave, so it must not cost round trips per factory.
    const files = (factories: boolean) => (count: number) => {
      const defs = Array.from({ length: count }, (_, n) =>
        factories
          ? `export function make${n}() { return (todo: Todo) => ${n % 2 ? 'todo.done' : 'todo.text'}; }`
          : `export function cell${n}(todo: Todo) { return ${n % 2 ? 'todo.done' : 'todo.text'}; }`,
      ).join('\n');
      const calls = Array.from({ length: count }, (_, n) => (factories ? `make${n}()(todo)` : `cell${n}(todo)`)).join(
        ', ',
      );
      const names = Array.from({ length: count }, (_, n) => (factories ? `make${n}` : `cell${n}`)).join(', ');
      return {
        'defs.ts': `import type { Todo } from './graphql';\n${defs}\n`,
        'site.ts':
          `import { startQuery } from './graphql';\nimport { ${names} } from './defs';\n` +
          `export function Site() { return startQuery().todos({ limit: 1 }).map((todo) => [${calls}]); }\n`,
      };
    };
    const requests = async () => {
      const { root, compiler } = await compilerFor(files(false)(200));
      try {
        const counter = countRequests(compiler);
        const site = compiler.transform(join(root, 'src', 'site.ts'))!;
        expect(site.diagnostics).toEqual([]);
        expect(site.operations[0]!.document).toMatch(/\bdone\b/);
        expect(site.operations[0]!.document).toMatch(/\btext\b/);
        return counter.requests;
      } finally {
        compiler.close();
      }
    };
    const plain = await requests();
    // The factories at 200 are the larger size the growth compares.
    const growing = await growth(
      'requests',
      files(true),
      100,
      (compiler, root) => {
        compiler.transform(join(root, 'src', 'site.ts'));
      },
      (compiler, root) => {
        const site = compiler.transform(join(root, 'src', 'site.ts'))!;
        expect(site.diagnostics).toEqual([]);
        expect(site.operations[0]!.document).toMatch(/\bdone\b/);
        expect(site.operations[0]!.document).toMatch(/\btext\b/);
      },
    );
    const made = growing.large.requests;
    expect(made, `${made} round trips with factories, ${plain} with plain functions`).toBeLessThanOrEqual(
      plain * 1.05 + 10,
    );
    expect(growing.requests, JSON.stringify(growing)).toBeLessThan(2.5);
  });

  it(
    'asks the checker no more for columns of a library type four times as wide, which the walk cannot open',
    async () => {
      // A grid's column type (antd's ColumnType<T>) has dozens of members, many typed by shared objects that do not mention the
      // row type (`style: CSSProperties`). Walking each member again on every path, to depth 6, asked the checker 7 million
      // times for one module of antd columns.
      const grid = (members: number) => {
        const shared = Array.from({ length: members }, (_, i) => `    style${i}?: Style;`).join('\n');
        const fns = Array.from({ length: members }, (_, i) => `    on${i}?: (record: T, style: Style) => Style;`).join(
          '\n',
        );
        return (
          `declare module 'wide-grid' {\n  interface Style { color?: string; width?: number; inner?: Style; next?: Style }\n` +
          `  export interface Column<T> {\n    title?: string;\n${shared}\n${fns}\n    children?: Column<T>[];\n    group?: Column<T>;\n  }\n` +
          `  export function grid<T>(options: { rows: readonly T[]; columns: readonly Column<T>[] }): string;\n` +
          `  export function makeColumns<T>(): Column<T>[];\n}\n`
        );
      };
      const page =
        `import { grid, makeColumns } from 'wide-grid';\nimport { startQuery, type Todo } from './graphql';\n` +
        `export function page() { return grid({ rows: startQuery().todos({ limit: 2 }), columns: makeColumns<Todo>() }); }\n`;
      const counted = async (members: number) => {
        const { root, compiler } = await compilerFor({ 'Owner.ts': HOOK, 'grid.d.ts': grid(members), 'Page.ts': page });
        try {
          const counter = countRequests(compiler);
          const result = compiler.transform(join(root, 'src', 'Page.ts'))!;
          // Its functions are called with the rows and not seen: said, at the columns.
          expect(result.diagnostics.map((diagnostic) => diagnostic.code)).toContain('TACTIQL1352');
          return counter.requests;
        } finally {
          compiler.close();
        }
      };
      // The members of each type are asked for together: as many round trips for 48 members as for 12 (70 on either backend).
      const small = await counted(12);
      const wide = await counted(48);
      expect(wide, `${small} round trips with 12 members, ${wide} with 48`).toBeLessThanOrEqual(small + 5);
      expect(wide).toBeLessThan(150);
    },
    compileLimit(2),
  );

  it(
    'asks the checker no more for a cast to any of an object with four times the members',
    async () => {
      // `(window as any).x`: of each of the thousand members of `window` it was asked apart whether data is below it, in 7,600
      // round trips for one module.
      const wide = (members: number) =>
        `interface Inner { name: string; next?: Inner; run(inner: Inner): Inner[] }\ninterface Wide {\n` +
        Array.from(
          { length: members },
          (_, i) => `  m${i}: { at: Inner; on${i}<T extends Inner>(event: T): Inner };\n`,
        ).join('') +
        `}\ndeclare const wide: Wide;\n`;
      const page =
        `import { startQuery } from './graphql';\nexport const flag = (wide as any).flag;\n` +
        `export function Page() { return startQuery().viewer?.name; }\n`;
      const counted = async (members: number) => {
        const { root, compiler } = await compilerFor({ 'wide.d.ts': wide(members), 'Page.ts': page });
        try {
          const counter = countRequests(compiler);
          expect(compiler.transform(join(root, 'src', 'Page.ts'))!.diagnostics).toEqual([]);
          return counter.requests;
        } finally {
          compiler.close();
        }
      };
      const small = await counted(40);
      const large = await counted(160);
      expect(large, `${small} round trips with 40 members, ${large} with 160`).toBeLessThanOrEqual(small + 5);
    },
    compileLimit(2),
  );

  it(
    'asks the checker nothing of what an argument holds where nothing is written after the query starts',
    async () => {
      const deep = (levels: number) =>
        Array.from(
          { length: levels },
          (_, i) => `export interface Level${i} { done?: boolean; id: string; next: Level${i + 1} }\n`,
        ).join('') + `export interface Level${levels} { id: string }\n`;
      const page =
        `import { startQuery } from './graphql';\nimport type { Level0 } from './deep';\n` +
        `export function Page({ at }: { at: Level0 }) { return startQuery().todos({ filter: at }).map((todo) => todo.text); }\n`;
      const counted = async (levels: number) => {
        const { root, compiler } = await compilerFor({ 'deep.ts': deep(levels), 'Page.ts': page });
        try {
          const counter = countRequests(compiler);
          expect(compiler.transform(join(root, 'src', 'Page.ts'))!.operations).toHaveLength(1);
          return counter.requests;
        } finally {
          compiler.close();
        }
      };
      const small = await counted(4);
      const large = await counted(16);
      expect(large, `${small} round trips with 4 levels, ${large} with 16`).toBe(small);
    },
    compileLimit(2),
  );

  it(
    'searches no callers for a write to an argument that has nothing to write to',
    async () => {
      // 491 more files a save of which analyzed the module again, for a string and a boolean.
      const { root, compiler } = await compilerFor({
        'data.ts':
          `import { defineQuery, startQuery } from './graphql';\n` +
          `const last = defineQuery((query, { id, all }: { id: string; all: boolean }) => query.todo({ id })?.comments({ first: all ? 9 : 3 }));\n` +
          `export function useLast(id: string, all: boolean) { return startQuery(last, { id, all })?.map((comment) => comment.id) ?? []; }\n`,
        'Page.ts': `import { useLast } from './data';\nexport function Page({ id }: { id: string }) { return useLast(id, true); }\n`,
      });
      try {
        const { operations, depends } = compiler.transform(join(root, 'src', 'data.ts'))!;
        expect(operations).toHaveLength(1);
        expect(depends).toMatchObject({ importersOf: [join(root, 'src', 'data.ts')], names: [], dispatched: false });
      } finally {
        compiler.close();
      }
    },
    compileLimit(1),
  );

  it(
    'asks the checker no more to follow data handed on beside an object with four times the members',
    async () => {
      const wide = (members: number) =>
        Array.from(
          { length: members },
          (_, i) =>
            `export interface Part${i} { at?: { deep${i}: { name: string } | null }; list: { item${i}: number }[] }\n`,
        ).join('') +
        `export interface Options {\n${Array.from({ length: members }, (_, i) => `  m${i}?: Part${i} | null;\n`).join('')}}\n`;
      const page =
        `import { startQuery } from './graphql';\nimport type { Options } from './options';\n` +
        `interface Known { text: string }\ninterface Wider { text: string; done: boolean }\n` +
        `function last(props: { options: Options; todo: Wider }) { return props.todo.done ? props.todo.text : ''; }\n` +
        `function first(props: { options: Options; todo: Known }) { return last(props as { options: Options; todo: Wider }); }\n` +
        `export function Page({ options }: { options: Options }) {\n  const todo = startQuery().todo({ id: 'x' });\n` +
        `  return todo ? first({ options, todo }) : '';\n}\n`;
      const counted = async (members: number) => {
        const { root, compiler } = await compilerFor({ 'options.ts': wide(members), 'Page.ts': page });
        try {
          const counter = countRequests(compiler);
          expect(compiler.transform(join(root, 'src', 'Page.ts'))!.operations).toHaveLength(1);
          return counter.requests;
        } finally {
          compiler.close();
        }
      };
      const small = await counted(5);
      const large = await counted(20);
      expect(large, `${small} round trips with 5 members, ${large} with 20`).toBeLessThanOrEqual(small + 20);
    },
    compileLimit(2),
  );

  it(
    'looks once at the types many values share when one of them says nothing of what it holds',
    async () => {
      // 442 walks looked at 420,000 types in a real application: each at all that is below its value, again.
      const LEVELS = 40;
      const shared =
        Array.from(
          { length: LEVELS },
          (_, i) => `export interface Level${i} { id${i}: string; next: Level${i + 1} }\n`,
        ).join('') + `export interface Level${LEVELS} { rest: unknown }\n`;
      const looked = async (values: number) => {
        const files = {
          'shared.ts': shared,
          'Page.ts':
            `import { startQuery } from './graphql';\nimport type { Level0 } from './shared';\n` +
            `export function Page(props: { ${Array.from({ length: values }, (_, i) => `v${i}: { own${i}: string; at: Level0; ${Array.from({ length: 20 }, (_, n) => `p${n}: { q${i}: string }`).join('; ')} }`).join('; ')} }) {\n` +
            Array.from({ length: values }, (_, i) => `  void (props.v${i} as any).flag;\n`).join('') +
            `  return startQuery().viewer?.name;\n}\n`,
        };
        const { root, compiler } = await compilerFor(files);
        try {
          const { libraryType } = await countCalls(['libraryType'], () => {
            compiler.transform(join(root, 'src', 'Page.ts'));
          });
          return libraryType!;
        } finally {
          compiler.close();
        }
      };
      const [few, many] = [await looked(4), await looked(16)];
      // (Each value's own type, and one it shares.)
      expect(many - few, `${few} types looked at for 4 values, ${many} for 16`).toBeLessThanOrEqual(2 * 12);
    },
    compileLimit(2),
  );

  it(
    'asks the checker no more about a module that imports a package making no form, with react-hook-form in the program or not',
    async () => {
      // The form rule asks of a module only where it imports react-hook-form or a package that depends on it (`formPackages`,
      // from the program's files): one importing lodash pays nothing for it, also where another module makes a form. Nor
      // for generic helpers: their summaries are made where a call reaches one, and these modules call none.
      const perModule = async (forms: boolean) => {
        const files: Record<string, string> = {};
        for (let n = 0; n < 20; n++) {
          files[`plain${n}.ts`] = `import { VERSION } from 'lodash';
import { startQuery, type Todo } from './graphql';
function texts(todos: readonly Todo[]): string[] { return todos.map((todo) => todo.text); }
function label(todo: Todo): string { return \`\${todo.text} \${todo.done ? 'done' : 'open'}\`; }
export function List${n}() {
  const todos = startQuery().todos({ limit: ${n + 1} });
  const byId = new Map(todos.map((todo) => [todo.id, todo]));
  return [...texts(todos), ...todos.map(label), \`\${byId.size} \${VERSION}\`];
}
`;
        }
        if (forms)
          files['form.ts'] = "import { useForm } from 'react-hook-form';\nexport const useAppForm = useForm;\n";
        const { root, compiler } = await compilerFor(files, ['@types/lodash', '@types/react', 'react-hook-form']);
        try {
          const counter = countRequests(compiler);
          for (let n = 0; n < 20; n++) compiler.transform(join(root, 'src', `plain${n}.ts`));
          return counter.requests / 20;
        } finally {
          compiler.close();
        }
      };
      expect(await perModule(false)).toBeLessThanOrEqual(PLAIN_REQUESTS);
      expect(await perModule(true)).toBeLessThanOrEqual(FORMS_IN_PROGRAM_REQUESTS);
    },
    compileLimit(2),
  );

  it('asks the checker about a module in a few round trips, not one per call', async () => {
    // Every request is a synchronous round trip to the checker process: on plain code,
    // one per call or argument used to be most of the time a check took.
    const helpers = Array.from(
      { length: 20 },
      (_, k) => `export function helper${k}(values: readonly number[], factor = ${k}): number[] {
  const out: number[] = [];
  for (const value of values) out.push(value * factor + ${k});
  return out.filter((v) => v % 2 === 0).map((v) => Math.round(v / 3));
}`,
    ).join('\n');
    const files: Record<string, string> = { 'Owner.ts': HOOK };
    for (let n = 0; n < 20; n++) files[`util${n}.ts`] = helpers;
    const { root, compiler } = await compilerFor(files);
    try {
      const counter = countRequests(compiler);
      for (let n = 0; n < 20; n++) compiler.analyze(join(root, 'src', `util${n}.ts`));
      expect(counter.requests / 20).toBeLessThan(15);
    } finally {
      compiler.close();
    }
  });

  it(
    'batches the symbols and call signatures of distinct object arguments in one module',
    async () => {
      const calls = Array.from({ length: 48 }, (_, i) => `read({ todo, extra: { k${i}: ${i} } })`);
      const { compiler } = await compilerFor({
        'Page.ts': `import { startQuery, type Todo } from './graphql';
function read(props: { todo: Todo; extra: object }) { return props.todo.text; }
export function page() {
  const todo = startQuery().todo({ id: 'x' })!;
  return [${calls.join(', ')}];
}`,
      });
      try {
        const counts = countEditRequests(compiler);
        const result = compiler.check();
        expect(result.diagnostics).toEqual([]);
        expect(result.operations).toHaveLength(1);
        expect(result.operations[0]!.document).toMatch(/\btext\b/);
        // The helper and the generated API still have types of their own. Neither the
        // outer argument nor its nested object should need an individual round trip.
        for (const method of ['getSymbolOfType', 'getSignaturesOfType', 'batchRequests']) {
          expect(counts.get(method) ?? 0, method).toBeLessThan(16);
        }
      } finally {
        compiler.close();
      }
    },
    compileLimit(1),
  );

  it(
    'does not expand the same factory for each model a generator assigns it to',
    async () => {
      const models = Array.from(
        { length: 48 },
        (_, i) => `export const model${i}: Factory<{ field${i}?: string }> = make;`,
      );
      const { compiler } = await compilerFor({
        'Models.ts': `interface Factory<T> {
  (): { build(): T };
  extend(): Factory<T & { marker?: boolean }>;
}
declare const make: Factory<{}>;
${models.join('\n')}`,
      });
      try {
        const counts = countEditRequests(compiler, { expandBatches: true });
        expect(compiler.check().diagnostics).toEqual([]);
        expect(counts.get('getReturnTypeOfSignature') ?? 0).toBeLessThan(12);
      } finally {
        compiler.close();
      }
    },
    compileLimit(1),
  );

  it(
    'asks once about a type parameter shared by the options of many generated hooks',
    async () => {
      const calls = Array.from({ length: 48 }, (_, i) => `run({ load: () => ({ k${i}: ${i} }) })`);
      const { compiler } = await compilerFor({
        'Hooks.ts': `function run<T>(options: { load: () => T }) { return options.load(); }
export function all() { return [${calls.join(', ')}]; }`,
      });
      try {
        const counts = countEditRequests(compiler, { expandBatches: true });
        expect(compiler.check().diagnostics).toEqual([]);
        expect(counts.get('getBaseConstraintOfType') ?? 0).toBeLessThanOrEqual(1);
      } finally {
        compiler.close();
      }
    },
    compileLimit(1),
  );

  it(
    'looks once for some of a schema type in the members of a type many functions take',
    async () => {
      // The props of an element are 280 members, looked through again at each place that hands it props.
      const looked = async (functions: number) => {
        const { root, compiler } = await compilerFor({
          'Page.ts':
            `import { startQuery } from './graphql';\ninterface Options { ${Array.from({ length: 20 }, (_, i) => `m${i}: { at${i}: string }`).join('; ')} }\n` +
            Array.from(
              { length: functions },
              (_, i) => `export function f${i}(options: Options) { return options.m${i}.at${i}; }\n`,
            ).join('') +
            `export function Page() { return startQuery().viewer?.name; }\n`,
        });
        try {
          const { projectedFrom } = await countCalls(['projectedFrom'], () => {
            compiler.transform(join(root, 'src', 'Page.ts'));
          });
          return projectedFrom!;
        } finally {
          compiler.close();
        }
      };
      const [few, many] = [await looked(4), await looked(16)];
      expect(few).toBeGreaterThan(0);
      expect(many, `${few} members looked at for 4 functions, ${many} for 16`).toBe(few);
    },
    compileLimit(2),
  );

  it(
    'checks a list handed to an untyped function in a batch and reports the data at the end',
    async () => {
      const { compiler } = await compilerFor({
        'Page.ts': `import { startQuery } from './graphql';
declare const send: Function;
export function page() {
  const todo = startQuery().todo({ id: 'x' });
  send([${Array.from({ length: 64 }, (_, i) => i).join(', ')}, (todo!)]);
}`,
      });
      try {
        const counts = countEditRequests(compiler);
        const result = compiler.check();
        expect(result.diagnostics.map(({ code, line }) => [code, line])).toEqual([['TACTIQL1007', 5]]);
        expect((counts.get('getTypeAtLocation') ?? 0) + (counts.get('getTypeAtLocations') ?? 0)).toBeLessThan(20);
      } finally {
        compiler.close();
      }
    },
    compileLimit(1),
  );

  it('resolves imported query aliases in a batch and finds their callers in linear work', async () => {
    const aliases = Array.from({ length: 32 }, (_, i) => `open${i}`);
    const { compiler } = await compilerFor({
      'queries.ts':
        `import { ${aliases.map((name) => `startQuery as ${name}`).join(', ')} } from './graphql';\n` +
        aliases.map((name, i) => `export function query${i}() { return ${name}().viewer; }`).join('\n') +
        `\nexport function names() { return [${aliases.map((_, i) => `query${i}()?.name`).join(', ')}]; }\n`,
    });
    try {
      const individual = countRequests(compiler, 'getAliasedSymbol');
      const work = await countCalls(['consumerBase'], () => {
        const result = compiler.check();
        expect(result.diagnostics).toEqual([]);
        expect(result.operations).toHaveLength(aliases.length);
        for (const operation of result.operations) expect(operation.document).toMatch(/\bname\b/);
      });
      expect(individual.requests).toBeLessThan(4);
      // One scan of the calls per query made 2,112 visits for these 32 queries.
      expect(work.consumerBase).toBeLessThan(6 * aliases.length);
    } finally {
      compiler.close();
    }
  });

  /** Counts the calls of functions of the compiler while `run` runs, as V8 counts them: work done, which no other run on the machine changes. */
  const countCalls = async (
    names: readonly string[],
    run: () => Promise<void> | void,
  ): Promise<Record<string, number>> => {
    const session = new Session();
    session.connect();
    try {
      await session.post('Profiler.enable');
      await session.post('Profiler.startPreciseCoverage', { callCount: true, detailed: false });
      await run();
      const { result } = await session.post('Profiler.takePreciseCoverage');
      const functions = result
        .filter((script) => /\/compiler\/src\/analysis\//.test(script.url))
        .flatMap((script) => script.functions);
      return Object.fromEntries(
        names.map((name) => [
          name,
          functions.filter((each) => each.functionName === name).reduce((sum, each) => sum + each.ranges[0]!.count, 0),
        ]),
      );
    } finally {
      session.disconnect();
    }
  };

  /** A ring of `n` functions, each calling the next two (`body(i, a, b)`), and what starts a query and walks it. */
  const RINGS: Record<string, { counted: string; module: (n: number) => string }> = {
    // What each writes (`fieldWrites`), entered once, as the runtime's pages.ts request -> receive -> retry.
    writes: {
      counted: 'fieldSitesIn',
      module: (n) =>
        `import { startQuery } from './graphql';\ntype Box = { n: number };\n` +
        ring(
          n,
          (i, a, b) =>
            `function step${i}(box: Box, depth: number, done: (box: Box) => void): void {\n  if (depth > 0) { step${a}(box, depth - 1, done); step${b}(box, depth - 1, done); } else done(box);\n}`,
        ) +
        `export function Ringed(p: Box) {\n  const q = startQuery();\n  let seen = 0;\n  const count = q.todos({ limit: p.n }).length;\n  step0(p, 3, (box) => { seen += box.n; });\n  return [count, seen];\n}\n`,
    },
    // The same, entered from each of its functions: a summary made in the ring is kept once the ring is done.
    writesEach: {
      counted: 'fieldSitesIn',
      module: (n) =>
        `import { startQuery } from './graphql';\ntype Box = { n: number };\n` +
        ring(
          n,
          (i, a, b) =>
            `function step${i}(box: Box, depth: number, done: (box: Box) => void): void {\n  if (depth > 0) { step${a}(box, depth - 1, done); step${b}(box, depth - 1, done); } else done(box);\n}`,
        ) +
        Array.from(
          { length: n },
          (_, i) =>
            `export function Ringed${i}(p: Box) {\n  const q = startQuery();\n  let seen = 0;\n  const count = q.todos({ limit: p.n }).length;\n  step${i}(p, 3, (box) => { seen += box.n; });\n  return [count, seen];\n}\n`,
        ).join(''),
    },
    // A callback that writes its parameter, handed around the ring and run with the object the caller passed (`runsIn`).
    runs: {
      counted: 'runsIn',
      module: (n) =>
        `import { startQuery } from './graphql';\ntype Box = { n: number };\n` +
        ring(
          n,
          (i, a, b) =>
            `function run${i}(box: Box, depth: number, done: (box: Box) => void): void {\n  if (depth > 0) { run${a}(box, depth - 1, done); run${b}(box, depth - 1, done); } else done(box);\n}`,
        ) +
        Array.from(
          { length: n },
          (_, i) =>
            `export function Ran${i}(p: Box) {\n  const q = startQuery();\n  run${i}(p, 3, (box) => { box.n += 1; });\n  return q.todos({ limit: p.n }).length;\n}\n`,
        ).join(''),
    },
    // A ring that hands a deeper object each round, two ways down (`fieldWrites` in rounds, to a depth): ran out of
    // memory at 12 (each summary named the object of every path through the ring).
    deepWrites: {
      counted: 'fieldSitesIn',
      module: (n) =>
        `import { startQuery } from './graphql';\ntype Box = { n: number; child: Box; other: Box };\n` +
        ring(
          n,
          (i, a, b) =>
            `function step${i}(box: Box, depth: number): void {\n  box.n += 1;\n  if (depth > 0) { step${a}(box.child, depth - 1); step${b}(box.other, depth - 1); }\n}`,
        ) +
        Array.from(
          { length: n },
          (_, i) =>
            `export function Ringed${i}(p: Box) {\n  const q = startQuery();\n  step${i}(p, 3);\n  return q.todos({ limit: p.child.other.child.child.child.n }).length;\n}\n`,
        ).join(''),
    },
    // The same with a callback the ring runs with the deeper object (`runsIn`): 150,000 summaries asked at 8.
    deepRuns: {
      counted: 'runsIn',
      module: (n) =>
        `import { startQuery } from './graphql';\ntype Box = { n: number; child: Box; other: Box };\n` +
        ring(
          n,
          (i, a, b) =>
            `function run${i}(box: Box, depth: number, done: (box: Box) => void): void {\n  done(box);\n  if (depth > 0) { run${a}(box.child, depth - 1, done); run${b}(box.other, depth - 1, done); }\n}`,
        ) +
        Array.from(
          { length: n },
          (_, i) =>
            `export function Ran${i}(p: Box) {\n  const q = startQuery();\n  run${i}(p, 3, (box) => { box.n += 1; });\n  return q.todos({ limit: p.child.other.child.child.child.n }).length;\n}\n`,
        ).join(''),
    },
    // Whether a call between the query start and a hoisted value may throw (`callMayThrow`).
    throws: {
      counted: 'bodyMayThrow',
      module: (n) =>
        `import { startQuery } from './graphql';\n` +
        ring(n, (i, a, b) => `function r${i}(k: number): number { return k > 0 ? r${a}(k - 1) + r${b}(k - 2) : 0; }`) +
        `export function Q(k: number, d: bigint) { const q = startQuery(); const got = r0(k); return [got, q.todos({ limit: 1n / d > 0n ? 1 : 2 }).length]; }\n`,
    },
    // The same with one member that throws, last in the ring (QA12, at 32 and 64): each body walked once all the same.
    throwsMember: {
      counted: 'bodyMayThrow',
      module: (n) =>
        `import { startQuery } from './graphql';\n` +
        ring(
          n,
          (i, a, b) =>
            `function r${i}(k: number): number { return k > 0 ? r${a}(k - 1) + r${b}(k - 1) : ${i === n - 1 ? 'JSON.parse("invalid")' : '0'}; }`,
        ) +
        `export function Q(k: number, d: bigint) { const q = startQuery(); const got = r0(k); return [got, q.todos({ limit: 1n / d > 0n ? 1 : 2 }).length]; }\n`,
    },
    // What a call returns when it returns what other calls return (`returnedFunctions`): crashed at 7 (2^n paths).
    returned: {
      counted: 'returnedFunctions',
      module: (n) =>
        `import { startQuery, type Todo } from './graphql';\nconst readText = (todo: Todo) => todo.text;\n` +
        ring(
          n,
          (i, a, b) =>
            `function p${i}(k: number): (todo: Todo) => string { return k > 1 ? p${a}(k - 1) : k > 0 ? p${b}(k - 1) : readText; }`,
        ) +
        `export function Q() { const todo = startQuery().todos({ limit: 1 })[0]!; return p0(3)(todo); }\n`,
    },
    // A callback parameter handed on around the ring and called with schema data (`calleeBodies`, `valueBodies`).
    callbacks: {
      counted: 'calleeBodies',
      module: (n) =>
        `import { startQuery, type Todo } from './graphql';\n` +
        ring(
          n,
          (i, a, b) =>
            `function c${i}(todo: Todo, k: number, f: (todo: Todo) => string): string { return k > 0 ? c${a}(todo, k - 1, f) + c${b}(todo, k - 2, f) : f(todo); }`,
        ) +
        `export function Q() { const todo = startQuery().todos({ limit: 1 })[0]!; return c0(todo, 3, (t) => t.text); }\n`,
    },
  };
  function ring(n: number, body: (i: number, a: number, b: number) => string): string {
    return Array.from({ length: n }, (_, i) => body(i, (i + 1) % n, (i + 2) % n)).join('\n') + '\n';
  }

  it.each(Object.keys(RINGS))(
    'summarizes a ring of functions that call each other once per function, not per path: %s',
    async (kind) => {
      // A ring of 12 against a ring of 4: work per function is three times as much; walking every path through the ring
      // (each function calls two others) is 2^8 times. Counted: the summaries computed, not the time.
      const { counted, module } = RINGS[kind]!;
      const work = async (n: number) => {
        const { root, compiler } = await compilerFor({ 'ring.ts': module(n) });
        try {
          return (
            await countCalls([counted], () => {
              compiler.transform(join(root, 'src', 'ring.ts'));
            })
          )[counted]!;
        } finally {
          compiler.close();
        }
      };
      const [small, large] = [await work(4), await work(12)];
      expect(small).toBeGreaterThan(0);
      expect(large / small, `${counted}: ${small} for a ring of 4, ${large} for a ring of 12`).toBeLessThan(4.5);
    },
  );

  it('compiles a thousand optional reads in one expression without asking for the type of each value', async () => {
    // Each type the checker computes here walks the control flow of every `?.` before it,
    // so asking for one per read, or per receiver of one, takes time quadratic in their
    // number (2.5 s for 1600 of them on the typescript backend).
    const files = (count: number) => ({
      'Many.ts': `import { startQuery } from './graphql';\nexport function Many() { const q = startQuery(); return [${Array.from(
        { length: count },
        (_, n) => (n % 2 ? 'q.viewer?.name' : 'q.viewer?.todos.length'),
      ).join(', ')}]; }\n`,
    });
    // Not a request per read: as many for twice as many reads. The CPU time is not compared:
    // at tens of milliseconds it varies more with the machine than with the size (on the
    // clock, from 1.2x to 6x for twice the reads), and the requests are what grew with the square.
    const growing = await growth(
      'requests',
      files,
      800,
      (compiler, root) => compiler.transform(join(root, 'src', 'Many.ts')),
      (compiler, root) => {
        const result = compiler.transform(join(root, 'src', 'Many.ts'))!;
        expect(result.diagnostics).toEqual([]);
        expect(result.operations[0]!.document.replace(/\s+/g, ' ')).toMatch(
          /viewer \{ __typename id name todos \{ __typename id \} \}/,
        );
      },
    );
    expect(growing.requests, JSON.stringify(growing)).toBeLessThan(1.5);
  });

  it('recompiles a hook used by hundreds of modules in linear time when one caller changes', async () => {
    const files = (count: number) => {
      const out: Record<string, string> = { 'Owner.ts': HOOK };
      for (let n = 0; n < count; n++)
        out[`Consumer${n}.ts`] = `import { useData } from './Owner';\nexport function C() { return useData().text; }\n`;
      return out;
    };
    const recompile = (count: number) => (compiler: Compiler, root: string) => {
      const path = (name: string) => join(root, 'src', name);
      compiler.transform(path('Owner.ts'));
      for (let n = 0; n < count; n++) compiler.transform(path(`Consumer${n}.ts`));
      // One caller reads another field: the hook's query changes.
      writeFileSync(
        path('Consumer0.ts'),
        `import { useData } from './Owner';\nexport function C() { const data = useData(); return [data.text, data.done]; }\n`,
      );
      compiler.update({ changed: [path('Consumer0.ts')] });
      compiler.transform(path('Consumer0.ts'));
      const owner = compiler.transform(path('Owner.ts'))!;
      expect(owner.diagnostics).toEqual([]);
      expect(owner.code).toBeDefined();
      expect(owner.operations[0]!.document.replace(/\s+/g, ' ')).toMatch(/todo[^{]*\{[^}]*\bdone\b/);
    };
    let size = 0;
    const growing = await growth(
      'cpu',
      (count) => ((size = count), files(count)),
      100,
      (compiler, root) => recompile(size)(compiler, root),
    );
    expect(growing.cpu, JSON.stringify(growing)).toBeLessThan(3);
    expect(growing.requests, JSON.stringify(growing)).toBeLessThan(2.5);
  });
  it("asks the checker no more for a project's test modules than for its other modules", async () => {
    // Readers of a hook, half of them tests: which are is a match of each path against the
    // config's globs, and which only tests import is the import graph's. The counts are exact:
    // one request more per test module is 50 more.
    const files: Record<string, string> = { 'Owner.ts': HOOK };
    for (let n = 0; n < 50; n++) {
      files[`Consumer${n}.ts`] = `import { useData } from './Owner';\nexport function C() { return useData().text; }\n`;
      files[`Consumer${n}.test.ts`] =
        `import { useData } from './Owner';\nexport function T() { return useData().text; }\n`;
    }
    const root = project(files);
    roots.push(root);
    const requests: number[] = [];
    for (const tests of [undefined, []]) {
      const compiler = await Compiler.create(
        resolveConfig({ root, schema: 'schema.graphql', backend, ...(tests ? { tests } : {}) }),
      );
      try {
        const counter = countRequests(compiler);
        const result = compiler.check();
        expect(result.diagnostics).toEqual([]);
        requests.push(counter.requests);
      } finally {
        compiler.close();
      }
    }
    expect(requests[0], JSON.stringify(requests)).toBeLessThanOrEqual(requests[1]!);
  });

  it('recompiles a component taking a value argument without asking the modules that render it', async () => {
    // A component's compiled code takes the keys a site may pass whether or not one does (see
    // `takesKeys` in compiler.ts), so a save of it analyses it alone: before, every module naming
    // it was analysed to know whether one passes it keys, at every save.
    const files = (count: number) => {
      const out: Record<string, string> = {
        'Leaf.tsx': `import type { User } from './graphql';\nexport function Leaf({ user, size }: { user: User; size: number }) {\n  return <b title={user.avatar({ size })}>{user.name}</b>;\n}\n`,
        // One module renders it twice with two values on one object: those sites need keys of their own.
        'Both.tsx': `import { startQuery } from './graphql';\nimport { Leaf } from './Leaf';\nexport function Both() {\n  const { viewer } = startQuery();\n  return <><Leaf user={viewer} size={24} /><Leaf user={viewer} size={96} /></>;\n}\n`,
      };
      for (let n = 0; n < count; n++) {
        out[`Page${n}.tsx`] =
          `import { startQuery } from './graphql';\nimport { Leaf } from './Leaf';\nexport function Page${n}() {\n  return <Leaf user={startQuery().viewer} size={${n + 1}} />;\n}\n`;
      }
      return out;
    };
    const growing = await growth(
      'requests',
      files,
      40,
      (compiler, root) => {
        const leaf = join(root, 'src', 'Leaf.tsx');
        compiler.transform(leaf);
        writeFileSync(
          leaf,
          `import type { User } from './graphql';\nexport function Leaf({ user, size }: { user: User; size: number }) {\n  return <i title={user.avatar({ size })}>{user.name}</i>;\n}\n`,
        );
        compiler.update({ changed: [leaf] });
        compiler.transform(leaf);
      },
      (compiler, root) => {
        // After the save: the component still takes keys, and no module that renders it is one it depends on.
        const leaf = compiler.transform(join(root, 'src', 'Leaf.tsx'))!;
        expect(leaf.diagnostics).toEqual([]);
        expect(leaf.code).toContain('$tactiql: $tactiqlKeys');
        expect(leaf.dependencies.filter((file) => /Page\d|Both/.test(file))).toEqual([]);
        const both = compiler.transform(join(root, 'src', 'Both.tsx'))!;
        expect(both.diagnostics).toEqual([]);
        expect(both.code).toMatch(/size=\{96\} \$tactiql=\{\{"avatar_[0-9a-f]{8}":"avatar_[0-9a-f]{8}"\}\}/);
      },
    );
    expect(growing.requests, JSON.stringify(growing)).toBeLessThan(1.3);
  });
  it('answers a question about one feature in the same round trips in a project twice the size', async () => {
    // `why` and `print <Name>` analyse the modules that can reach what they are asked about
    // (see scope.ts): a feature's row, its page and their imports, whatever else the project holds.
    const files = (count: number) => {
      const out: Record<string, string> = { 'Owner.ts': HOOK };
      for (let n = 0; n < count; n++) {
        out[`Row${n}.tsx`] =
          `import type { Todo } from './graphql';\nexport function Row${n}({ todo }: { todo: Todo }) {\n  return <li>{todo.text}</li>;\n}\n`;
        out[`Page${n}.tsx`] =
          `import { startQuery } from './graphql';\nimport { Row${n} } from './Row${n}';\nexport function Page${n}() {\n  return <ul>{startQuery().todos({ limit: ${n + 1} }).map((todo) => <Row${n} key={todo.id} todo={todo} />)}</ul>;\n}\n`;
      }
      return out;
    };
    const growing = await growth(
      'requests',
      files,
      40,
      (compiler, root) => {
        why(compiler, join(root, 'src', 'Row0.tsx'), 3, 20);
        operationsNamed(compiler, ['Page0Query'], true);
      },
      (compiler, root) => {
        const read = why(compiler, join(root, 'src', 'Row0.tsx'), 3, 20)!;
        expect(read.operations.map((inclusion) => inclusion.operation.name)).toEqual(['Page0Query']);
        expect(operationsNamed(compiler, ['Page0Query'], true)?.map((operation) => operation.name)).toEqual([
          'Page0Query',
        ]);
      },
    );
    expect(growing.requests, JSON.stringify(growing)).toBeLessThan(1.3);
  });

  it(
    "answers an editor's hover from the read's module when asked for what is known, and its operations after a whole check without a walk",
    { timeout: compileLimit(8) },
    async () => {
      // A read in the component every feature renders (`shared/Label.tsx`): its operations are every page's query, whose
      // links analyse every module of the app (a whole hover costs about a whole check). Asked for what is known, a hover
      // costs the analysis of its module, whatever the size of the app, and after any edit too; after a whole check, a lookup.
      const open = async (features: number) => {
        const root = mkdtempSync(join(tmpdir(), 'tactiql-hover-'));
        roots.push(root);
        generate(root, features);
        const compiler = await Compiler.create(resolveConfig({ root, schema: 'schema.graphql', backend }));
        const file = join(root, 'src', 'shared', 'Label.tsx');
        return { root, compiler, file, offset: readFileSync(file, 'utf8').indexOf('user.name') + 'user.na'.length };
      };
      const cost = <T>(compiler: Compiler, run: () => T) => {
        const counter = countRequests(compiler);
        const result = run();
        return { requests: counter.requests, result };
      };
      const known = { operations: 'known' } as const;
      const moduleAlone = async (features: number) => {
        const { compiler, file } = await open(features);
        try {
          return cost(compiler, () => compiler.analyze(file)).requests;
        } finally {
          compiler.close();
        }
      };
      const analysis = await moduleAlone(10);
      expect(await moduleAlone(20)).toBe(analysis);

      const { root, compiler, file, offset } = await open(10);
      let walked: string;
      try {
        const first = cost(compiler, () => hoverAt(compiler, file, offset, known));
        expect(first.result).toMatchObject({
          fields: ['User.name'],
          landsIn: { kind: 'fragment' },
          pending: true,
          operations: [],
        });
        expect(first.result!.markdown).toContain('Operations: not computed yet.');
        expect(first.requests, `the module's analysis: ${analysis}`).toBeLessThanOrEqual(analysis);
        // After an edit of another module, the module is analysed again; nothing else is asked.
        const util = join(root, 'src', 'f3', 'util3.ts');
        compiler.update({ overlay: { [util]: `${readFileSync(util, 'utf8')}\n// edited\n` } });
        const edited = cost(compiler, () => hoverAt(compiler, file, offset, known));
        expect(edited.result?.pending).toBe(true);
        expect(edited.requests).toBeLessThanOrEqual(analysis);
        // After a whole check: the operations, without a walk up the importers or a link.
        compiler.check();
        const including = cost(compiler, () =>
          operationsIncluding(compiler, [...compiler.analyze(file)!.fragments.values()]),
        );
        expect(including.requests).toBe(0);
        // Each page's query and each hook's own, which hands the todo to a page that renders the label.
        const queries = Array.from({ length: 10 }, (_, i) => [`Page${i}Query`, `use${i}_useTodo${i}Query`])
          .flat()
          .sort();
        expect(
          including.result
            .filter((operation) => operation.kind === 'query')
            .map((operation) => operation.name)
            .sort(),
        ).toEqual(queries);
        const checked = cost(compiler, () => hoverAt(compiler, file, offset, known));
        expect(checked.result?.pending).toBeUndefined();
        expect(checked.result!.operations.map((operation) => operation.name).sort()).toEqual(queries);
        // (What the read's conditions ask of its own module: less than its analysis.)
        expect(checked.requests, `the module's analysis: ${analysis}`).toBeLessThan(analysis);
        // Asked again, in full or not: what the snapshot holds.
        const again = cost(compiler, () => hoverAt(compiler, file, offset));
        expect(again.requests).toBe(0);
        expect(again.result).toEqual(checked.result);
        walked = JSON.stringify(checked.result);
      } finally {
        compiler.close();
      }
      // The same operations as a hover in full on a fresh compiler, which walks up the importers and links what it finds.
      const fresh = await open(10);
      try {
        const full = hoverAt(fresh.compiler, fresh.file, fresh.offset);
        expect(JSON.stringify(full)).toBe(walked);
        expect(hoverAt(fresh.compiler, fresh.file, fresh.offset, known)).toEqual(full);
      } finally {
        fresh.compiler.close();
      }
    },
  );

  it(
    'asks the checker about the names a module destructures in the same round trips however many there are',
    async () => {
      // `why` looks for reads of values typed structurally in every module it explains (`plainReadsIn`): a type and a
      // property per destructured name were two round trips each (791 of the 1305 requests of "find reads" on the app fixture).
      const files = (count: number) => ({
        'Names.ts': Array.from(
          { length: count },
          (_, n) =>
            `export function name${n}(holder: { user: { name: string; id: string } | null }) {\n  const { name, id } = holder.user!;\n  const { user } = holder;\n  return name + id + String(user);\n}\n`,
        ).join(''),
      });
      const asked = async (count: number) => {
        const { root, compiler } = await compilerFor(files(count));
        try {
          const file = join(root, 'src', 'Names.ts');
          const analysis = compiler.analyze(file)!;
          const counter = countRequests(compiler);
          const reads = analysis.plainReadsIn(0, analysis.sourceText.length);
          expect(reads.filter((read) => read.field === 'name')).toHaveLength(count);
          return counter.requests;
        } finally {
          compiler.close();
        }
      };
      const few = await asked(5);
      const many = await asked(40);
      expect(many, JSON.stringify({ few, many })).toBeLessThanOrEqual(few + 2);
    },
    compileLimit(2),
  );
});

// Not a count: a read the query lost when two modules' nodes shared a span. It runs on both backends, whose nodes these are.
describe.each<BackendName>(['typescript', 'tsrs'])('nodes of two modules, on %s', (backend) => {
  const roots: string[] = [];
  afterAll(() => {
    for (const root of roots) rmSync(root, { recursive: true, force: true });
  });

  it('keeps nodes of two modules apart when their spans coincide', async () => {
    // Answers are cached by node. The padding gives a node of Page.ts the span of the
    // node of Row.ts the analysis follows the callback into; mixing them up dropped the
    // callback's fragment from the query.
    const pad = (n: number) => ' '.repeat(n);
    const cases: Record<string, string>[] = [
      {
        'wrapper.d.ts': 'export function memo<T>(value: T): T;\n',
        'Row.ts': `import type { Todo } from './graphql';\nimport { memo } from './wrapper';\n${pad(109)}export const Row =memo(function Render(todo: Todo) { return todo.text; });\n`,
        'Page.ts':
          `import { startQuery } from './graphql';\nimport { Row } from './Row';\nfunction local(_text: string) {}\n${pad(85)}const noise =local("${'x'.repeat(46)}");\n` +
          `export function Page() {\n  const todos = startQuery().todos({ limit: 1 });\n  return todos.map(Row);\n}\n`,
      },
      {
        'external.d.ts': 'export function ignore(value: unknown): void;\n',
        'Row.ts': `import type { Todo } from './graphql';\nfunction Render(todo: Todo) { return todo.text; }\n${pad(183)}export const Row =Render;\n`,
        'Page.ts':
          `import { startQuery } from './graphql';\nimport { Row } from './Row';\nimport { ignore } from './external';\nconst localX = 0;\n` +
          `export function Page() {\n  const todos = startQuery().todos({ limit: 1 });\n  return todos.map(Row);\n}\n${pad(57)}ignore(localX);\n`,
      },
    ];
    for (const files of cases) {
      const root = project(files);
      roots.push(root);
      const compiler = await Compiler.create(resolveConfig({ root, schema: 'schema.graphql', backend }));
      try {
        const page = compiler.transform(join(root, 'src', 'Page.ts'))!;
        expect(page.diagnostics).toEqual([]);
        expect(page.operations[0]!.document).toMatch(/\btext\b/);
        expect(page.operations[0]!.dependencies).toEqual([join(root, 'src', 'Row.ts')]);
      } finally {
        compiler.close();
      }
    }
  });
});

interface Measured {
  /** Requests to compile every module once. */
  handOut: number;
  edits: Partial<Record<keyof typeof EDITS, EditCost>>;
}

async function measure(
  backend: BackendName,
  features: number,
  edits: readonly (keyof typeof EDITS)[],
  graphcache = false,
): Promise<Measured> {
  const root = mkdtempSync(join(tmpdir(), `tactiql-scaling-${features}-`));
  // With Graphcache, what a read costs that every mutation result then carries: `mutationResults: 'shared'`.
  const session = new BuildSession({
    config: {
      root,
      schema: 'schema.graphql',
      backend,
      graphcache,
      ...(graphcache ? { mutationResults: 'shared' as const } : {}),
    },
  });
  try {
    generate(root, features);
    await session.start(root, { serve: true, production: false });
    const counts = countEditRequests(session.compiler!);
    for (const file of session.compiler!.sourceFiles()) session.transform(file, readFileSync(file, 'utf8'));
    const handOut = [...counts.values()].reduce((sum, count) => sum + count, 0);
    const out: Measured = { handOut, edits: {} };
    for (const [index, name] of edits.entries()) {
      out.edits[name] = measureEdit(session, root, EDITS[name], counts, { restore: index + 1 < edits.length });
    }
    return out;
  } finally {
    session.close();
    rmSync(root, { recursive: true, force: true });
  }
}

const pages = (features: number) => Array.from({ length: features }, (_, i) => `f${i}/Page${i}.tsx`);
const hooks = (features: number) => Array.from({ length: features }, (_, i) => `f${i}/use${i}.ts`);
const sorted = (files: readonly string[]) => [...files].sort();

describe('what an edit costs a session', () => {
  const backend = BACKEND;
  const edits = ['utility', 'hook', 'leaf', 'widelyMarkup', 'widely', 'sharedField'] as const;
  /** Apps of 100 and 400 modules: request counts are the same on every run, so four times the size is all a ratio needs. */
  const SMALL = 20;
  const LARGE = 80;
  let small: Measured;
  let large: Measured;

  beforeAll(async () => {
    small = await measure(backend, SMALL, [...edits, 'global']);
    large = await measure(backend, LARGE, edits);
  }, compileLimit(25));

  it('an edit that changes no document costs the same whatever the size of the app', () => {
    for (const name of ['utility', 'hook'] as const) {
      expect([small.edits[name]!.affected, large.edits[name]!.affected], name).toEqual([[], []]);
      expect(Math.abs(large.edits[name]!.requests - small.edits[name]!.requests), name).toBeLessThanOrEqual(20);
      expect(large.edits[name]!.requests, name).toBeLessThan(large.handOut / 10);
    }
  });

  it('a leaf component: its page and the hook that spreads its fragment, the same whatever the size of the app', () => {
    for (const name of ['leaf', 'sharedField'] as const) {
      for (const measured of [small, large])
        expect(measured.edits[name]!.affected, name).toEqual(['f0/Page0.tsx', 'f0/use0.ts']);
      expect(Math.abs(large.edits[name]!.requests - small.edits[name]!.requests), name).toBeLessThanOrEqual(20);
    }
  });

  it(
    'a component every feature renders, or a field every mutation result then selects (Graphcache): proportional to the modules that change',
    async () => {
      const smallGraphcache = await measure(backend, SMALL, ['sharedField'], true);
      const largeGraphcache = await measure(backend, LARGE, ['sharedField'], true);
      // The documents that spread its fragment change (each page's queries, each hook's), not the components that render it.
      expect(small.edits.widely!.affected).toEqual(sorted([...hooks(SMALL), ...pages(SMALL)]));
      expect(large.edits.widely!.affected).toEqual(sorted([...hooks(LARGE), ...pages(LARGE)]));
      expect(smallGraphcache.edits.sharedField!.affected).toEqual(sorted([...pages(SMALL), 'f0/use0.ts']));
      expect(largeGraphcache.edits.sharedField!.affected).toEqual(sorted([...pages(LARGE), 'f0/use0.ts']));
      for (const [name, at] of [
        ['widely', [small, large]],
        ['sharedField', [smallGraphcache, largeGraphcache]],
      ] as const) {
        const perModule = (measured: Measured) =>
          measured.edits[name]!.requests / measured.edits[name]!.affected.length;
        // Four times the modules: within a quarter of four times the requests.
        expect(perModule(at[1]) / perModule(at[0]), name).toBeGreaterThan(0.75);
        expect(perModule(at[1]) / perModule(at[0]), name).toBeLessThan(1.25);
      }
    },
    compileLimit(15),
  );

  it('a comment added at the end of a global declaration file compiles nothing again: no node of the file changed', () => {
    expect(small.edits.global!.affected).toEqual([]);
    // The update and the edit record: a handful of requests, where every module was compiled again (a cold compile).
    expect(small.edits.global!.requests).toBeLessThan(small.handOut / 100);
  });

  it(
    'the operations snapshot written after an edit: from the operations the edit changed, whatever the size of the app',
    { timeout: compileLimit(6) },
    async () => {
      const root = mkdtempSync(join(tmpdir(), 'tactiql-scaling-snapshot-'));
      const session = new BuildSession({ config: { root, schema: 'schema.graphql', backend, snapshot: true } });
      try {
        generate(root, SMALL);
        await session.start(root, { serve: true, production: false });
        const counts = countEditRequests(session.compiler!);
        const take = (files: readonly string[]) => {
          for (const file of files) session.transform(file, readFileSync(file, 'utf8'));
        };
        take(session.compiler!.sourceFiles());
        expect(session.writeSnapshot()).toBe(true);
        const made: Record<string, number> = {};
        for (const name of ['utility', 'leaf'] as const) {
          applyEdit(root, EDITS[name]);
          const file = join(root, 'src', EDITS[name].file);
          take([file, ...session.changed([{ file, event: 'update' }])]);
          counts.clear();
          expect(session.writeSnapshot(), name).toBe(name === 'leaf');
          made[name] = [...counts.values()].reduce((sum, count) => sum + count, 0);
        }
        // 19 and 56. (A mutation in the app made it analyse every module, for an index no operation asks: 2,500.)
        for (const count of Object.values(made)) expect(count, JSON.stringify(made)).toBeLessThan(100);
      } finally {
        session.close();
        rmSync(root, { recursive: true, force: true });
      }
    },
  );

  it('the markup of a component every feature renders: no document changes', () => {
    expect([small.edits.widelyMarkup!.affected, large.edits.widelyMarkup!.affected]).toEqual([[], []]);
    // No code changed (`Compiler.changedNoCode`): no other module is compiled to know it, where all were (10,505 requests).
    expect(large.edits.widelyMarkup!.requests).toBeLessThan(small.edits.utility!.requests);
  });

  it('the requests of a component every feature renders and of a comment at the end of a global declaration file, held to their record', () => {
    const made = {
      widelyMarkup: [small.edits.widelyMarkup!.requests, large.edits.widelyMarkup!.requests],
      widely: [small.edits.widely!.requests, large.edits.widely!.requests],
      global: [small.edits.global!.requests],
    };
    console.log(`checker requests on ${backend}, ${SMALL} and ${LARGE} features: ${JSON.stringify(made)}`);
    // Counts are the same on every run and under any load. At most 1.5 times the record (as `MEASURES`): a count that
    // goes up is a finding; one that goes down is recorded again.
    const RECORDED = { widelyMarkup: [27, 27], widely: [2649, 10_269], global: [6] };
    for (const name of ['widelyMarkup', 'widely', 'global'] as const) {
      made[name].forEach((count, index) =>
        expect(
          count,
          `${name} at ${[SMALL, LARGE][index]} features: recorded ${RECORDED[name][index]}`,
        ).toBeLessThanOrEqual(Math.ceil(RECORDED[name][index]! * 1.5)),
      );
    }
  });
});
