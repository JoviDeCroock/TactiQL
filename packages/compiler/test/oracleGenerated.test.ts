/**
 * The oracle on generated programs (oracleGenerated.ts): for each seed, a program that hands schema data through a copy
 * and one to three components to reads. The compiler follows both reads or refuses the program, and the run's reads are
 * each selected or refused on their way (oracleJudge.ts). `TACTIQL_ORACLE_SEEDS` (`1-20000`, `7,12`) runs other seeds;
 * a failure names its seed.
 */
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildSchema, Kind, parse, print, visit, type FragmentDefinitionNode } from 'graphql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { compileLimit, MEASURES } from '../../../vitest.shared.ts';
import { countRequests } from '../bench/app.ts';
import { Compiler, resolveConfig, writeSchemaModule, type BackendName } from '../src/index.ts';
import { withinMeasure } from './measures.ts';
import { generate, seedsOf } from './oracleGenerated.ts';
import { judgeRuns } from './oracleJudge.ts';

const here = dirname(fileURLToPath(import.meta.url));
const fixture = join(here, 'fixtures', 'soundness');
const setting = process.env.TACTIQL_ORACLE_SEEDS;
const programs = seedsOf(setting ?? '1-400').map(generate);
// The limits are the quiet times of the 400 fixed seeds (MEASURES.oracleGenerated, tsc's 3 s), each program's share the same:
// other seeds (`1-2000`, five times as many) get their share of them.
const share = Math.max(1, programs.length / 400);
// The programs' project: the fixture's schema and generated module, under the test folder so that React's types resolve.
const root = join(here, '.scratch', `oracle-generated-${process.pid}`);
const fileOf = (name: string) => join(root, 'src', 'cells', `${name}.tsx`);
/** The operations with each fragment spread written out in place, so that a field selected in a fragment is where it is read. */
function inlined(documents: readonly string[]): string {
  const parsed = parse(documents.join('\n'));
  const fragments = new Map(
    parsed.definitions
      .filter((definition): definition is FragmentDefinitionNode => definition.kind === Kind.FRAGMENT_DEFINITION)
      .map((fragment) => [fragment.name.value, fragment]),
  );
  const operations = parsed.definitions.filter((definition) => definition.kind === Kind.OPERATION_DEFINITION);
  return operations
    .map((operation) =>
      print(
        visit(operation, {
          FragmentSpread(spread) {
            const fragment = fragments.get(spread.name.value)!;
            return {
              kind: Kind.INLINE_FRAGMENT,
              typeCondition: fragment.typeCondition,
              directives: spread.directives,
              selectionSet: fragment.selectionSet,
            };
          },
        }),
      ),
    )
    .join('\n');
}

// Of the fixed seeds (1-400), the programs followed on each checker: fewer is a program refused that used to be followed.
const FOLLOWED = 223;

beforeAll(() => {
  rmSync(root, { recursive: true, force: true });
  mkdirSync(join(root, 'src', 'cells'), { recursive: true });
  for (const name of ['schema.graphql', 'tsconfig.json']) cpSync(join(fixture, name), join(root, name));
  for (const name of readdirSync(join(fixture, 'src')))
    if (name.endsWith('.ts')) cpSync(join(fixture, 'src', name), join(root, 'src', name));
  // The fixture's own generated module is ignored by git: there only once another test compiled the fixture.
  writeSchemaModule(resolveConfig({ root, schema: 'schema.graphql', keyFields: false }));
  for (const program of programs) writeFileSync(fileOf(program.name), program.source);
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

// A program that does not type-check stands for code no app has: what the oracle says of it says nothing. One checker,
// once: the outcome is tsc's.
it('generates programs that type-check', { timeout: compileLimit(3, share) }, () => {
  const tsc = join(here, '../../../node_modules/typescript/bin/tsc');
  execFileSync(process.execPath, [tsc, '-p', join(root, 'tsconfig.json')], { stdio: 'inherit' });
});

// Both checkers: what is followed is the analysis', and the backends answer its questions differently.
describe.each<BackendName>(['typescript', 'tsrs'])('generated programs on %s', (backend) => {
  it(
    'follows both reads of each program or refuses it, and every read of its run is selected or refused on its way',
    async () => {
      const compiler = await Compiler.create(
        resolveConfig({ root, schema: 'schema.graphql', backend, keyFields: false }),
      );
      const counted = countRequests(compiler);
      const schema = buildSchema(readFileSync(join(root, 'schema.graphql'), 'utf8'));
      const failures: string[] = [];
      // Each axis's values, with how many programs of each were followed and refused: what the seeds reached.
      const grid = new Map<string, { followed: number; refused: number }>();
      let followed = 0;
      try {
        for (const program of programs) {
          const result = compiler.transform(fileOf(program.name))!;
          const errors = result.diagnostics.filter((diagnostic) => diagnostic.severity === 'error');
          const again = `TACTIQL_ORACLE_SEEDS=${program.seed} (${Object.values(program.axes).join(' ')})`;
          const judged = await judgeRuns(program.name, fileOf(program.name), schema, errors, result.operations);
          failures.push(...judged.failures.map((failure) => `${failure}; ${again}`));
          let outcome: 'followed' | 'refused' = 'refused';
          if (!errors.length) {
            const document = inlined(result.operations.map((operation) => operation.document));
            const missing = program.expect.filter((pattern) => !pattern.test(document));
            if (missing.length) failures.push(`${program.name}: accepted without ${missing.join(' ')}; ${again}`);
            else outcome = 'followed';
          }
          if (outcome === 'followed') followed++;
          for (const [axis, value] of Object.entries(program.axes)) {
            const cell = grid.get(`${axis}=${value}`) ?? { followed: 0, refused: 0 };
            cell[outcome]++;
            grid.set(`${axis}=${value}`, cell);
          }
        }
      } finally {
        compiler.close();
      }
      // A report, not a check (Vitest shows no console.log of a test that passed): the grid for seeds given, or too few followed.
      const rows = [...grid]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, { followed: f, refused: r }]) => `  ${key}: ${f} followed, ${r} refused\n`);
      process.stdout.write(
        `generated programs on ${backend}: ${followed} of ${programs.length} followed\n${setting || followed < FOLLOWED ? rows.join('') : ''}`,
      );
      expect(failures).toEqual([]);
      if (!setting) {
        // The fixed seeds also guard against refusing programs that used to be followed.
        expect(followed).toBeGreaterThanOrEqual(FOLLOWED);
        if (backend === 'typescript') withinMeasure('oracleGenerated', counted);
      }
    },
    compileLimit(MEASURES.oracleGenerated.cpu, share),
  );
});
