import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import { Compiler, resolveConfig, type BackendName } from '../src/index.ts';
import { doingOf } from '../src/shared/doing.ts';

// Modules of the fixture app whose fragments spread into each other's queries (tsconfig.failure.json): its own
// modules, not the whole app, whose every compile is some 27,000 requests to the checker. The first test compiles them
// 15 times: what it waits on is counted (`REQUESTS`), so that a loaded machine, where each request waits for a core,
// does not take it past its limit.
const root = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'app');
const tsconfig = 'tsconfig.failure.json';
/** The requests one compile of those modules may make: about 2,700 now. */
const REQUESTS = 4000;

type Transport = Record<'requestSync' | 'requestBinarySync', (...args: unknown[]) => unknown> & {
  child?: { pid?: number };
};
const transportOf = (compiler: Compiler) =>
  (compiler as unknown as { api: { client: { transport: Transport } } }).api.client.transport;

/** Every request to the checker from here on goes through `each`, which may throw in its place. */
function intercept(compiler: Compiler, each: (count: number) => void): { count: number } {
  const counter = { count: 0 };
  const transport = transportOf(compiler);
  for (const name of ['requestSync', 'requestBinarySync'] as const) {
    const send = transport[name]!.bind(transport);
    transport[name] = (...args: unknown[]) => {
      each(++counter.count);
      return send(...args);
    };
  }
  return counter;
}

const PANIC =
  'panic: runtime error: invalid memory address or nil pointer dereference\ngoroutine 23 [running]:\nruntime/debug.Stack()';

/** Each module compiled once: its operations' documents by name, its diagnostics as `file:line CODE`, and what threw. */
function compileAll(compiler: Compiler, files: readonly string[]) {
  const documents: Record<string, string> = {};
  const diagnostics: string[] = [];
  const thrown: string[] = [];
  for (const file of files) {
    try {
      const result = compiler.transform(file);
      for (const operation of result?.operations ?? []) documents[operation.name] = operation.document;
      for (const diagnostic of result?.diagnostics ?? [])
        diagnostics.push(`${relative(root, file)}:${diagnostic.line} ${diagnostic.code}`);
    } catch (error) {
      thrown.push(`${relative(root, file)}: ${String((error as Error).message).split('\n')[0]}`);
    }
  }
  return { documents, diagnostics: diagnostics.sort(), thrown };
}

describe.each<BackendName>(['typescript', 'tsrs'])('a failure of the checker on %s', (backend) => {
  const create = () => Compiler.create(resolveConfig({ root, tsconfig, schema: 'schema.graphql', backend }));
  const debug = process.env.TACTIQL_DEBUG;
  afterEach(() => {
    if (debug === undefined) delete process.env.TACTIQL_DEBUG;
    else process.env.TACTIQL_DEBUG = debug;
  });

  it(
    'fails the module whose analysis it happens in with TACTIQL2009, and never leaves half a result to the next compile',
    async () => {
      const clean = await create();
      let total = 0;
      let files: string[] = [];
      let expected: ReturnType<typeof compileAll>;
      try {
        files = clean.sourceFiles();
        const counter = intercept(clean, () => {});
        expected = compileAll(clean, files);
        total = counter.count;
      } finally {
        clean.close();
      }
      expect(expected.thrown).toEqual([]);
      expect(total, 'requests of one compile').toBeLessThanOrEqual(REQUESTS);
      const failedAt: number[] = [];
      // The n-th request fails once, as a checker panic does: early, in the middle and late in the run.
      for (const n of [
        1,
        2,
        Math.round(total / 10),
        Math.round(total / 4),
        Math.round(total / 2),
        Math.round((total * 3) / 4),
        total - 1,
      ]) {
        const compiler = await create();
        try {
          compiler.sourceFiles();
          intercept(compiler, (count) => {
            if (count === n) throw new Error(PANIC);
          });
          const first = compileAll(compiler, files);
          const failed = first.diagnostics.filter((each) => each.endsWith('TACTIQL2009'));
          // In a module's analysis: that module fails, once; elsewhere (a request of the transform around it), the panic is thrown.
          expect(failed.length + first.thrown.length, `request ${n} of ${total}`).toBeLessThanOrEqual(1);
          for (const each of first.thrown) expect(each, `request ${n} of ${total}`).toContain('panic: runtime error');
          if (failed.length) {
            failedAt.push(n);
            // It stays failed until the next change, not analysed again into what was half done.
            const file = join(root, failed[0]!.replace(/:\d+ TACTIQL2009$/, ''));
            expect(
              compiler.transform(file)!.diagnostics.map((diagnostic) => diagnostic.code),
              `request ${n} of ${total}`,
            ).toContain('TACTIQL2009');
          }
          // The next change (none here) compiles every module as a clean compiler does.
          compiler.update();
          const second = compileAll(compiler, files);
          expect(second.thrown, `request ${n} of ${total}`).toEqual([]);
          expect(second.documents, `request ${n} of ${total}`).toEqual(expected!.documents);
          expect(second.diagnostics, `request ${n} of ${total}`).toEqual(expected!.diagnostics);
        } finally {
          compiler.close();
        }
      }
      // Some of the failed requests were a module's analysis's (the others, the transform's around it).
      expect(failedAt.length).toBeGreaterThan(0);
    },
    compileLimit(45),
  );

  it(
    "says a panic at the module and the place its analysis was, in one line, with the checker's stack only under TACTIQL_DEBUG",
    async () => {
      for (const withDebug of [false, true]) {
        if (withDebug) process.env.TACTIQL_DEBUG = '1';
        else delete process.env.TACTIQL_DEBUG;
        const compiler = await create();
        try {
          const file = compiler.sourceFiles().find((each) => each.endsWith('TodoList.tsx'))!;
          // Past the transform's first requests, into the module's analysis.
          let armed = 20;
          intercept(compiler, () => {
            if (--armed === 0) throw new Error(PANIC);
          });
          const result = compiler.transform(file)!;
          const failure = result.diagnostics.find((diagnostic) => diagnostic.code === 'TACTIQL2009')!;
          expect(failure.severity).toBe('error');
          expect(failure.recipe).toBe('report-checker-failure');
          expect(failure.line).toBeGreaterThan(0);
          expect(failure.message).toContain(
            '(panic: runtime error: invalid memory address or nil pointer dereference)',
          );
          expect(result.operations).toEqual([]);
          if (withDebug) expect(failure.message).toContain('goroutine 23 [running]:');
          else expect(failure.message).not.toContain('\n');
        } finally {
          compiler.close();
        }
      }
    },
    compileLimit(5),
  );

  it(
    'stops the compile with one error that says the checker process ended, and where, once it has',
    async () => {
      const compiler = await create();
      try {
        const files = compiler.sourceFiles();
        const file = files.find((each) => each.endsWith('TodoList.tsx'))!;
        let armed = 20;
        intercept(compiler, () => {
          if (--armed === 0) process.kill(transportOf(compiler).child!.pid!, 'SIGKILL');
        });
        let thrown: unknown;
        try {
          compiler.transform(file);
        } catch (error) {
          thrown = error;
        }
        // Said as tactiql says a problem to the user (not a bug of its own), with the module and the place it was at.
        expect(String((thrown as Error)?.message)).toMatch(
          /^tactiql: the TypeScript checker process ended \(.+\), so nothing more is compiled/,
        );
        expect(doingOf(thrown)).toMatchObject({
          task: 'analysing',
          file: expect.stringMatching(/\.tsx?$/),
          line: expect.any(Number),
        });
        // Every module after it: the same, not a pipe's error.
        const other = files.find((each) => each !== file && each.endsWith('.tsx'))!;
        expect(() => compiler.transform(other)).toThrow(/^tactiql: the TypeScript checker process ended \(/);
      } finally {
        compiler.close();
      }
    },
    compileLimit(5),
  );
});
