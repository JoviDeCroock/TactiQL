/** Guards and what may run between the start of the query and the read: getters, throwing calls, writes out of sight. Run by `soundness.test.ts`. */
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { file } from './projects.ts';
import { signal } from './stand-ins.ts';
import type { Suite } from './suite.ts';

export function guards(suite: Suite): void {
  const { compile, documents, errors, exported, failures, run, staleReads } = suite;

  it('takes a getter of the project to run on any read of its property: by a key, a spread, a pattern (QA13 #1–#4)', () => {
    // Was (88e34511): BracketGetter, ConstantKeyGetter, ObjectSpreadGetter, DestructureGetter, RestGetter,
    // AssignedPatternGetter and ShadowedUndefined compiled, `1n / divisor` hoisted past the getter (or the `valueOf` that
    // `== undefined` runs where `undefined` is a parameter), whose error the code throws first. SubclassSpread was refused.
    expect(errors('throwingAccessorReads.ts')).toEqual(
      ['16:39', '24:39', '30:44', '36:39', '42:44', '49:39', '55:39', '68:45'].map((at) => `${at} TACTIQL1015`),
    );
    expect(exported('throwingAccessorReads.ts')).toHaveLength(8);
    // A plain property, a getter that does not throw, a class's getter under a spread, the global `undefined`, `in` on
    // an object, ordinary operators, and an index getter added with Object.defineProperty (outside the model): hoisted.
    expect(errors('throwingAccessorQuiet.ts')).toEqual([]);
    const quiet = compile('throwingAccessorQuiet.ts').operations;
    expect(quiet).toHaveLength(7);
    for (const operation of quiet)
      expect([operation.name, operation.document]).toEqual([operation.name, expect.stringContaining('$limit')]);
  });

  it("runs a parameter's default where the call leaves its argument out or may pass undefined, not wherever it is called (QA13 #5)", () => {
    // Was (88e34511): AlwaysGiven refused, as `second`'s default was taken to run on each call of `second`, also
    // `first`'s, which passes the argument. Leaving it out (OmittedAndGiven, a getter's, a tag's call), passing what may
    // be undefined, or a spread that may be short runs it: refused, as before.
    expect(errors('throwingDefaults.ts')).toEqual(
      ['28:51', '34:39', '40:39', '48:39', '56:39', '64:39'].map((at) => `${at} TACTIQL1015`),
    );
    const document = (name: string) =>
      compile('throwingDefaults.ts').operations.find((operation) => operation.name === `throwingDefaults_${name}Query`)
        ?.document;
    expect([document('AlwaysGiven'), document('TaggedGiven')]).toEqual([
      expect.stringContaining('$limit'),
      expect.stringContaining('$limit'),
    ]);
  });

  it("takes React's and Preact's own hooks that do not suspend not to throw, and walks what they run during the call (QA13 #6)", () => {
    // Was (88e34511): each of libraryHooks.tsx refused, a hook taken as a library function that may throw.
    expect(errors('libraryHooks.tsx')).toEqual([]);
    const quiet = compile('libraryHooks.tsx').operations;
    expect(quiet).toHaveLength(4);
    for (const operation of quiet)
      expect([operation.name, operation.document]).toEqual([operation.name, expect.stringContaining('$limit')]);
    // What useMemo or useState runs may throw; so may use(), a project's hook, a global one declared without code.
    expect(errors('libraryHooksErrors.tsx')).toEqual(
      ['9:42', '19:42', '25:42', '33:42', '43:42', '49:48'].map((at) => `${at} TACTIQL1015`),
    );
  });

  it('follows a function of the project run through .call(), .apply() with a list written out, or .bind() as the call it is', async () => {
    // Was (merge/an-16): each TACTIQL1055 but Reflected, a correct program refused. Now each parameter gets the argument the
    // built-in hands it (after `this`, and after a function's own `this: T`), and each runs against the server with the guard on.
    expect(errors('invokedProjectFunctions.ts')).toEqual([]);
    const table: [string, unknown][] = [
      ['Called', ['1', 'todo 1']],
      ['Applied', ['1', 'todo 1']],
      ['AppliedConst', ['1', 'todo 1']],
      ['Reflected', ['1', 'todo 1']],
      ['OwnThis', ['1', '2: todo 1']],
      ['BoundAndCalled', ['1', 'todo 1']],
      ['BoundEmpty', ['1', 'todo 1']],
      ['BoundConst', ['1', 'todo 1']],
      ['BoundThenGiven', ['1', '2', ['todo 1', true]]],
      // What a call of what .bind() made returns: the bound arguments come first; each function a value may be.
      ['BoundResult', ['1', 'todo 1', false]],
      ['BoundResultOfSeveral', ['1', 'todo 1']],
    ];
    expect(table.map(([fn]) => fn).sort()).toEqual(exported('invokedProjectFunctions.ts').sort());
    for (const [fn, value] of table)
      expect([fn, (await run('invokedProjectFunctions.ts', fn)).value]).toEqual([fn, value]);
    expect((await run('invokedProjectFunctions.ts', 'BoundResultOfSeveral', true)).value).toEqual(['1', 'user 1']);
    // A list whose items cannot be seen, schema data as `this` (and its read in readThis), what .bind() returns handed on.
    // (And what .bind() made of a function with a `this` parameter returns, read: 42:20. A list pushed to before .apply()
    // is not taken from its literal: 54:25.)
    expect(errors('invokedProjectFunctionsErrors.ts')).toEqual([
      '10:10 TACTIQL1001',
      '42:20 TACTIQL1001',
      '16:10 TACTIQL1055',
      '21:34 TACTIQL1055',
      '26:34 TACTIQL1055',
      '31:16 TACTIQL1055',
      '54:25 TACTIQL1055',
    ]);
    // What .bind() made, run (42): call the function by its name (was the fallback, "Receive the data as a parameter").
    expect(
      failures(compile('invokedProjectFunctionsErrors.ts').diagnostics).find((diagnostic) => diagnostic.line === 42)!
        .recipe,
    ).toBe('call-it-by-name');
  });

  it('counts what a ring writes when it hands a deeper object each round, to any depth', async () => {
    // Was (31e97fe3): each compiled with $n, silently. What a ring writes one step down (`walkB(box.child)` in `walkA`)
    // was the assumption made for a function in progress, which the write rule does not count; entered at its head,
    // the ring's summary named one step more and missed the next. Now a ring's summary is made in rounds until a round
    // finds no more, and four steps down it writes anything (a ring of two ways down ran out of memory at 12 functions).
    expect(errors('fieldWritesRingDeep.ts')).toEqual(
      ['23:3', '29:3', '35:3', '50:3', '55:3', '60:3', '78:3', '95:3'].map((at) => `${at} TACTIQL1004`),
    );
    expect(exported('fieldWritesRingDeep.ts')).toHaveLength(8);
    // A ring that reads only, or writes under another property than the one read: the value sent is the one read.
    const box = () => ({ n: 1, child: { n: 2 }, other: { n: 3, other: { n: 4 } } });
    for (const name of exported('fieldWritesRingDeepFine.ts')) {
      const { sent } = await run('fieldWritesRingDeepFine.ts', name, box());
      expect([name, sent]).toEqual([
        name,
        [{ operation: `fieldWritesRingDeepFine_${name}Query`, variables: { n: 2 } }],
      ]);
    }
  });

  it('takes a call to throw when what it runs throws however deep, or in a ring of functions that call each other', () => {
    // Was (stack/trio13): DeepBefore and Answer compiled, hoisting `1n / d` past the call. A call five functions down was
    // taken not to throw past four; Answer's `request(n, d)`, reached while RingBefore's walk was still in `request`, was
    // taken not to throw and kept so. Now each function's code is walked once, and a ring gets its answer when its walk ends.
    expect(errors('throwingRings.ts')).toEqual(['28:35 TACTIQL1015', '41:33 TACTIQL1015', '51:34 TACTIQL1015']);
    // A ring that throws nowhere: the value is a variable of the query, as before.
    const quiet = compile('throwingRings.ts').operations.find(
      (operation) => operation.name === 'throwingRings_QuietRingBeforeQuery',
    );
    expect(quiet?.document).toContain('$limit');
  });

  it('takes a callback a project function runs with an object the caller passed to write that object', async () => {
    // Was: each compiled with $n hoisted, and the development check threw at the read. What the callback writes under its
    // parameter landed on an object the caller cannot name. Now the helper's body says which of its parameters reach which
    // of the callback's (called by name, through a property, with .call, handed on, for each element of a list it got).
    // RingHead and RingMember: handed around a ring of helpers first, entered at either.
    expect(errors('callbackParamWrites.ts')).toEqual(
      ['38:3', '46:3', '52:3', '60:3', '66:3', '72:3', '78:3', '84:3', '90:3', '104:3', '109:3'].map(
        (at) => `${at} TACTIQL1004`,
      ),
    );
    // An object the helper makes, another argument, another name: the value sent is the one read.
    for (const name of ['LocalObject', 'OtherObject', 'OtherName']) {
      const p = { n: 2, child: undefined, items: [] };
      const { sent } = await run('callbackParamWritesFine.ts', name, p, { n: 3, child: undefined, items: [] });
      expect([name, sent]).toEqual([
        name,
        [{ operation: `callbackParamWritesFine_${name}Query`, variables: { n: 2 } }],
      ]);
    }
    // The callbacks of callbacksCaught.ts that a helper runs with the object (moved, unchanged): each is TACTIQL1004 now.
    expect(errors('callbacksRunErrors.ts')).toEqual(
      ['41:66', '43:68', '45:67', '47:72', '49:66', '51:113', '53:68', '57:3', '63:3', '69:3', '75:3', '81:3'].map(
        (at) => `${at} TACTIQL1004`,
      ),
    );
  });

  it('takes the neighbours of a callback a helper runs to write what they write: in a loop, with a method, by a method, returned, bound, handed on, async, in a generator', async () => {
    // Was: ForEachInside, ReturnedThenRun, BoundThenRun, BoundToHelper and StoredThenRun compiled with $n hoisted (the
    // others: since the callback's parameter was followed, da182bdd). ForEachInside: a write under a parameter's element was
    // named `[*]`, which no read's place matched (a write of `box.items[*].n` by `bumpAll(p)` alone too); ReturnedThenRun:
    // `const run = pass(f)` called no function the checker names; bound: `bind` was not followed; StoredThenRun: `emit`
    // runs an element of a list, a function the compiler cannot follow, which was taken to write nothing.
    expect(errors('callbackNeighbours.ts')).toEqual(
      [
        '20:43',
        '27:3',
        '32:3',
        '37:3',
        '54:3',
        '60:3',
        '71:3',
        '82:3',
        '87:3',
        '94:3',
        '104:9',
        '112:3',
        '128:19',
        '144:3',
      ].map((at) => `${at} TACTIQL1004`),
    );
    expect(exported('callbackNeighbours.ts')).toHaveLength(14);
    // The review's bound functions (reviewCaught.ts, moved): TACTIQL1004 now too.
    expect(errors('boundWriteErrors.ts')).toEqual(['17:3 TACTIQL1004', '24:3 TACTIQL1004']);
    // Not a write of what is read: the value sent is the one read.
    const box = () => ({ n: 2, items: [{ n: 2, items: [] }] });
    for (const name of exported('callbackNeighboursFine.ts')) {
      const { sent } = await run('callbackNeighboursFine.ts', name, box(), box());
      expect([name, sent]).toEqual([name, [{ operation: `callbackNeighboursFine_${name}Query`, variables: { n: 2 } }]]);
    }
    // Run by a library's helper, or by a helper a parameter holds (typed any here): it compiles, and the development
    // check throws at the read. A guard such a write may change is widened.
    const stale = /the value changed after that/;
    const helper = <T>(value: T, done: (value: T) => void) => done(value);
    for (const name of exported('callbackNeighboursCaught.ts')) {
      await expect(
        run('callbackNeighboursCaught.ts', name, { n: 1 }, helper).then(() => name),
        name,
      ).rejects.toThrow(stale);
    }
  });

  it('compiles ordinary component code that writes other objects than the one read, after the read, or on a way out before it', async () => {
    // The review's false rejections, its snippets that compiled already, and more of the
    // same kind. Each runs with the development check on, which compares every argument at
    // the read with the value sent: none differs.
    const box = () => ({ n: 1 });
    const args: Record<string, unknown[]> = {
      DOMCanvas: [{ width: 2 }],
      DOMPreexisting: [{ width: 2 }],
      NamedRef: [{ current: 2 }],
      SyntheticEvent: [{ value: 2, input: { value: '' } }],
      ImmerDraft: [{ name: 'a' }],
      ClassMethod: [{ count: 2 }],
      CanvasFactory: [{ width: 2 }],
      SortedCopy: [{ items: [3, 1] }],
      ArrayMapNamed: [{ item: { name: 'a' }, labels: ['x'] }],
      ArrayFromMapped: [{ item: { name: 'a' }, labels: ['x'] }],
      AssignedNestedLiteral: [{ options: { value: 2 } }],
      UnreachableOtherBranch: [{ value: 2, show: true }],
      WriteAfterRead: [{ count: 2 }],
      StoreDraft: [{ name: 'a' }],
      StyleLiteral: [{ width: 2 }],
      ActionObject: [{ value: 2 }],
      ClassLocal: [{ count: 2 }],
      InlineChildCallback: [{ value: 2 }],
      LocalAccumulator: [{ count: 2 }],
      LocalConcat: [{ items: [1, 2] }],
      MapLocal: [{ size: 2 }],
      SetLocal: [{ size: 2 }],
      CanvasContext: [{ width: 2, height: 1, canvas: { width: 0, height: 0 } }],
      RefHoldsObject: [{ value: 2 }],
      FocusRef: [{ current: 2, input: null }],
      LocalEvent: [{ detail: 2 }],
      FormValues: [{ name: ' a ', limit: 2 }],
      FormErrors: [{ values: { name: '' }, limit: 2 }],
      LoopAccumulator: [{ items: [{ count: 1 }], count: 2 }],
      SlicedThenTruncated: [{ items: [3, 1, 2] }],
      GroupsBuilt: [{ todos: [{ done: true }], limit: 2 }],
      InstanceSetter: [{ size: 2 }],
      MapCache: [{ size: 2 }],
      ClonedDraft: [{ todo: { text: 'a' } }],
      JsonDraft: [{ todo: { text: 'a' } }],
      ClampedOptions: [{ limit: 2 }],
      DestructuredIntoLocal: [{ first: 2 }],
      RowsBuilt: [{ items: ['ab'] }],
      Reducer: [{ count: 2 }],
      HelperOnLocal: [{ count: 2 }],
      HandlerOnLocal: [{ value: 2 }],
      LoopOverCopies: [{ items: [box()], n: 2 }],
      EarlyExit: [{ count: 2, ready: true }],
      AssignedCopy: [{ limit: 2 }],
      InstanceAccumulates: [{ total: 2 }],
      StyleSpread: [{ style: { width: 2 } }],
      CellsBuilt: [{ length: 2 }],
      OtherParameter: [{ n: 2 }, box()],
      ElementsOfCopy: [{ items: [{ n: 2 }] }],
    };
    expect(exported('ordinary.ts')).toEqual(Object.keys(args));
    documents('ordinary.ts');
    // What a browser and React would give the code.
    const globals = globalThis as Record<string, unknown>;
    globals.document = { createElement: () => ({ width: 0 }), body: { appendChild() {} } };
    globals.useRef = (current: unknown) => ({ current });
    try {
      for (const [name, values] of Object.entries(args)) {
        const { sent } = await run('ordinary.ts', name, ...values);
        // Each sends the value the source reads (the check above would have thrown otherwise).
        expect([name, sent.length]).toEqual([name, 1]);
      }
      expect((await run('ordinary.ts', 'UnreachableOtherBranch', { value: 2, show: false })).value).toBeNull();
    } finally {
      delete globals.document;
      delete globals.useRef;
    }
  });

  it('compiles what only a write the compiler does not follow could make stale, and the development check throws at the read', async () => {
    const stale =
      /is read from the data of \w+ with limit = .*, but \w+ was started with \$\w+ = .* for it: the value changed after that/;
    const box = () => ({ n: 1 });
    const boxes = () => [{ n: 1 }, { n: 2 }];
    const shared = () => {
      const one = box();
      return [one, one];
    };
    // Each module, the arguments of its functions, and those that need others.
    const modules: [string, () => unknown[], Record<string, () => unknown[]>][] = [
      [
        'fieldWritesCaught.ts',
        () => [box()],
        {
          OtherArgument: shared,
          OtherObject: shared,
          ...Object.fromEntries(
            exported('fieldWritesCaught.ts')
              .filter((name) => name.startsWith('Alias'))
              .map((name) => [name, () => [boxes()]]),
          ),
        },
      ],
      [
        'builtinAliasesCaught.ts',
        () => [{ items: boxes() }],
        Object.fromEntries(
          ['EntriesLoop', 'EntriesIndexed', 'ValuesLoop', 'ValuesIndexed'].map((name) => [
            name,
            () => [{ item: box() }],
          ]),
        ),
      ],
      ['aliasWritesCaught.ts', () => [box(), false], {}],
      ['callbacksCaught.ts', () => [box()], { ProjectEach: () => [boxes()], PassedOn: () => [boxes()] }],
      [
        'reviewCaught.ts',
        () => [box()],
        {
          BoundArrayMethod: () => [[1]],
          ArrayPrototypeCall: () => [[1]],
        },
      ],
    ];
    // Not stale after all: the callback `then` is given runs after the read.
    const fine = ['PromiseThen'];
    let caught = 0;
    for (const [name, standard, special] of modules) {
      documents(name);
      for (const fn of exported(name)) {
        const args = (special[fn] ?? standard)();
        if (fine.includes(fn)) {
          const { sent } = await run(name, fn, ...args);
          expect([fn, sent.length]).toEqual([fn, 1]);
          continue;
        }
        await expect(
          run(name, fn, ...args).then(() => fn),
          fn,
        ).rejects.toThrow(stale);
        caught++;
      }
    }
    // callbacksCaught.ts had 16: the 12 whose callback a helper runs with the object are TACTIQL1004 now (callbacksRunErrors.ts).
    // reviewCaught.ts had 21: Bind and CrossModuleBind are TACTIQL1004 now (boundWriteErrors.ts).
    expect(caught).toBe(29 - fine.length + 10 + 4 + 4 + 19);
  });

  it('catches at the read a write to what a computed signal out of sight is computed from', async () => {
    // In sight, the write is TACTIQL1004 (signals/signalErrors.tsx); out of sight it compiles.
    expect(failures(compile('computedSignals.ts').diagnostics)).toEqual([]);
    const base = signal(1);
    const total = {
      get value() {
        return base.value + 2;
      },
      peek() {
        return base.value + 2;
      },
    };
    await expect(run('computedSignals.ts', 'HiddenComputed', base, total)).rejects.toThrow(
      /the value changed after that/,
    );
    const fine = await run('computedSignals.ts', 'HiddenComputedFine', signal(1), {
      get value() {
        return 2;
      },
      peek: () => 2,
    });
    expect(fine.value).toBe(2);
    expect(fine.sent).toEqual([{ operation: 'computedSignals_HiddenComputedFineQuery', variables: { total: 2 } }]);
  });

  it("rejects a write of a list's length or elements when the other is read", async () => {
    const source = readFileSync(file('lengthWriteErrors.ts'), 'utf8').split('\n');
    const reads = source.flatMap((line, index) => {
      const at = line.indexOf('q.todos({ limit: ');
      return at < 0 ? [] : [`${index + 1}:${at + 'q.todos({ limit: '.length + 1} TACTIQL1004`];
    });
    expect(reads).toHaveLength(exported('lengthWriteErrors.ts').length);
    expect(staleReads('lengthWriteErrors.ts')).toEqual(reads);
  });

  it('widens a guard any write may change, so the field is there whatever the guard is at the read', async () => {
    const operations = documents('guardWrites.ts');
    for (const document of Object.values(operations)) expect(document).not.toContain('@include');
    expect((await run('guardWrites.ts', 'GuardAfterLength', [1, 2])).value).toBe(1);
    expect((await run('guardWrites.ts', 'GuardAfterExtend', [1])).value).toBe(1);
    const p = { show: false };
    expect((await run('guardWrites.ts', 'GuardThroughOther', p, p)).value).toBe('todo 1');
  });

  it('accepts a write no path leads from to the read of an argument: another branch, a finally that returns, a break past it, another element, a handler not run', async () => {
    const rows = () => ({ rows: [{ limit: 1 }, { limit: 2 }, { limit: 3 }] });
    expect((await run('pathWrites.ts', 'EarlyReturnFinally', { limit: 2, disabled: false })).value).toBe(2);
    expect((await run('pathWrites.ts', 'EarlyReturnFinally', { limit: 2, disabled: true })).value).toBe(0);
    expect((await run('pathWrites.ts', 'ConditionalBranches', { limit: 2, hidden: false })).value).toBe(2);
    expect((await run('pathWrites.ts', 'ConditionalExpression', { limit: 2, hidden: false })).value).toBe(2);
    expect((await run('pathWrites.ts', 'OtherNumericIndex', rows(), 1)).value).toBe(1);
    expect((await run('pathWrites.ts', 'OtherProvenIndex', rows(), 2)).value).toBe(1);
    expect((await run('pathWrites.ts', 'OtherMappedEntry', rows(), 1)).value).toBe(1);
    expect((await run('pathWrites.ts', 'EventTiming', { limit: 2 }, {})).value).toBe(2);
    // An unknown index that is the one read after all: the development check says so at the read.
    await expect(run('pathWrites.ts', 'OtherNumericIndex', rows(), 0)).resolves.toBeDefined();
    await expect(run('pathWrites.ts', 'OtherMappedEntry', rows(), 0)).resolves.toBeDefined();
    // Where a path does lead from the write to the read, it is still an error.
    // A `break` that leaves what the read is in, from a block, a switch or a loop the read is in, and on.
    expect((await run('pathWrites.ts', 'LabelBreak', { limit: 2 }, true)).value).toBe(0);
    expect((await run('pathWrites.ts', 'LabelBreak', { limit: 2 }, false)).value).toBe(2);
    expect((await run('pathWrites.ts', 'SwitchBreak', { limit: 2 }, 'a')).value).toBe(0);
    expect((await run('pathWrites.ts', 'SwitchBreak', { limit: 2 }, 'b')).value).toBe(2);
    expect((await run('pathWrites.ts', 'LoopBreak', { limit: 2 }, 3)).value).toBe(2);
    expect((await run('pathWrites.ts', 'DoWhileBreak', { limit: 2 }, false)).value).toBe(2);
    expect((await run('pathWrites.ts', 'SwitchBreakReturn', { limit: 2 }, 'b')).value).toBe(2);
    // Where a path does lead from the write to the read, it is still an error: falling
    // through, a loop around what is left, `continue`, a `finally` that reads, a block left to the read.
    expect(staleReads('pathWriteErrors.ts')).toEqual([
      '14:27 TACTIQL1004',
      '21:29 TACTIQL1004',
      '29:27 TACTIQL1004',
      '38:27 TACTIQL1004',
      '47:31 TACTIQL1004',
      '56:31 TACTIQL1004',
      '74:35 TACTIQL1004',
      '88:31 TACTIQL1004',
      '97:46 TACTIQL1004',
      '111:46 TACTIQL1004',
      '129:32 TACTIQL1004',
      '144:27 TACTIQL1004',
    ]);
  });

  it('widens a guard a call it cannot see into may change, unless the guard reads locals that never escaped', async () => {
    const operations = documents('guardCalls.ts');
    for (const name of exported('guardCalls.ts').filter((name) => name !== 'GuardLocal' && name.startsWith('Guard')))
      expect(operations[`guardCalls_${name}Query`], name).not.toContain('@include');
    expect((await run('guardCalls.ts', 'GuardBound', { on: false })).value).toBe('user 0');
    expect(
      (
        await run('guardCalls.ts', 'GuardHeld', {
          on: false,
          enable(this: { on: boolean }) {
            this.on = true;
          },
        })
      ).value,
    ).toBe('user 0');
    expect(
      (
        await run('guardCalls.ts', 'GuardMade', { on: false }, (o: { on: boolean }) => () => {
          o.on = true;
        })
      ).value,
    ).toBe('user 0');
    // A callback out of sight run by a helper the compiler follows; an object on the way to the guard held elsewhere.
    for (const name of [
      'GuardThroughHelper',
      'GuardNestedAlias',
      'GuardConstructor',
      'GuardGetter',
      'GuardIterated',
      'GuardGetterRuns',
      'GuardSpread',
    ]) {
      const p = { on: false };
      expect([
        name,
        (
          await run('guardCalls.ts', name, p, () => {
            p.on = true;
          })
        ).value,
      ]).toEqual([name, 'user 0']);
    }
    // However the call or the object is written.
    const list: { on: boolean }[] = [];
    expect(
      (
        await run('guardCalls.ts', 'GuardStored', list, () => {
          list[0]!.on = true;
        })
      ).value,
    ).toBe('user 0');
    const p = { on: false };
    expect(
      (
        await run(
          'guardCalls.ts',
          'GuardClassHeld',
          p,
          class {
            constructor() {
              p.on = true;
            }
          },
        )
      ).value,
    ).toBe('user 0');
    const items = [{ on: false }];
    expect(
      (
        await run('guardCalls.ts', 'GuardEach', items, () => {
          items[0]!.on = true;
        })
      ).value,
    ).toBe('user 0');
    const tagged = { on: false };
    expect(
      (
        await run('guardCalls.ts', 'GuardTagged', tagged, () => {
          tagged.on = true;
          return '';
        })
      ).value,
    ).toBe('user 0');
    for (const name of ['GuardOptionalCall', 'GuardInvoked']) {
      expect([
        name,
        (
          await run('guardCalls.ts', name, {
            on: false,
            enable(this: { on: boolean }) {
              this.on = true;
            },
          })
        ).value,
      ]).toEqual([name, 'user 0']);
    }
    expect((await run('guardCalls.ts', 'GuardClosure', () => {})).value).toBe('user 0');
    // A library's hook, a declared class: widened. Built-ins, helpers that call nothing out of sight, and JSX keep the guard.
    for (const [name, document] of Object.entries(documents('guardCallsDeclared.tsx'))) {
      if (name.includes('_Wide')) expect(document, name).not.toContain('@include');
      else expect(document, name).toContain('@include');
    }
    // Nothing but the function that starts the query holds `o`: the guard stays, and is sent.
    expect(operations.guardCalls_GuardLocalQuery).toContain('@include');
    const local = await run('guardCalls.ts', 'GuardLocal', { on: false }, () => {});
    expect(local.value).toBeNull();
    expect(Object.values(local.sent[0]!.variables!)).toEqual([false]);
  });

  it('keeps a guard nothing between the start and the read can change: a handler, a callback a constructor in sight runs, a library call a helper hands another object', () => {
    for (const [name, document] of Object.entries(documents('guardNeedless.tsx'))) {
      if (name.includes('_Wide')) expect(document, name).not.toContain('@include');
      else expect(document, name).toContain('@include');
    }
  });

  it('widens a guard that code run without a call written may change: coercion, built-ins that iterate, await of a thenable, instanceof', async () => {
    const operations = documents('guardImplicit.ts');
    for (const name of exported('guardImplicit.ts')) {
      const document = operations[`guardImplicit_${name}Query`];
      if (name.startsWith('Wide')) expect(document, name).not.toContain('@include');
      else expect(document, name).toContain('@include');
    }
    // Each runs code that sets the guard after the query started: the field is there.
    const flip = (p: { on: boolean }) => () => {
      p.on = true;
      return 1;
    };
    const coerced = (p: { on: boolean }) => ({ valueOf: flip(p), toString: () => String(flip(p)()) });
    const iterated = function* (p: { on: boolean }) {
      p.on = true;
      yield 1;
    };
    const cases: [string, (p: { on: boolean }) => unknown[]][] = [
      ['WideUnary', (p) => [coerced(p)]],
      ['WideTemplate', (p) => [coerced(p)]],
      ['WideLooseEquals', (p) => [coerced(p)]],
      ['WidePlus', (p) => [coerced(p)]],
      ['WideCompare', (p) => [coerced(p)]],
      ['WideKey', (p) => [coerced(p)]],
      ['WideStringCall', (p) => [coerced(p)]],
      ['WideJson', (p) => [{ toJSON: () => String(flip(p)()) }]],
      ['WideArrayFrom', (p) => [iterated(p)]],
      ['WideNewSet', (p) => [iterated(p)]],
      [
        'WideNewMap',
        (p) => [
          (function* () {
            p.on = true;
            yield [1, 1];
          })(),
        ],
      ],
      ['WideDestructured', (p) => [iterated(p)]],
      ['WideSpreadCall', (p) => [iterated(p)]],
      [
        'WideFromEntries',
        (p) => [
          (function* () {
            p.on = true;
            yield ['a', 1];
          })(),
        ],
      ],
      ['WidePromiseAll', (p) => [iterated(p)]],
      [
        'WideForAwait',
        (p) => [
          (async function* () {
            p.on = true;
            yield 1;
          })(),
        ],
      ],
      ['WideAwaitThenable', (p) => [{ then: (resolve: (n: number) => void) => resolve(flip(p)()) }]],
      [
        'WideInstanceof',
        (p) => [{}, Object.defineProperty(class {}, Symbol.hasInstance, { value: () => flip(p)() === 0 })],
      ],
      ['WideYieldStar', (p) => [iterated(p)]],
      ['WideHasInstance', () => []],
    ];
    for (const [name, args] of cases) {
      const p = { on: false };
      expect([name, (await run('guardImplicit.ts', name, p, ...args(p))).value]).toEqual([name, 'user 0']);
    }
    // What runs is the language's own: the guard is sent, and holds.
    expect((await run('guardImplicit.ts', 'KeepPrimitives', { on: false, n: 1, s: 'a', list: [1] })).value).toBeNull();
    expect((await run('guardImplicit.ts', 'KeepAwaitPromise', { on: false }, Promise.resolve(1))).value).toBeNull();
  });

  it("takes a library type the project adds members to (`declare global { interface Map<K, V> { ... } }`) as the library's", async () => {
    // Was: an interface the project adds counted as code of the project's. KeepAugmented's guard was dropped (each of its
    // statements alone did it), QuietAugmented's value was refused (TACTIQL1015), and a read through a Set or Map of todos
    // could not be traced (TACTIQL1001). The augmentation is global, so every fixture of this project compiles with it too.
    expect(errors('libraryAugmented.ts')).toEqual([]);
    const operations = documents('libraryAugmented.ts');
    expect(operations.libraryAugmented_KeepAugmentedQuery).toContain('@include');
    expect(operations.libraryAugmented_SetOfTodosQuery).toMatch(/\btext\b/);
    expect(operations.libraryAugmented_MapOfTodosQuery).toMatch(/\bdone\b/);
    const p = { on: false, list: [1], at: new Date(0), failure: new Error('failed'), iterator: [1].values() };
    expect((await run('libraryAugmented.ts', 'KeepAugmented', p)).value).toBeNull();
    const quiet = (divisor: bigint) =>
      run('libraryAugmented.ts', 'QuietAugmented', [1], new Set([2]), new Map([['k', 3]]), divisor);
    expect((await quiet(1n)).value).toEqual([2, 1]);
    await expect(quiet(0n)).rejects.toThrow(RangeError);
    expect((await run('libraryAugmented.ts', 'SetOfTodos')).value).toBe('todo 1');
    expect((await run('libraryAugmented.ts', 'MapOfTodos')).value).toBe(false);
  });

  it('reports a member the project adds to a library type, read or called on schema data, as code it cannot see (TACTIQL1007)', () => {
    // Was: `todos.eachItem((todo) => todo.text)` and `todos.firstItem?.text` selected nothing and said nothing (a patched
    // prototype's code reads the data); `new Set(todos).anyItem()` was TACTIQL1001 as a method of a project type. One
    // diagnostic each, at the access, also on a list field read as a property and on a copy (`Array`, not `ReadonlyArray`).
    const source = readFileSync(file('libraryAugmentedErrors.ts'), 'utf8').split('\n');
    const written = [
      'todos.eachItem(',
      'todos.firstItem?',
      'new Set(todos).anyItem(',
      'todos.countDone(',
      '[...todos].lastItem(',
      'query.todos.firstItem?',
    ];
    const accesses = written.map((text) => {
      const index = source.findIndex((line) => line.includes(` ${text}`));
      return `${index + 1}:${source[index]!.indexOf(` ${text}`) + 2} TACTIQL1007`;
    });
    expect(errors('libraryAugmentedErrors.ts').sort()).toEqual(accesses.sort());
    for (const diagnostic of compile('libraryAugmentedErrors.ts').diagnostics) {
      expect(diagnostic.message).toMatch(/is a member the project adds to (ReadonlyArray|Array|Set) with an interface/);
      expect(diagnostic.recipe).toBe('function-not-added-member');
    }
  });
}
