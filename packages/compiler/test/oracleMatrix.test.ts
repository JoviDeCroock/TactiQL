/**
 * The oracle matrix: each way a function can be held (`oracleCells.ts` containers) × each way it can leave what holds it
 * (`ways`), with two candidates that read different parts of the data. The compiler either selects what both read, or
 * refuses the program with an error. A document with one candidate's reads only is the silent failure this rules out:
 * the checker's declaration taken for the one function a value runs, or "following found nothing" taken for "nothing
 * to select" (QA9). And schema data handed to a function typed any (`throughCells`): what comes back cannot be followed,
 * so it is refused, naming why the function is typed any. And the candidates as components the cell renders, made and
 * reached the ways the QA rounds found one at a time (`componentCells`). And the same containers holding callbacks that
 * write the object they are run with, reached the same ways (`writeCells`): refused. And code of each kind that may throw
 * run before a value that may, in the cell, a function, a parameter's default or a ring (`throwCells`): refused, and the
 * same kinds on what they cannot throw on: compiled. A mutation's promise held and read each way (`promiseCells`): read
 * off the promise it is refused, read of its result selected (QA12 #4, #5). The object `startQuery(object)` asks again,
 * written each way, a union's too (`againCells`). Compiled in one project per backend under
 * test/.scratch, about fifteen seconds each.
 */
import { cpSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import { Compiler, resolveConfig, type BackendName, type Diagnostic } from '../src/index.ts';
import { againCells, cells, componentCells, componentModules, promiseCells, quiet, throughCells, throwCells, throwing, untypedModules, writeCells, writes } from './oracleCells.ts';

const here = dirname(fileURLToPath(import.meta.url));
const fixture = join(here, 'fixtures', 'soundness');

describe.each<BackendName>(['typescript', 'tsrs'])('oracle matrix on %s', (backend) => {
  const root = join(here, '.scratch', `oracle-${backend}-${process.pid}`);
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  it('selects what both candidates read, or refuses, in every cell', async () => {
    rmSync(root, { recursive: true, force: true });
    mkdirSync(join(root, 'src', 'cells'), { recursive: true });
    for (const name of ['schema.graphql', 'tsconfig.json']) cpSync(join(fixture, name), join(root, name));
    for (const name of readdirSync(join(fixture, 'src'))) if (name.endsWith('.ts')) cpSync(join(fixture, 'src', name), join(root, 'src', name));
    for (const [name, text] of Object.entries(untypedModules)) writeFileSync(join(root, 'src', name), text);
    for (const [name, text] of Object.entries(componentModules)) writeFileSync(join(root, 'src', 'cells', name), text);
    const promises = promiseCells();
    const all = [...cells(), ...throughCells(), ...componentCells(), ...writeCells(), ...throwCells(), ...promises, ...againCells()];
    const fileOf = (cell: (typeof all)[number]) => join(root, 'src', 'cells', `${cell.name}.${cell.extension ?? 'ts'}`);
    for (const cell of all) writeFileSync(fileOf(cell), cell.source);
    const compiler = await Compiler.create(resolveConfig({ root, schema: 'schema.graphql', backend, keyFields: false }));
    const silent: string[] = [];
    const unnamed: string[] = [];
    const unrefused: string[] = [];
    const unthrown: string[] = [];
    const refusedQuiet: string[] = [];
    let named = 0;
    let followed = 0;
    // A mutation's promise: what is read off it is refused (NOGQL1350), what is read of its result is selected.
    const promiseWrong: string[] = [];
    try {
      for (const cell of all) {
        const result = compiler.transform(fileOf(cell))!;
        const errors = result.diagnostics.filter((diagnostic: Diagnostic) => diagnostic.severity === 'error');
        // Data through a function typed any: refused, saying why it is typed any (a callback typed with the data's type is
        // NOGQL1001's, a named one is followed).
        const form = /^through_([a-zA-Z]+)_/.exec(cell.name)?.[1];
        const reason = form && { anyTyped: 'is a value of type any', unresolved: 'does not resolve', noExport: 'has no export', untypedPackage: 'declared without types', untypedNamespace: 'declared without types' }[form];
        const untyped = errors.filter((error) => error.code === 'NOGQL1160');
        const promise = promises.find((each) => each.name === cell.name);
        if (promise && (promise.awaited ? errors.length > 0 : !errors.some((error) => error.code === 'NOGQL1350'))) {
          promiseWrong.push(`${cell.name}: ${errors.map((error) => `${error.code} ${error.message}`).join(' ') || 'no NOGQL1350'}`);
        }
        if (reason && untyped.length) {
          if (untyped.every((error) => error.message.includes(reason))) named++;
          else unnamed.push(cell.name);
        }
        if (cell.kind === writes) {
          if (!errors.length) unrefused.push(cell.name);
          continue;
        }
        // Code that may throw before a value that may: NOGQL1015; code that cannot: compiled.
        if (cell.kind === throwing) {
          if (!errors.some((error) => error.code === 'NOGQL1015')) unthrown.push(cell.name);
          continue;
        }
        if (cell.kind === quiet) {
          if (errors.length) refusedQuiet.push(`${cell.name}: ${errors.map((error) => error.code).join(' ')}`);
          continue;
        }
        if (errors.length) continue;
        const document = result.operations.map((operation) => operation.document).join('\n');
        const missing = cell.kind.expect.filter((pattern) => !pattern.test(document));
        if (missing.length) silent.push(`${cell.name}: ${missing.join(' ')}`);
        else followed++;
      }
    } finally {
      compiler.close();
    }
    expect(silent).toEqual([]);
    expect(unnamed).toEqual([]);
    expect(unrefused).toEqual([]);
    expect(unthrown).toEqual([]);
    expect(refusedQuiet).toEqual([]);
    expect(promiseWrong).toEqual([]);
    expect(named).toBe(65);
    // 710 cells of containers × ways (with the way `tagged`, QA12 #1), 75 of data through a function typed any, 497 of
    // components (seven readers: a function, memo(), forwardRef(), lazy(), a context, <Later>, startQuery(todo)), 56 of a
    // mutation's promise (seven holders × eight reads, five of them awaited), 13 of the object startQuery(object) asks
    // again (three of a prop holder: { todo: Todo } it cannot trace, refused): 670 followed, the rest refused.
    // Fewer followed is a new false error somewhere.
    // And 710 of writers (`writeCells`), each refused, and 96 of code before a value that may throw (`throwCells`, QA12
    // #2, #3): 12 kinds that may throw × 4 places, each refused, and 12 that cannot × 4 places, each compiled.
    // (Was 2088 and 625 on one side, 1309 and 657 on the other, against main's 1240 and 612: each side's dimensions added.)
    expect(all.length).toBe(2157);
    expect(followed).toBeGreaterThanOrEqual(670);
  }, compileLimit(45));
});
