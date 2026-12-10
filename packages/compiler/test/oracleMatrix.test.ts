/**
 * The oracle matrix: each way a function can be held (`oracleCells.ts` containers) × each way it can leave what holds it
 * (`ways`), with two candidates that read different parts of the data. The compiler either selects what both read, or
 * refuses the program with an error. A document with one candidate's reads only is the silent failure this rules out:
 * the checker's declaration taken for the one function a value runs, or "following found nothing" taken for "nothing
 * to select" (QA9). Compiled in one project per backend under test/.scratch, about ten seconds each.
 */
import { cpSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { Compiler, resolveConfig, type BackendName, type Diagnostic } from '../src/index.ts';
import { cells } from './oracleCells.ts';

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
    const all = cells();
    for (const cell of all) writeFileSync(join(root, 'src', 'cells', `${cell.name}.ts`), cell.source);
    const compiler = await Compiler.create(resolveConfig({ root, schema: 'schema.graphql', backend, keyFields: false }));
    const silent: string[] = [];
    let followed = 0;
    try {
      for (const cell of all) {
        const result = compiler.transform(join(root, 'src', 'cells', `${cell.name}.ts`))!;
        if (result.diagnostics.some((diagnostic: Diagnostic) => diagnostic.severity === 'error')) continue;
        const document = result.operations.map((operation) => operation.document).join('\n');
        const missing = cell.kind.expect.filter((pattern) => !pattern.test(document));
        if (missing.length) silent.push(`${cell.name}: ${missing.join(' ')}`);
        else followed++;
      }
    } finally {
      compiler.close();
    }
    expect(silent).toEqual([]);
    // 532 cells: 297 followed, the rest refused (QA9). Fewer followed is a new false error somewhere.
    expect(all.length).toBe(532);
    expect(followed).toBeGreaterThanOrEqual(297);
  }, 120_000);
});
