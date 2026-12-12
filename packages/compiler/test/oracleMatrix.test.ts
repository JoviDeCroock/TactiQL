import { cpSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Compiler, resolveConfig, type BackendName, type Diagnostic } from '../src/index.ts';
import { againCells, cells, componentCells, componentModules, promiseCells, quiet, throughCells, type Cell, throwCells, throwing, untypedModules, writeCells, writes } from './oracleCells.ts';

const here = dirname(fileURLToPath(import.meta.url));
const fixture = join(here, 'fixtures', 'soundness');

const promises = promiseCells();
const awaited = new Map(promises.map((cell) => [cell.name, cell.awaited]));
const all = [...cells(), ...throughCells(), ...componentCells(), ...writeCells(), ...throwCells(), ...promises, ...againCells()];
// The large families repeat the same cases for each container or reader.
const groups = Map.groupBy(all, ({ kind, name }) =>
  ['reads', 'returns', 'writes', 'renders'].includes(kind.name) ? name.split('_', 2).join(' ') : kind.name);

describe.each<BackendName>(['typescript', 'tsrs'])('oracle matrix on %s', (backend) => {
  const root = join(here, '.scratch', `oracle-${backend}-${process.pid}`);
  const fileOf = (cell: Cell) => join(root, 'src', 'cells', `${cell.name}.${cell.extension ?? 'ts'}`);
  let compiler: Compiler;
  let checked = 0;
  let followed = 0;

  beforeAll(async () => {
    expect(all.length).toBe(2157);
    rmSync(root, { recursive: true, force: true });
    mkdirSync(join(root, 'src', 'cells'), { recursive: true });
    for (const name of ['schema.graphql', 'tsconfig.json']) cpSync(join(fixture, name), join(root, name));
    for (const name of readdirSync(join(fixture, 'src'))) if (name.endsWith('.ts')) cpSync(join(fixture, 'src', name), join(root, 'src', name));
    for (const [name, text] of Object.entries(untypedModules)) writeFileSync(join(root, 'src', name), text);
    for (const [name, text] of Object.entries(componentModules)) writeFileSync(join(root, 'src', 'cells', name), text);
    for (const cell of all) writeFileSync(fileOf(cell), cell.source);
    compiler = await Compiler.create(resolveConfig({ root, schema: 'schema.graphql', backend, keyFields: false }));
  });

  afterAll(() => {
    compiler?.close();
    rmSync(root, { recursive: true, force: true });
    // The full matrix also guards against rejecting programs we used to follow.
    if (checked === all.length) expect(followed).toBeGreaterThanOrEqual(670);
  });

  it.each([...groups.keys()])('checks every way a value reaches the caller in %s', (group) => {
    const failures: string[] = [];
    let named = 0;
    for (const cell of groups.get(group)!) {
      checked++;
      const result = compiler.transform(fileOf(cell))!;
      const errors = result.diagnostics.filter((diagnostic: Diagnostic) => diagnostic.severity === 'error');
      const codes = errors.map((error) => error.code);
      if (cell.kind === writes) {
        if (!errors.length) failures.push(`${cell.name}: a write was accepted`);
        continue;
      }
      if (cell.kind === throwing) {
        if (!codes.includes('TACTIQL1015')) failures.push(`${cell.name}: expected TACTIQL1015, got ${codes}`);
        continue;
      }
      if (cell.kind === quiet) {
        if (errors.length) failures.push(`${cell.name}: ${codes}`);
        continue;
      }
      if (group === 'through') {
        const form = cell.name.split('_')[1]!;
        const reason = { anyTyped: 'is a value of type any', unresolved: 'does not resolve', noExport: 'has no export', untypedPackage: 'declared without types', untypedNamespace: 'declared without types' }[form];
        const untyped = errors.filter((error) => error.code === 'TACTIQL1160');
        if (reason && untyped.length) {
          if (untyped.every((error) => error.message.includes(reason))) named++;
          else failures.push(`${cell.name}: missing reason '${reason}'`);
        }
      }
      const isAwaited = awaited.get(cell.name);
      if (isAwaited !== undefined && (isAwaited ? errors.length > 0 : !codes.includes('TACTIQL1350'))) {
        failures.push(`${cell.name}: ${errors.map((error) => `${error.code} ${error.message}`).join(' ') || 'no TACTIQL1350'}`);
      }
      if (errors.length) continue;
      const document = result.operations.map((operation) => operation.document).join('\n');
      const missing = cell.kind.expect.filter((pattern) => !pattern.test(document));
      if (missing.length) failures.push(`${cell.name}: ${missing.join(' ')}`);
      else followed++;
    }
    expect(failures).toEqual([]);
    if (group === 'through') expect(named).toBe(65);
  });
});
