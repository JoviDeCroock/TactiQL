import { cpSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildSchema, type GraphQLSchema } from 'graphql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Compiler, resolveConfig, type BackendName, type Diagnostic } from '../src/index.ts';
import { againCells, cells, componentCells, componentModules, copyCells, promiseCells, quiet, throughCells, type Cell, throwCells, throwing, untypedModules, writeCells, writes } from './oracleCells.ts';
import { createElement, documentsOf, judge, pathKey, ProgramLoader, Recorder, render, saidOf, selects, type Marked, type Verdict } from './oracleRecorder.ts';

const here = dirname(fileURLToPath(import.meta.url));
const fixture = join(here, 'fixtures', 'soundness');

const promises = promiseCells();
const awaited = new Map(promises.map((cell) => [cell.name, cell.awaited]));
const all = [...cells(), ...throughCells(), ...componentCells(), ...writeCells(), ...throwCells(), ...promises, ...againCells(), ...copyCells()];
// The large families repeat the same cases for each container or reader.

/**
 * The second oracle (oracleRecorder.ts): the cell's own source, run once for each `flag` and each member of an abstract
 * type, on data that records every read. The run's reads, and whether it threw.
 */
async function run(cell: Cell, file: string, schema: GraphQLSchema, marked: readonly (Marked & { file: string })[]) {
  const runs: { reads: Recorder['reads']; elements: Recorder['elements']; threw?: unknown }[] = [];
  const family = cell.name.split('_')[0];
  for (const flag of [true, false]) {
    for (const variant of [0, 1]) {
      const recorder = new Recorder(schema, variant);
      const loader = new ProgramLoader(() => recorder.api(), () => recorder.elements, (at) => marked.filter((mark) => mark.file === at));
      let threw: unknown;
      try {
        const { Cell } = loader.load(file) as { Cell: (...args: unknown[]) => unknown };
        if (family === 'renders' || family === 'copies') await render(createElement(Cell as never, { flag } as never));
        else if (cell.name === 'again_union') await render(createElement(Cell as never, { item: recorder.object(variant ? 'User' : 'Todo', 'prop:item') } as never));
        else if (family === 'again') {
          const todo = recorder.object('Todo', 'prop:todo');
          const props = { todo, todos: [todo, recorder.object('Todo', 'prop:todos')], other: recorder.object('Todo', 'prop:other'), holder: { todo }, flag };
          await render(createElement(Cell as never, props as never));
        } else if (family === 'through') await Cell();
        else if (family === 'promise') await Cell(flag, 'text');
        else await Cell(flag);
      } catch (error) {
        threw = error;
      }
      runs.push({ reads: recorder.reads, elements: recorder.elements, threw });
    }
  }
  return runs;
}

const groups = Map.groupBy(all, ({ kind, name }) =>
  ['reads', 'returns', 'writes', 'renders'].includes(kind.name) ? name.split('_', 2).join(' ') : kind.name);

describe.each<BackendName>(['typescript', 'tsrs'])('oracle matrix on %s', (backend) => {
  const root = join(here, '.scratch', `oracle-${backend}-${process.pid}`);
  const fileOf = (cell: Cell) => join(root, 'src', 'cells', `${cell.name}.${cell.extension ?? 'ts'}`);
  let compiler: Compiler;
  let checked = 0;
  let followed = 0;
  let schema: GraphQLSchema;
  // The second oracle's counts, printed after the matrix: what it could not judge is said, not passed.
  // Refused, with every read the run made selected: a false positive candidate, unless the run cannot reach what the
  // refusal is about. A list's `next()` or iterator handed a function (`reads_*_next`, `reads_*_iteratorNext`) is called by
  // the run only for the first item, so whether the others would be read is not explored; the rest are listed by name.
  const refused = (names: readonly string[]) => {
    const unexplored = names.filter((name) => /_(next|iteratorNext)$/.test(name));
    // The `through` cells hand the data to a function typed any (`throughCells`): the compiler cannot see what it does,
    // and the run's stub of it reads nothing, so every read selected says nothing about the refusal.
    const unknown = names.filter((name) => name.startsWith('through_'));
    // Cells where every piece of code involved was visible to the compiler.
    const candidates = names.filter((name) => !unexplored.includes(name) && !unknown.includes(name));
    return `${names.length} refused with every read selected (${unexplored.length} next()/iterator cells, not explored; ` +
      `${unknown.length} refused about code of unknown behaviour (the run's stub reads nothing): ${unknown.join(', ')}; ` +
      `${candidates.length} false positive candidates${candidates.length ? `: ${candidates.join(', ')}` : ''})`;
  };
  const ran = { programs: 0, loose: [] as string[], handed: 0, refusedAllSelected: [] as string[], threw: 0 };

  beforeAll(async () => {
    expect(all.length).toBe(2841);
    rmSync(root, { recursive: true, force: true });
    mkdirSync(join(root, 'src', 'cells'), { recursive: true });
    for (const name of ['schema.graphql', 'tsconfig.json']) cpSync(join(fixture, name), join(root, name));
    for (const name of readdirSync(join(fixture, 'src'))) if (name.endsWith('.ts')) cpSync(join(fixture, 'src', name), join(root, 'src', name));
    for (const [name, text] of Object.entries(untypedModules)) writeFileSync(join(root, 'src', name), text);
    for (const [name, text] of Object.entries(componentModules)) writeFileSync(join(root, 'src', 'cells', name), text);
    for (const cell of all) writeFileSync(fileOf(cell), cell.source);
    compiler = await Compiler.create(resolveConfig({ root, schema: 'schema.graphql', backend, keyFields: false }));
    schema = buildSchema(readFileSync(join(root, 'schema.graphql'), 'utf8'));
  });

  afterAll(() => {
    compiler?.close();
    rmSync(root, { recursive: true, force: true });
    // The full matrix also guards against rejecting programs we used to follow.
    if (checked === all.length) expect(followed).toBeGreaterThanOrEqual(738);
    // A report, not a check (Vitest shows no console.log of a test that passed).
    process.stdout.write(`oracle matrix on ${backend}: ${followed} of ${checked} followed; the second oracle: ${ran.programs} programs run; unjudged: ${ran.loose.length} with a read only near an error` +
      `${ran.loose.length ? ` (${ran.loose.join(', ')})` : ''}, ${ran.handed} with reads of the data handed in; ${refused(ran.refusedAllSelected)}; ` +
      `${ran.threw} refused that threw as written\n`);
  });

  it.each([...groups.keys()])('checks every way a value reaches the caller in %s', async (group) => {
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
      // Each field the run reads is selected, or a TACTIQL1xxx sits on the read or on the value's way to it; a read with
      // neither fails, also in a program refused for something else.
      const refusals = errors.filter((error) => /^TACTIQL1/.test(error.code));
      const said = refusals.flatMap((error) => saidOf(error, (at) => readFileSync(at, 'utf8')));
      const marked = refusals.flatMap((error) => [error, ...(error.related ?? [])]);
      const documents = documentsOf(result.operations.map((operation) => operation.document));
      const verdicts = new Set<Verdict>();
      ran.programs++;
      let threw = false;
      for (const { reads, elements, threw: error } of await run(cell, fileOf(cell), schema, marked)) {
        if (error !== undefined) {
          threw = true;
          // On data with every field, a program the compiler accepts runs to its end.
          if (!errors.length) failures.push(`${cell.name}: accepted, and threw when run: ${(error as Error).message}`);
        }
        for (const read of reads) {
          const verdict = judge(read, selects(schema, documents, read), said, elements);
          verdicts.add(verdict);
          if (verdict === 'unselected') {
            const at = read.stack[0];
            failures.push(`${cell.name}: reads ${pathKey(read)}${at ? ` at ${at.line}:${at.column}` : ''}, which is not selected, and no TACTIQL1xxx is on the read or on its way`);
          }
        }
      }
      if (verdicts.has('element')) ran.loose.push(cell.name);
      if (verdicts.has('unjudged-root')) ran.handed++;
      if (errors.length && verdicts.size && [...verdicts].every((verdict) => verdict === 'selected')) ran.refusedAllSelected.push(cell.name);
      if (threw && errors.length) ran.threw++;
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
