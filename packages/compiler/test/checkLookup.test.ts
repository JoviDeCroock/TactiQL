/**
 * A check of a snapshot the compiler has checked: an editor asks again after a pause, a dev server after each save of a
 * file that changed nothing. Within one snapshot a module's own diagnostics are computed once, and a check another
 * check of the snapshot covers is a lookup: no module's diagnostics computed again, no real path asked of the file
 * system, no request to the checker, and a frame asking owes what the first ask owed. An update binds a new snapshot,
 * which empties both.
 */
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import { countRequests } from '../bench/app.ts';
import { Compiler, resolveConfig, type BackendName } from '../src/index.ts';
import { within, type ReadFrame } from '../src/checker/text-reads.ts';
import { runtimeStub } from './projectRuntime.ts';

// Every real path the compiler asks of the file system, `realpathSync` and `realpathSync.native` alike.
const realpaths = vi.hoisted(() => ({ count: 0 }));
vi.mock('node:fs', async (original) => {
  const fs = await original<typeof import('node:fs')>();
  const counted = <T extends (...args: never[]) => unknown>(real: T) =>
    ((...args: Parameters<T>) => (realpaths.count++, real(...args))) as T;
  const realpathSync = Object.assign(counted(fs.realpathSync), { native: counted(fs.realpathSync.native) });
  return { ...fs, realpathSync, default: { ...fs, realpathSync } };
});

const fixture = join(import.meta.dirname, 'fixtures', 'app');

const FILES: Record<string, string> = {
  'src/List.tsx': `import { startQuery } from './graphql';\nimport { Row } from './Row';\nexport function List() {\n  return startQuery().todos({ limit: 3 }).map((todo) => <Row todo={todo} />);\n}\n`,
  'src/Row.tsx': `import type { Todo } from './graphql';\nimport { format } from './format';\nexport function Row({ todo }: { todo: Todo }) {\n  return <p>{format(todo.text)}</p>;\n}\n`,
  'src/format.ts': `export const format = (text: string) => text.trim();\n`,
  'src/Viewer.ts': `import { startQuery } from './graphql';\nexport const name = () => startQuery().viewer?.name;\n`,
};

/** Calls of the computations every module's own diagnostics make, once per module (`ownDiagnostics`). */
function countComputations(compiler: Compiler): () => number {
  const methods = compiler as unknown as Record<
    'parseDiagnostics' | 'casingDiagnostics',
    (...args: unknown[]) => unknown
  >;
  const spies = (['parseDiagnostics', 'casingDiagnostics'] as const).map((name) => vi.spyOn(methods, name));
  return () => spies.reduce((sum, spy) => sum + spy.mock.calls.length, 0);
}

// Both backends: the checker requests a second check must not make are the checker's.
describe.each<BackendName>(['typescript', 'tsrs'])('a check of a checked snapshot, on %s', (backend) => {
  let root: string;
  let compiler: Compiler;
  let computations: () => number;
  let requests: Map<string, number>;
  /** What computations, real paths and checker requests `run` adds. */
  const cost = <T>(run: () => T) => {
    const before = [computations(), realpaths.count, [...requests.values()].reduce((sum, count) => sum + count, 0)];
    const result = run();
    const after = [computations(), realpaths.count, [...requests.values()].reduce((sum, count) => sum + count, 0)];
    return {
      result,
      added: {
        computations: after[0]! - before[0]!,
        realpaths: after[1]! - before[1]!,
        requests: after[2]! - before[2]!,
      },
    };
  };

  beforeAll(async () => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'tactiql-check-lookup-')));
    for (const [name, text] of Object.entries({ ...FILES })) {
      mkdirSync(dirname(join(root, name)), { recursive: true });
      writeFileSync(join(root, name), text);
    }
    copyFileSync(runtimeStub, join(root, 'src', 'runtime.d.ts'));
    for (const name of ['schema.graphql', 'tsconfig.json']) copyFileSync(join(fixture, name), join(root, name));
    compiler = await Compiler.create(resolveConfig({ root, schema: 'schema.graphql', backend }));
    computations = countComputations(compiler);
    requests = countRequests(compiler);
  }, compileLimit(3));
  afterAll(() => {
    compiler?.close();
    rmSync(root, { recursive: true, force: true });
  });

  it('answers a whole check again, and a check of some files it covers, from what the first computed', () => {
    const first = cost(() => compiler.check());
    // The first computes each module's diagnostics: the counts see the work they must not see again.
    expect(first.added.computations).toBeGreaterThan(0);
    expect(first.added.realpaths).toBeGreaterThan(0);
    expect(first.added.requests).toBeGreaterThan(0);

    const again = cost(() => compiler.check());
    expect(again.added).toEqual({ computations: 0, realpaths: 0, requests: 0 });
    expect(again.result).toEqual(first.result);

    const list = join(root, 'src', 'List.tsx');
    const some = cost(() => compiler.check([list]));
    expect(some.added).toEqual({ computations: 0, realpaths: 0, requests: 0 });
    expect(some.result.operations.map((operation) => operation.name)).toEqual(['ListQuery']);
    expect(cost(() => compiler.check([list])).result).toEqual(some.result);
  });

  it("makes a frame that asks again owe what the first ask owed: the module's output and its links", () => {
    const list = join(root, 'src', 'List.tsx');
    /** What a frame asking for a check of List.tsx enters. */
    const asks = (files?: readonly string[]) => {
      const frame: ReadFrame = { id: 'asker', file: 'asker', texts: new Set(), entered: new Set() };
      within(frame, () => compiler.check(files));
      return [...frame.entered].sort();
    };
    compiler.check();
    // Its own diagnostics are a lookup already, its check is not.
    const first = asks([list]);
    expect(first).toEqual(expect.arrayContaining([`output:${list}`, `link:${list}`]));
    expect(asks([list])).toEqual(first);
    expect(asks()).toEqual(expect.arrayContaining([`output:${list}`, `link:${list}`]));
  });

  it('computes again after an update, which binds another snapshot', () => {
    compiler.check();
    compiler.update({
      overlay: { [join(root, 'src', 'format.ts')]: `export const format = (text: string) => text;\n` },
    });
    const after = cost(() => compiler.check());
    expect(after.added.computations).toBeGreaterThan(0);
    expect(after.result.operations.map((operation) => operation.name).sort()).toEqual([
      'ListQuery',
      'Viewer_nameQuery',
    ]);
  });
});
