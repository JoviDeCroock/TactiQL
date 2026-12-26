/**
 * The edit matrix's fixed cut, in every run of the suite (the whole matrix is `pnpm test:matrix`).
 *
 * One row per member of `AnalysisHost` that a fixture reaches from another module (the table
 * "The host" in SOUNDNESS.md): a module whose analysis asks that member about another file,
 * and the kinds of edit that can change the answer. The matrix edits every module of the
 * module's group (the modules it is connected to through imports), compiles after each step as
 * a dev server and as webpack would, and compares every output, the snapshot and the manifest
 * with a cold build. A finding names its row. Then each fixture is compiled in two orders,
 * given and reversed, also with a file of the `moduleName` row's name in another directory: no
 * output may depend on which module the session met first. (Which
 * reader an insert's diagnostic names followed the program's order once; only the whole app,
 * edited everywhere at once, shows that: `pnpm test:matrix`.)
 *
 * Every member that reads another module has a row; those that record nothing (the config,
 * the schema, the checker) have none.
 */
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import type { BackendName } from '../src/index.ts';
import { compileLimit, MEASURES } from '../../../vitest.shared.ts';
import { closeMatrixParser, cutOf, groupsOf, orderDifferences, runMatrix } from './editMatrix.ts';

const here = dirname(fileURLToPath(import.meta.url));

/** An answer computed from another module's analysis: what that module's body does changes it. */
const BODY = ['a body reads one more field of a parameter', 'a returned value'];
/** An answer computed by searching the project (importers, callers, readers): who imports what changes it. */
const IMPORTERS = [
  'a re-export or import retargeted to a copy of its module',
  'the module deleted, then created again',
];
/** A member looked up by name across the project: what each module defines changes it. */
const NAMES = ['a function renamed', 'a body reads one more field of a parameter'];
/**
 * A module named apart from the files of its name: a file of that name coming or going beside its directory renames it
 * and what spreads it; one below its directory renames only the new file.
 */
const NAMESAKE = [
  'a file of its name created in another directory',
  'a file of its name created in a directory below it',
];

interface Row {
  /** The member of `AnalysisHost`, or `(order)` for a module there for the two orders alone. */
  readonly member: string;
  /** A module asking it about another module, from the fixture's root. */
  readonly module: string;
  readonly kinds: readonly string[];
}

const SOUNDNESS: readonly Row[] = [
  { member: 'entryFor', module: 'src/soundness/chosenAction.ts', kinds: BODY },
  { member: 'summaryFor', module: 'src/soundness/moduleClassShownQuery.ts', kinds: BODY },
  { member: 'fieldWritesFor', module: 'src/soundness/boundWriteErrors.ts', kinds: BODY },
  { member: 'renderWritesFor', module: 'src/soundness/moduleClassHiddenQuery.ts', kinds: BODY },
  { member: 'opaqueFor', module: 'src/soundness/guardOverrides.ts', kinds: BODY },
  { member: 'consumersOf', module: 'src/soundness/chosenActionHook.ts', kinds: IMPORTERS },
  { member: 'contextReadersOf', module: 'src/soundness/contextProvider.tsx', kinds: IMPORTERS },
  { member: 'contextProvidersOf', module: 'src/soundness/contextReaders.ts', kinds: IMPORTERS },
  { member: 'contextFunctionsOf', module: 'src/soundness/contextActions.tsx', kinds: IMPORTERS },
  { member: 'bindersOf', module: 'src/soundness/groupingErrors.ts', kinds: IMPORTERS },
  { member: 'listWriter', module: 'src/soundness/registryCells.ts', kinds: IMPORTERS },
  { member: 'mapUse', module: 'src/soundness/qa8MapInlineReaders.ts', kinds: IMPORTERS },
  {
    member: 'heldValues',
    module: 'src/soundness/qa8ProtoLooseReader.ts',
    kinds: ["a constant's initializer, its type the same", ...IMPORTERS],
  },
  { member: 'membersNamed', module: 'src/soundness/dispatchShapeCaller.ts', kinds: NAMES },
  { member: 'memberFunctions', module: 'src/soundness/overridesBase.ts', kinds: NAMES },
  { member: 'implementationsByType', module: 'src/soundness/guardOverridesMade.ts', kinds: NAMES },
  { member: 'testOnlyForDispatch', module: 'src/soundness/registries.ts', kinds: IMPORTERS },
  { member: 'keysPassed', module: 'src/soundness/returnedFnMakers.ts', kinds: IMPORTERS },
  { member: 'returnedUse', module: 'src/soundness/overrides.ts', kinds: IMPORTERS },
  { member: 'writesByType', module: 'src/soundness/overrides.ts', kinds: NAMES },
  { member: 'returnedValues', module: 'src/soundness/returnedFns.ts', kinds: BODY },
  { member: 'genericEffectsFor', module: 'src/soundness/genericImported.ts', kinds: BODY },
  // A chain of generic helpers past the depth followed: the function said there is the one a cold compile says, whatever
  // summaries the session kept from calls nearer their own.
  {
    member: 'genericEffectsFor',
    module: 'src/soundness/genericDepth.ts',
    kinds: ['the module deleted, then created again'],
  },
  { member: 'exportsNamed', module: 'src/soundness/lazyAdvice.tsx', kinds: ['a function renamed', ...IMPORTERS] },
  // A module whose operation depends on no search of the project: only the files of its name rename it.
  { member: 'moduleName', module: 'src/soundness/againUnion.ts', kinds: NAMESAKE },
  // A module without operations whose code names its fragment: a read checked at run time (`$tactiqlVerify`).
  { member: 'moduleName', module: 'src/soundness/moduleClassShown.ts', kinds: NAMESAKE },
];

/** Live queries need `signals: true`, which the soundness project and the app leave off: the live fixture has it. */
const LIVE: readonly Row[] = [
  { member: 'liveOf', module: 'src/Detail.tsx', kinds: ["a constant's initializer, its type the same", ...BODY] },
  { member: 'computedOf', module: 'src/Header.tsx', kinds: ["a constant's initializer, its type the same", ...BODY] },
];

const APP: readonly Row[] = [
  // A related location names a line of another module (TACTIQL1011).
  { member: 'locate', module: 'src/argErrors.tsx', kinds: ['a line added above everything'] },
  // An insert's diagnostic names a reader of the list in another module.
  { member: 'consumersOf', module: 'src/executors/listErrors.tsx', kinds: IMPORTERS },
  // A module without operations whose diagnostic names a fragment of another module (TACTIQL1110 names the one a
  // component it renders spreads): a file of that module's name renames the fragment and the diagnostic.
  { member: 'moduleName', module: 'src/testing/fixtureErrors.tsx', kinds: NAMESAKE },
  // For the two orders alone: two operations of one name, whose error names their files in
  // the same order either way.
  { member: '(order)', module: 'src/callbacks/List.tsx', kinds: [] },
  { member: '(order)', module: 'src/ambient/List.tsx', kinds: [] },
];

afterAll(() => closeMatrixParser());

describe.each<BackendName>(['typescript', 'tsrs'])('the edit matrix, cut, on %s', (backend) => {
  const FIXTURES = [
    ['soundness', SOUNDNESS, {}],
    ['live', LIVE, { keyFields: false, signals: true }],
    ['app', APP, {}],
  ] as const;
  it.each(FIXTURES)(
    'compiles the %s rows after each edit as a cold build does, in either order',
    async (fixture, rows, config) => {
      const cut = cutOf(
        join(here, 'fixtures', fixture),
        rows.map((row) => row.module),
      );
      try {
        // Each module of a row's group gets the row's kinds of edit.
        const { groups } = groupsOf(cut);
        const rowsOf = new Map<string, Row[]>();
        for (const row of rows) {
          const group = groups.find((members) => members.includes(join(cut, row.module)))!;
          for (const member of group)
            rowsOf.set(member.slice(cut.length + 1), [...(rowsOf.get(member.slice(cut.length + 1)) ?? []), row]);
        }
        const { counts, findings } = await runMatrix({
          backend,
          fixture: cut,
          config,
          kindsOf: (module) => [...new Set((rowsOf.get(module) ?? []).flatMap((row) => row.kinds))],
          wholeProject: false,
        });
        const named = (module: string) => {
          const at = module.replace(/^.*?\/src\//, 'src/');
          const row =
            rowsOf
              .get(at)
              ?.map((each) => each.member)
              .join(', ') ?? 'no row';
          return `${row}: ${at}`;
        };
        expect(
          findings.map(
            (finding) => `${named(finding.module)}: ${finding.edit}, step ${finding.step} (${finding.what})`,
          ),
        ).toEqual([]);
        // Every row was edited.
        expect(counts.steps).toBeGreaterThanOrEqual(rows.length);
        expect(await orderDifferences(cut, backend, config)).toEqual([]);
        // And with a file of a row's name in another directory: which module is met first names neither.
        for (const row of rows.filter((each) => each.member === 'moduleName')) {
          const namesake = join(cut, dirname(dirname(row.module)), 'namesake', basename(row.module));
          mkdirSync(dirname(namesake), { recursive: true });
          writeFileSync(namesake, 'export const namesake = 1;\n');
          expect(await orderDifferences(cut, backend, config), `with ${namesake.slice(cut.length + 1)}`).toEqual([]);
        }
      } finally {
        rmSync(cut, { recursive: true, force: true });
      }
    },
    compileLimit(MEASURES.editMatrixCutSoundness.cpu),
  ); // the soundness rows, the largest

  // Every module's namesake made at once (the whole matrix's step) makes `src/namesake/columns.ts` and `columns.tsx`
  // together: TypeScript leaves the `.tsx` out of the program, and neither the session nor a cold build has a module there.
  it(
    'compiles a namesake `.ts` and `.tsx` made at once as a cold build does',
    async () => {
      const cut = cutOf(join(here, 'fixtures', 'app'), ['src/flows/columns.tsx', 'src/registry/columns.ts']);
      try {
        const { counts, findings } = await runMatrix({
          backend,
          fixture: cut,
          kinds: [NAMESAKE[0]!],
          kindsOf: () => [],
        });
        expect(
          findings.map(
            (finding) =>
              `${finding.module.slice(cut.length + 1)}: ${finding.edit}, step ${finding.step} (${finding.what})`,
          ),
        ).toEqual([]);
        expect(counts.steps).toBe(2);
      } finally {
        rmSync(cut, { recursive: true, force: true });
      }
    },
    compileLimit(15),
  );
});
