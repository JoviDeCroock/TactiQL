/**
 * The oracle matrix: each way a function can be held (`oracleCells.ts` containers) × each way it can leave what holds it
 * (`ways`), with two candidates that read different parts of the data. The compiler either selects what both read, or
 * refuses the program with an error. A document with one candidate's reads only is the silent failure this rules out:
 * the checker's declaration taken for the one function a value runs, or "following found nothing" taken for "nothing
 * to select" (QA9). And schema data handed to a function typed any (`throughCells`): what comes back cannot be followed,
 * so it is refused, naming why the function is typed any. And the candidates as components the cell renders, made and
 * reached the ways the QA rounds found one at a time (`componentCells`). And the same containers holding callbacks that
 * write the object they are run with, reached the same ways (`writeCells`): refused. Compiled in one project per backend under
 * test/.scratch, about fifteen seconds each.
 */
import { cpSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { Compiler, resolveConfig, type BackendName, type Diagnostic } from '../src/index.ts';
import { cells, componentCells, componentModules, throughCells, untypedModules, writeCells, writes } from './oracleCells.ts';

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
    const all = [...cells(), ...throughCells(), ...componentCells(), ...writeCells()];
    const fileOf = (cell: (typeof all)[number]) => join(root, 'src', 'cells', `${cell.name}.${cell.extension ?? 'ts'}`);
    for (const cell of all) writeFileSync(fileOf(cell), cell.source);
    const compiler = await Compiler.create(resolveConfig({ root, schema: 'schema.graphql', backend, keyFields: false }));
    const silent: string[] = [];
    const unnamed: string[] = [];
    const unrefused: string[] = [];
    let named = 0;
    let followed = 0;
    try {
      for (const cell of all) {
        const result = compiler.transform(fileOf(cell))!;
        const errors = result.diagnostics.filter((diagnostic: Diagnostic) => diagnostic.severity === 'error');
        // Data through a function typed any: refused, saying why it is typed any (a callback typed with the data's type is
        // NOGQL1001's, a named one is followed).
        const form = /^through_([a-zA-Z]+)_/.exec(cell.name)?.[1];
        const reason = form && { anyTyped: 'is a value of type any', unresolved: 'does not resolve', noExport: 'has no export', untypedPackage: 'declared without types', untypedNamespace: 'declared without types' }[form];
        const untyped = errors.filter((error) => error.code === 'NOGQL1160');
        if (reason && untyped.length) {
          if (untyped.every((error) => error.message.includes(reason))) named++;
          else unnamed.push(cell.name);
        }
        if (cell.kind === writes) {
          if (!errors.length) unrefused.push(cell.name);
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
    expect(named).toBe(65);
    // 710 cells of containers × ways, 75 of data through a function typed any, 497 of components (seven readers: a
    // function, memo(), forwardRef(), lazy(), a context, <Later>, startQuery(todo)): 625 followed, the rest refused.
    // Fewer followed is a new false error somewhere.
    // And 710 of writers (`writeCells`), each refused.
    // (Was 1908 and 612: the way `tagged`, QA12 #1, adds 42 cells of containers × ways, 13 followed and 29 refused, and 42 writers.)
    expect(all.length).toBe(1992);
    expect(followed).toBeGreaterThanOrEqual(625);
  }, 120_000);
});
