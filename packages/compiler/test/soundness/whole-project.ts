/** The whole soundness project: advice, reads that end in no operation, and the manifest. Run by `soundness.test.ts`. */
import { createHash } from 'node:crypto';
import { basename } from 'node:path';
import { beforeAll, expect, it } from 'vitest';
import { type Compiler, type Diagnostic } from '../../src/index.ts';
import { compileLimit } from '../../../../vitest.shared.ts';
import type { Suite } from './suite.ts';

export function wholeProject(suite: Suite): void {
  let ownCompiler: Compiler;
  beforeAll(() => {
    ownCompiler = suite.ownCompiler;
  });
  const { compile, exported, failures, runProgram } = suite;

  it('says what to write instead where it refuses a closure, a function a hook writes, a record, a nested reduce, a picked function', async () => {
    // Was (Saleor): each said only that it cannot trace the data, or called a styles hook a store.
    const said = failures(compile('insteadErrors.tsx').diagnostics);
    expect(
      said.map((diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code}[${diagnostic.recipe}]`),
    ).toEqual([
      '5:94 TACTIQL1001[hand-the-data]',
      '6:115 TACTIQL1001[hand-the-data]',
      '9:136 TACTIQL1001[write-at-module-level]',
      '17:76 TACTIQL1001[write-at-module-level]',
      '20:80 TACTIQL1001[take-a-list]',
      '23:119 TACTIQL1001[one-list]',
      '24:103 TACTIQL1001[pass-as-parameter]',
      '21:57 TACTIQL1007[take-a-list]',
      '27:141 TACTIQL1007[pick-by-own-key]',
      '31:76 TACTIQL1352[hand-the-fields]',
    ]);
    expect(said[3]!.message).toContain(
      '"handleSubmit" is the function of that name, a function written in "useIeSubmit" (insteadErrors.tsx:12:3)',
    );
    // What each says to write instead is followed.
    const values: Record<string, unknown> = {};
    for (const fn of exported('insteadForms.tsx'))
      values[fn] = (await runProgram('insteadForms.tsx', 'insteadForms.tsx', fn)).value;
    expect(values).toEqual({
      IfCards: [
        ['user 1', 'user 1'],
        ['user 2', 'user 2'],
      ],
      IfPaged: 'todo 2',
      IfForm: ['todo 1'],
      IfRecord: 'todo 1',
      IfAuthors: 'user 9user 9',
      IfCells: 'todo 1,user 1todo 2,user 2',
    });
  });

  /** A whole check of the soundness project, once: it is what reports what only the whole project shows. */
  let whole: ReturnType<Compiler['check']> | undefined;
  const wholeCheck = () => (whole ??= ownCompiler.check());

  // The backstop of a whole check: reads of a function handed on in a way the compiler does not follow land in no
  // operation, and are said at the function (TACTIQL1020). A function nothing uses yet, a member replaced or never
  // read, a component nobody renders, a class method: nothing (orphanReadsQuiet.tsx); nor any other fixture, whose
  // hand-overs are followed or refused by a code of their own.
  it(
    'says where the reads of a function handed on land in no operation, on a whole check only',
    () => {
      const said = (diagnostics: readonly Diagnostic[]) =>
        diagnostics
          .filter((diagnostic) => diagnostic.code === 'TACTIQL1020')
          .sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line || a.column - b.column)
          .map((diagnostic) => `${basename(diagnostic.file)}:${diagnostic.line}:${diagnostic.column}`);
      expect(said(wholeCheck().diagnostics)).toEqual([
        'orphanReadsErrors.tsx:28:28',
        'orphanReadsErrors.tsx:33:22',
        'orphanReadsErrors.tsx:37:42',
        'orphanReadsErrors.tsx:42:25',
        'orphanReadsErrors.tsx:48:42',
        'orphanReadsErrors.tsx:54:34',
        'orphanReadsErrors.tsx:59:31',
        'orphanReadsErrors.tsx:89:32',
        'orphanReadsErrors.tsx:95:40',
        'orphanReadsErrors.tsx:122:41',
        'orphanReadsErrors.tsx:122:76',
        'orphanReadsErrors.tsx:126:43',
        'orphanReadsErrors.tsx:131:36',
        'orphanReadsErrors.tsx:135:47',
        // (139: a method shorthand handed to a generic function, followed now: see methodCallbacks.ts.)
        // Also called by name in another component: said where they are handed on (`{ get: orphTags }` is followed).
        'orphanReadsErrors.tsx:159:25',
        'orphanReadsErrors.tsx:164:40',
        'orphanReadsErrors.tsx:169:41',
        'orphanReadsErrors.tsx:175:31',
        // Typed by the plain values they read, given todos by the bus: read as todos (was nothing at all).
        'orphanReadsStructural.tsx:20:22',
        'orphanReadsStructural.tsx:21:22',
        'orphanReadsStructural.tsx:22:22',
        'orphanReadsStructural.tsx:24:61',
        'orphanReadsStructural.tsx:26:1',
        'orphanReadsStructural.tsx:47:35',
      ]);
      // A module compiled alone (dev, the editor) does not see every operation: it says nothing.
      expect(said(compile('orphanReadsErrors.tsx').diagnostics)).toEqual([]);
    },
    compileLimit(15),
  );

  it('includes every soundness operation in the persisted manifest', () => {
    const { operations, manifest } = wholeCheck();
    expect(operations.length).toBeGreaterThan(1000);
    for (const operation of operations) {
      expect(manifest[operation.id]).toBe(operation.sent);
      expect(createHash('sha256').update(operation.sent).digest('hex')).toBe(operation.id);
    }
  });
}
