/**
 * Scaling: compile time grows linearly with the size of a module and of the project.
 * Each test compiles two sizes, one twice the other, and compares them: linear work
 * takes about twice the CPU time and asks the checker about twice as often (less, with
 * what is cached), work that grows with the square four times. What is compared is
 * counted, not timed on the clock: the round trips to the checker process, and the CPU
 * time of this process (the compiler's own work: a round trip waits without using any).
 * Neither grows when other test runs share the machine, as the time on the clock does.
 */
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { Compiler, operationsNamed, resolveConfig, why, type BackendName } from '../src/index.ts';

const fixture = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'app');
const HOOK = `import { startQuery } from './graphql';\nexport function useData() { return startQuery().todo({ id: 'x' })!; }\n`;

/** A project with the fixture's schema and the given modules under `src/`. */
function project(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), 'nogql-scaling-'));
  mkdirSync(join(root, 'src'));
  for (const name of ['schema.graphql', 'tsconfig.json']) copyFileSync(join(fixture, name), join(root, name));
  for (const [name, text] of Object.entries(files)) writeFileSync(join(root, 'src', name), text);
  return root;
}

describe.each<BackendName>(['typescript', 'tsrs'])('scaling on %s', (backend) => {
  const roots: string[] = [];
  afterAll(() => {
    for (const root of roots) rmSync(root, { recursive: true, force: true });
  });

  const compilerFor = async (files: Record<string, string>) => {
    const root = project(files);
    roots.push(root);
    return { root, compiler: await Compiler.create(resolveConfig({ root, schema: 'schema.graphql', backend })) };
  };

  /** Counts the synchronous round trips to the checker process from here on. */
  const countRequests = (compiler: Compiler, method?: string) => {
    const counter = { requests: 0 };
    const transport = (compiler as unknown as { api: { client: { transport: { requestSync: (...args: unknown[]) => unknown } } } }).api.client.transport;
    const send = transport.requestSync.bind(transport);
    transport.requestSync = (...args: unknown[]) => {
      if (method === undefined || method === args[0]) counter.requests++;
      return send(...args);
    };
    return counter;
  };

  /**
   * Compiles the project `files(size)` makes at `size` and at twice that, `run` doing the
   * work measured, after a first run of a small size warms up the code: the CPU time of
   * this process (`cpu`) and the round trips of the larger over those of the smaller. The
   * lower of two runs of each size counts (a run on an efficiency core, or with its caches
   * taken by another process, costs more CPU time), and the best of up to three such rounds.
   */
  const growth = async (files: (size: number) => Record<string, string>, size: number, run: (compiler: Compiler, root: string) => void) => {
    const measure = async (n: number, runs = 2) => {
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
        } finally {
          compiler.close();
        }
      }
      return best;
    };
    await measure(Math.max(1, Math.floor(size / 8)), 1);
    // Work that grows faster than its input costs more in every round; a round on a busy
    // machine may cost more by chance. The round with the lowest ratio counts, and a
    // round already near twice the CPU time ends the measuring.
    let best: { cpu: number; requests: number; small: { ms: number; requests: number }; large: { ms: number; requests: number } } | undefined;
    for (let round = 0; round < 3 && !(best && best.cpu < 2.5); round++) {
      const small = await measure(size);
      const large = await measure(size * 2);
      const result = { cpu: large.ms / small.ms, requests: large.requests / Math.max(1, small.requests), small, large };
      if (!best || result.cpu < best.cpu) best = result;
    }
    return best!;
  };

  it('compiles a module with thousands of calls of a hook in linear time', async () => {
    // Up to 4000 calls in 600 functions: each call's reads are merged into the hook's query.
    const files = (count: number) => ({
      'Owner.ts': HOOK,
      'Bulk.ts': `import { useData } from './Owner';\n${Array.from({ length: count }, (_, n) =>
        `export function f${n}() { return [${Array.from({ length: n % 3 ? 7 : 6 }, () => 'useData().text').join(', ')}]; }`).join('\n')}\n`,
    });
    const { root, compiler } = await compilerFor(files(600));
    try {
      const owner = compiler.transform(join(root, 'src', 'Owner.ts'))!;
      compiler.transform(join(root, 'src', 'Bulk.ts'));
      // Every caller's reads are merged into the hook's selection: one field, no fragments.
      expect(owner.diagnostics).toEqual([]);
      expect(owner.operations[0]!.document).not.toContain('fragment');
      expect(owner.operations[0]!.document).toMatch(/\btext\b/);
      expect(owner.operations[0]!.fragments).toHaveLength(4000);
    } finally {
      compiler.close();
    }
    const growing = await growth(files, 300, (compiler, root) => {
      compiler.transform(join(root, 'src', 'Owner.ts'));
      compiler.transform(join(root, 'src', 'Bulk.ts'));
    });
    expect(growing.cpu, JSON.stringify(growing)).toBeLessThan(3);
    expect(growing.requests, JSON.stringify(growing)).toBeLessThan(2.5);
  });

  it('compiles calls of a method many classes of the project declare in time that does not grow with their number', async () => {
    // The reviewer's perf-d programs: `count` classes with a `render(todo)` method and as many
    // unrelated ones with a `render()`, and 40 modules that each call one on an instance made
    // there (`new C7().render(todo)`). Which method runs is decided where the instance is made:
    // twice the classes must not take twice the time, nor ask the checker twice as often.
    const files = (count: number) => {
      const out: Record<string, string> = {
        'impl.ts': `import type { Todo } from './graphql';\n${Array.from({ length: count }, (_, n) => `export class C${n} { render(todo: Todo) { return 'c${n}' + todo.text; } }`).join('\n')}\n`,
        'unrelated.ts': `${Array.from({ length: count }, (_, n) => `export class U${n} { render() { return 'u${n}'; } }`).join('\n')}\n`,
      };
      for (let n = 0; n < 40; n++) {
        out[`site${n}.ts`] = `import { startQuery, type Todo } from './graphql';\nimport { C${n % count} } from './impl';\n` +
          `function row(todo: Todo) { return new C${n % count}().render(todo); }\n` +
          `export function Site${n}() { return startQuery().todos({ limit: 1 }).map((todo) => row(todo)); }\n`;
      }
      return out;
    };
    const { root, compiler } = await compilerFor(files(40));
    try {
      const site = compiler.transform(join(root, 'src', 'site3.ts'))!;
      expect(site.diagnostics).toEqual([]);
      expect(site.operations[0]!.document).toMatch(/\btext\b/);
    } finally {
      compiler.close();
    }
    const growing = await growth(files, 100, (compiler, root) => {
      for (let n = 0; n < 40; n++) compiler.transform(join(root, 'src', `site${n}.ts`));
    });
    expect(growing.requests, JSON.stringify(growing)).toBeLessThan(1.3);
    expect(growing.cpu, JSON.stringify(growing)).toBeLessThan(2.2);
  });

  it('asks the checker which implementations a type admits once, not at every call', async () => {
    // The reviewer's perf-render programs: `count` classes implementing `Cell`, a list of one of
    // each, and 40 modules that call `cell.render(todo)` on a parameter typed `Cell` with the
    // list's items. Every implementation runs at every call; which ones a `Cell` admits is asked
    // once, so twice the classes must not take twice the round trips at each of the 40 calls.
    const files = (count: number) => {
      const out: Record<string, string> = {
        'cell.ts': `import type { Todo } from './graphql';\nexport interface Cell { render(todo: Todo): unknown }\n`,
        'impl.ts': `import type { Todo } from './graphql';\nimport type { Cell } from './cell';\n${Array.from({ length: count }, (_, n) =>
          `export class C${n} implements Cell { render(todo: Todo) { return 'c${n}' + ${n % 2 ? 'todo.done' : 'todo.text'}; } }`).join('\n')}\n`,
        'registry.ts': `import type { Cell } from './cell';\nimport { ${Array.from({ length: count }, (_, n) => `C${n}`).join(', ')} } from './impl';\n` +
          `export const cells: Cell[] = [${Array.from({ length: count }, (_, n) => `new C${n}()`).join(', ')}];\n`,
      };
      for (let n = 0; n < 40; n++) {
        out[`site${n}.ts`] = `import { startQuery, type Todo } from './graphql';\nimport type { Cell } from './cell';\nimport { cells } from './registry';\n` +
          `function row(cell: Cell, todo: Todo) { return cell.render(todo); }\n` +
          `export function Site${n}() { return startQuery().todos({ limit: 1 }).map((todo) => cells.map((cell) => row(cell, todo))); }\n`;
      }
      return out;
    };
    const { root, compiler } = await compilerFor(files(20));
    try {
      const site = compiler.transform(join(root, 'src', 'site3.ts'))!;
      expect(site.diagnostics).toEqual([]);
      expect(site.operations[0]!.document.replace(/\s+/g, ' ')).toMatch(/\bdone\b/);
      expect(site.operations[0]!.document.replace(/\s+/g, ' ')).toMatch(/\btext\b/);
    } finally {
      compiler.close();
    }
    const growing = await growth(files, 100, (compiler, root) => {
      for (let n = 0; n < 40; n++) compiler.transform(join(root, 'src', `site${n}.ts`));
    });
    expect(growing.requests, JSON.stringify(growing)).toBeLessThan(1.5);
  });

  it('asks the checker no more for a function a factory returns than for a function called by name', async () => {
    // `count` factories each returning a closure (`make7()(todo)`), against as many functions
    // called by name (`cell7(todo)`): following what a factory returns reads its body, which
    // the checker already gave, so it must not cost round trips per factory.
    const files = (factories: boolean) => (count: number) => {
      const defs = Array.from({ length: count }, (_, n) => factories
        ? `export function make${n}() { return (todo: Todo) => ${n % 2 ? 'todo.done' : 'todo.text'}; }`
        : `export function cell${n}(todo: Todo) { return ${n % 2 ? 'todo.done' : 'todo.text'}; }`).join('\n');
      const calls = Array.from({ length: count }, (_, n) => factories ? `make${n}()(todo)` : `cell${n}(todo)`).join(', ');
      const names = Array.from({ length: count }, (_, n) => factories ? `make${n}` : `cell${n}`).join(', ');
      return {
        'defs.ts': `import type { Todo } from './graphql';\n${defs}\n`,
        'site.ts': `import { startQuery } from './graphql';\nimport { ${names} } from './defs';\n` +
          `export function Site() { return startQuery().todos({ limit: 1 }).map((todo) => [${calls}]); }\n`,
      };
    };
    const requests = async (factories: boolean) => {
      const { root, compiler } = await compilerFor(files(factories)(200));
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
    const plain = await requests(false);
    const made = await requests(true);
    expect(made, `${made} round trips with factories, ${plain} with plain functions`).toBeLessThanOrEqual(plain * 1.05 + 10);
    const growing = await growth(files(true), 100, (compiler, root) => {
      compiler.transform(join(root, 'src', 'site.ts'));
    });
    expect(growing.requests, JSON.stringify(growing)).toBeLessThan(2.5);
  });

  it('asks the checker about a module in a few round trips, not one per call', async () => {
    // Every request is a synchronous round trip to the checker process: on plain code,
    // one per call or argument used to be most of the time a check took.
    const helpers = Array.from({ length: 20 }, (_, k) => `export function helper${k}(values: readonly number[], factor = ${k}): number[] {
  const out: number[] = [];
  for (const value of values) out.push(value * factor + ${k});
  return out.filter((v) => v % 2 === 0).map((v) => Math.round(v / 3));
}`).join('\n');
    const files: Record<string, string> = { 'Owner.ts': HOOK };
    for (let n = 0; n < 20; n++) files[`util${n}.ts`] = helpers;
    const { root, compiler } = await compilerFor(files);
    try {
      let requests = 0;
      const transport = (compiler as unknown as { api: { client: { transport: { requestSync: (...args: unknown[]) => unknown } } } }).api.client.transport;
      const send = transport.requestSync.bind(transport);
      transport.requestSync = (...args: unknown[]) => (requests++, send(...args));
      for (let n = 0; n < 20; n++) compiler.analyze(join(root, 'src', `util${n}.ts`));
      expect(requests / 20).toBeLessThan(15);
    } finally {
      compiler.close();
    }
  });

  it('resolves imported query aliases in a batch during a full check', async () => {
    const aliases = Array.from({ length: 32 }, (_, i) => `open${i}`);
    const { compiler } = await compilerFor({
      'queries.ts': `import { ${aliases.map((name) => `startQuery as ${name}`).join(', ')} } from './graphql';\n` +
        aliases.map((name, i) => `export function query${i}() { return ${name}().viewer?.name; }`).join('\n'),
    });
    try {
      const individual = countRequests(compiler, 'getAliasedSymbol');
      const result = compiler.check();
      expect(result.diagnostics).toEqual([]);
      expect(result.operations).toHaveLength(aliases.length);
      expect(individual.requests).toBeLessThan(4);
    } finally {
      compiler.close();
    }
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
        'Page.ts': `import { startQuery } from './graphql';\nimport { Row } from './Row';\nfunction local(_text: string) {}\n${pad(85)}const noise =local("${'x'.repeat(46)}");\n` +
          `export function Page() {\n  const todos = startQuery().todos({ limit: 1 });\n  return todos.map(Row);\n}\n`,
      },
      {
        'external.d.ts': 'export function ignore(value: unknown): void;\n',
        'Row.ts': `import type { Todo } from './graphql';\nfunction Render(todo: Todo) { return todo.text; }\n${pad(183)}export const Row =Render;\n`,
        'Page.ts': `import { startQuery } from './graphql';\nimport { Row } from './Row';\nimport { ignore } from './external';\nconst localX = 0;\n` +
          `export function Page() {\n  const todos = startQuery().todos({ limit: 1 });\n  return todos.map(Row);\n}\n${pad(57)}ignore(localX);\n`,
      },
    ];
    for (const files of cases) {
      const { root, compiler } = await compilerFor(files);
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

  it('compiles a thousand optional reads in one expression without asking for the type of each value', async () => {
    // Each type the checker computes here walks the control flow of every `?.` before it,
    // so asking for one per read, or per receiver of one, takes time quadratic in their
    // number (2.5 s for 1600 of them on the typescript backend).
    const files = (count: number) => ({
      'Many.ts': `import { startQuery } from './graphql';\nexport function Many() { const q = startQuery(); return [${
        Array.from({ length: count }, (_, n) => (n % 2 ? 'q.viewer?.name' : 'q.viewer?.todos.length')).join(', ')}]; }\n`,
    });
    const { root, compiler } = await compilerFor(files(1600));
    try {
      const result = compiler.transform(join(root, 'src', 'Many.ts'))!;
      expect(result.diagnostics).toEqual([]);
      expect(result.operations[0]!.document.replace(/\s+/g, ' ')).toMatch(/viewer \{ __typename id name todos \{ __typename id \} \}/);
    } finally {
      compiler.close();
    }
    // Not a request per read: as many for twice as many reads. The CPU time is not compared:
    // at tens of milliseconds it varies more with the machine than with the size (on the
    // clock, from 1.2x to 6x for twice the reads), and the requests are what grew with the square.
    const growing = await growth(files, 800, (compiler, root) => compiler.transform(join(root, 'src', 'Many.ts')));
    expect(growing.requests, JSON.stringify(growing)).toBeLessThan(1.5);
  });

  it('recompiles a hook used by hundreds of modules in linear time when one caller changes', async () => {
    const files = (count: number) => {
      const out: Record<string, string> = { 'Owner.ts': HOOK };
      for (let n = 0; n < count; n++) out[`Consumer${n}.ts`] = `import { useData } from './Owner';\nexport function C() { return useData().text; }\n`;
      return out;
    };
    const recompile = (count: number) => (compiler: Compiler, root: string) => {
      const path = (name: string) => join(root, 'src', name);
      compiler.transform(path('Owner.ts'));
      for (let n = 0; n < count; n++) compiler.transform(path(`Consumer${n}.ts`));
      // One caller reads another field: the hook's query changes.
      writeFileSync(path('Consumer0.ts'), `import { useData } from './Owner';\nexport function C() { const data = useData(); return [data.text, data.done]; }\n`);
      compiler.update({ changed: [path('Consumer0.ts')] });
      compiler.transform(path('Consumer0.ts'));
      const owner = compiler.transform(path('Owner.ts'))!;
      expect(owner.diagnostics).toEqual([]);
      expect(owner.code).toBeDefined();
      expect(owner.operations[0]!.document.replace(/\s+/g, ' ')).toMatch(/todo[^{]*\{[^}]*\bdone\b/);
    };
    let size = 0;
    const growing = await growth((count) => ((size = count), files(count)), 100, (compiler, root) => recompile(size)(compiler, root));
    expect(growing.cpu, JSON.stringify(growing)).toBeLessThan(3);
    expect(growing.requests, JSON.stringify(growing)).toBeLessThan(2.5);
  });
  it("asks the checker no more for a project's test modules than for its other modules", async () => {
    // Hundreds of readers of a hook, half of them tests: which are is a match of each path
    // against the config's globs, and which only tests import is the import graph's.
    const files: Record<string, string> = { 'Owner.ts': HOOK };
    for (let n = 0; n < 200; n++) {
      files[`Consumer${n}.ts`] = `import { useData } from './Owner';\nexport function C() { return useData().text; }\n`;
      files[`Consumer${n}.test.ts`] = `import { useData } from './Owner';\nexport function T() { return useData().text; }\n`;
    }
    const root = project(files);
    roots.push(root);
    const requests: number[] = [];
    for (const tests of [undefined, []]) {
      const compiler = await Compiler.create(resolveConfig({ root, schema: 'schema.graphql', backend, ...(tests ? { tests } : {}) }));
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
        out[`Page${n}.tsx`] = `import { startQuery } from './graphql';\nimport { Leaf } from './Leaf';\nexport function Page${n}() {\n  return <Leaf user={startQuery().viewer} size={${n + 1}} />;\n}\n`;
      }
      return out;
    };
    const { root, compiler } = await compilerFor(files(3));
    try {
      const leaf = compiler.transform(join(root, 'src', 'Leaf.tsx'))!;
      expect(leaf.diagnostics).toEqual([]);
      expect(leaf.code).toContain('$nogql: $nogqlKeys');
      expect(leaf.dependencies.filter((file) => /Page\d|Both/.test(file))).toEqual([]);
      const both = compiler.transform(join(root, 'src', 'Both.tsx'))!;
      expect(both.diagnostics).toEqual([]);
      expect(both.code).toMatch(/size=\{96\} \$nogql=\{\{"avatar_[0-9a-f]{8}":"avatar_[0-9a-f]{8}"\}\}/);
    } finally {
      compiler.close();
    }
    const growing = await growth(files, 40, (compiler, root) => {
      const leaf = join(root, 'src', 'Leaf.tsx');
      compiler.transform(leaf);
      writeFileSync(leaf, `import type { User } from './graphql';\nexport function Leaf({ user, size }: { user: User; size: number }) {\n  return <i title={user.avatar({ size })}>{user.name}</i>;\n}\n`);
      compiler.update({ changed: [leaf] });
      compiler.transform(leaf);
    });
    expect(growing.requests, JSON.stringify(growing)).toBeLessThan(1.3);
  });
  it('answers a question about one feature in the same round trips in a project twice the size', async () => {
    // `why` and `print <Name>` analyse the modules that can reach what they are asked about
    // (see scope.ts): a feature's row, its page and their imports, whatever else the project holds.
    const files = (count: number) => {
      const out: Record<string, string> = { 'Owner.ts': HOOK };
      for (let n = 0; n < count; n++) {
        out[`Row${n}.tsx`] = `import type { Todo } from './graphql';\nexport function Row${n}({ todo }: { todo: Todo }) {\n  return <li>{todo.text}</li>;\n}\n`;
        out[`Page${n}.tsx`] = `import { startQuery } from './graphql';\nimport { Row${n} } from './Row${n}';\nexport function Page${n}() {\n  return <ul>{startQuery().todos({ limit: ${n + 1} }).map((todo) => <Row${n} key={todo.id} todo={todo} />)}</ul>;\n}\n`;
      }
      return out;
    };
    const { root, compiler } = await compilerFor(files(4));
    try {
      const read = why(compiler, join(root, 'src', 'Row0.tsx'), 3, 20)!;
      expect(read.operations.map((inclusion) => inclusion.operation.name)).toEqual(['Page0Query']);
      expect(operationsNamed(compiler, ['Page0Query'], true)?.map((operation) => operation.name)).toEqual(['Page0Query']);
    } finally {
      compiler.close();
    }
    const growing = await growth(files, 40, (compiler, root) => {
      why(compiler, join(root, 'src', 'Row0.tsx'), 3, 20);
      operationsNamed(compiler, ['Page0Query'], true);
    });
    expect(growing.requests, JSON.stringify(growing)).toBeLessThan(1.3);
  });
});
