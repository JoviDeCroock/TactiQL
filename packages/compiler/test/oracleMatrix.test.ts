/**
 * The oracle matrix: each way a function can be held (`oracleCells.ts` containers) × each way it can leave what holds it
 * (`ways`), with two candidates that read different parts of the data. The compiler either selects what both read, or
 * refuses the program with an error. A document with one candidate's reads only is the silent failure this rules out:
 * the checker's declaration taken for the one function a value runs, or "following found nothing" taken for "nothing
 * to select" (QA9). And schema data handed to a function typed any (`throughCells`): what comes back cannot be followed,
 * so it is refused, naming why the function is typed any. Compiled in one project per backend under test/.scratch, about
 * ten seconds each.
 */
import { cpSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { Compiler, resolveConfig, type BackendName, type Diagnostic } from '../src/index.ts';
import { cells, throughCells, untypedModules } from './oracleCells.ts';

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
    const all = [...cells(), ...throughCells()];
    for (const cell of all) writeFileSync(join(root, 'src', 'cells', `${cell.name}.ts`), cell.source);
    const compiler = await Compiler.create(resolveConfig({ root, schema: 'schema.graphql', backend, keyFields: false }));
    const silent: string[] = [];
    const unnamed: string[] = [];
    let named = 0;
    let followed = 0;
    try {
      for (const cell of all) {
        const result = compiler.transform(join(root, 'src', 'cells', `${cell.name}.ts`))!;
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
    expect(named).toBe(65);
    // 668 cells of containers × ways and 75 of data through a function typed any: 302 followed, the rest refused (QA9).
    // Fewer followed is a new false error somewhere.
    expect(all.length).toBe(743);
    expect(followed).toBeGreaterThanOrEqual(302);
  }, 120_000);
});
