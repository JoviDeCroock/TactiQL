/** Writes after the query started: which make an argument stale, through every other name of an object. Run by `soundness.test.ts`. */
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { Compiler, callsOnLine, resolveConfig, untypedReadsOnLine, why } from '../../src/index.ts';
import { file, projectOf } from './projects.ts';
import type { Suite } from './suite.ts';

export function writes(suite: Suite): void {
  const { backend, compile, compilerOf, documents, errors, failures, run, staleReads } = suite;

  it('compiles the sound programs of the last review: unawaited async writes, callback keys and getters, helpers, index signatures', async () => {
    const p = { n: 1 };
    // The async function writes after the read, when the caller awaits.
    expect((await run('reviewAccepted.ts', 'Unawaited', p)).value).toEqual([1, 2]);
    for (const fn of ['ComputedKey', 'ComputedKeyOverride', 'GetterAlias', 'GetterMethod', 'Returned']) {
      expect([fn, (await run('reviewAccepted.ts', fn)).value]).toEqual([fn, 'todo 1']);
    }
    expect((await run('reviewAccepted.ts', 'IndexSignature', 'item')).value).toBe('todo 1');
    expect((await run('reviewAccepted.ts', 'IndexSignatureMixed', 'item')).value).toBe('todo 1');
    expect((await run('reviewAccepted.ts', 'IndexSignatureMixed', 'other')).value).toBe('other');
    expect((await run('reviewAccepted.ts', 'Asserted', 2)).value).toEqual([2, 2]);
  });

  it("keeps a feed's elements through a hook's return, and an object it returns, as in the component", async () => {
    // {flat, flatMap, map, filter, slice, at, spread} x {in the component, returned, in an object}.
    expect(Object.keys(documents('pagesHooks.ts'))).toHaveLength(8);
    expect(documents('pagesHooksSource.ts')).toEqual({
      pagesHooksSource_useFeedPagesQuery: expect.stringContaining(
        'todos_fc46b7e2: todos(limit: 2, offset: $offset) {\n    __typename\n    id\n    text\n  }',
      ),
    });
    expect(compilerOf('pagesHooks.ts').check([file('pagesHooks.ts')]).diagnostics).toEqual([]);
  });

  it("why on a read of another module's value typed any says nothing of this module's TACTIQL1160 at the same offset", () => {
    const name = 'untypedForeign.ts';
    // Line 1's own `any`, which schema data is handed to, at the offset of untypedForeignShared.ts's `sharedTodoText: any`.
    expect(
      failures(compile(name).diagnostics).map(
        (diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code}`,
      ),
    ).toEqual(['1:30 TACTIQL1160']);
    expect(untypedReadsOnLine(compilerOf(name), file(name), 1).map((read) => [read.text, read.code, read.at])).toEqual([
      ['todo.text', 'TACTIQL1160', { line: 1, column: 30 }],
    ]);
    // Line 10 reads the other module's value: its declaration's positions are that file's, and no diagnostic here is about it.
    expect(untypedReadsOnLine(compilerOf(name), file(name), 10)).toEqual([]);
  });

  it('says where the compiler loses data it cannot trace, in the module that loses it', async () => {
    const diagnostics = compile('lossErrors.ts').diagnostics.filter((diagnostic) => diagnostic.code === 'TACTIQL1001');
    expect(diagnostics.map((diagnostic) => `${diagnostic.line}:${diagnostic.column}`)).toEqual(['11:10', '26:10']);
    const [library, hook] = diagnostics;
    expect(library!.message).toContain(
      '"sortBy(todos, \'text\')" at lossErrors.ts:10 is where the compiler loses it: "sortBy" is code the compiler does not see into',
    );
    expect(library!.related).toEqual([expect.objectContaining({ line: 10, column: 18 })]);
    expect(library!.help).toContain('Read the fields where the data is still traced and hand "sortBy" those values');
    // Inside the hook another module's caller reads from.
    expect(hook!.message).toContain('"rank(todos)" at lossSource.ts:8 is where the compiler loses it');
    expect(hook!.related).toEqual([expect.objectContaining({ file: file('lossSource.ts'), line: 8 })]);
    // `why` on the read names the same place, and on a line of calls says what each does.
    expect(why(compilerOf('lossErrors.ts'), file('lossErrors.ts'), 26, 21)!.untraced!.lost).toEqual({
      file: file('lossSource.ts'),
      text: 'rank(todos)',
      line: 8,
      column: 20,
    });
    expect(
      callsOnLine(compilerOf('lossErrors.ts'), file('lossErrors.ts'), 10)!.map((call) => [
        call.text,
        call.kind,
        call.traced,
      ]),
    ).toEqual([["sortBy(todos, 'text')", 'library', false]]);
    expect(
      callsOnLine(compilerOf('pagesHooksSource.ts'), file('pagesHooksSource.ts'), 21)!.map((call) => [
        call.text,
        call.kind,
        call.traced,
      ]),
    ).toEqual([
      ['.flatMap((page) => page.slice(0, 3))', 'array', true],
      ['.slice(0, 3)', 'array', true],
    ]);
    // `why` looks through every module of the fixture app for the operations that read a fragment.
  });

  it('rejects the stale arguments of an earlier review whose write it sees', async () => {
    // Before the static fixes these compiled and threw at the read in development
    // (the commit adding the check runs them so); now each is an error.
    const source = readFileSync(file('staleReproducers.ts'), 'utf8').split('\n');
    const reads = source.flatMap((line, index) =>
      line.includes('return q.todos(') ? [`${index + 1}:27 TACTIQL1004`] : [],
    );
    expect(reads).toHaveLength(4);
    expect(staleReads('staleReproducers.ts')).toEqual(reads);
  });

  it('sees writes through what built-ins return of what they were given, and not through what they make anew', async () => {
    const source = readFileSync(file('builtinAliasesErrors.ts'), 'utf8').split('\n');
    // Each function, by name, and the line of its read.
    const reads = source.flatMap((line, index) => {
      const at = line.indexOf('q.todos({ limit: ');
      return at < 0 ? [] : [`${index + 1}:${at + 'q.todos({ limit: '.length + 1} TACTIQL1004`];
    });
    const functions = source
      .filter((line) => line.startsWith('export function'))
      .map((line) => /function (\w+)/.exec(line)![1]);
    expect(functions).toEqual(['AssignReturned', 'AssignAlias', 'SealReturned', 'AtAlias']);
    expect(reads).toHaveLength(functions.length);
    expect(staleReads('builtinAliasesErrors.ts')).toEqual(reads);
    const items = () => ({ items: [{ n: 1 }, { n: 2 }] });
    expect((await run('builtinAliases.ts', 'OwnSlot', items())).value).toEqual([1, 5]);
    expect((await run('builtinAliases.ts', 'OwnPair', { item: { n: 2 } })).value).toEqual([2, 5]);
    expect((await run('builtinAliases.ts', 'ReadOnly', { item: { n: 2 } })).value).toEqual([2, 6]);
  });

  it('sees writes along every syntactic axis: dotted or bracket, object or array pattern, direct, alias or returned, call or new, sync or async', async () => {
    const source = readFileSync(file('writeAxesErrors.ts'), 'utf8').split('\n');
    const reads = source.flatMap((line, index) => {
      const at = line.indexOf('q.todos({ limit: ');
      return at < 0 ? [] : [`${index + 1}:${at + 'q.todos({ limit: '.length + 1} TACTIQL1004`];
    });
    expect(reads).toHaveLength(18);
    expect(staleReads('writeAxesErrors.ts')).toEqual(reads);
    const p = () => ({ n: 1 });
    for (const [fn, limit] of [
      ['NewBefore', 2],
      ['AwaitedBefore', 2],
      ['AsyncBeforeAwait', 2],
      ['CallbackBefore', 2],
      ['CallbackOverridden', 1],
    ] as const) {
      expect([fn, (await run('writeAxes.ts', fn, p())).sent[0]!.variables]).toEqual([fn, { n: limit }]);
    }
  });

  it('does not hoist values that are changed after the operation starts', async () => {
    expect(staleReads('writeErrors.ts')).toEqual([
      '8:27 TACTIQL1004',
      '14:27 TACTIQL1004',
      '20:27 TACTIQL1004',
      '26:27 TACTIQL1004',
      '32:39 TACTIQL1009',
      '36:128 TACTIQL1009',
      // Changed by a call: Object.assign, a function that writes to its parameter
      // (directly or through another), an array method, defineProperty, Reflect.set.
      '53:27 TACTIQL1004',
      '59:27 TACTIQL1004',
      '65:27 TACTIQL1004',
      '71:27 TACTIQL1004',
      '77:27 TACTIQL1004',
      '83:27 TACTIQL1004',
      // Changed through a destructured binding, an alias, and an imported object.
      '91:27 TACTIQL1004',
      '98:27 TACTIQL1004',
      '105:27 TACTIQL1004',
      // A member of a local object made with a prop: changed directly, replaced whole, and through another name.
      '115:27 TACTIQL1004',
      '122:27 TACTIQL1004',
      '130:27 TACTIQL1004',
      // The required argument then has no value, which is not repeated as an invalid document (TACTIQL2003).
    ]);
    const diagnostics = compile('writeErrors.ts').diagnostics;
    expect(diagnostics[0]!.message).toContain('`p.limit++` at line 7 changes "p.limit" after that (it writes "limit")');
    // The error is at the write, and the argument it makes stale is related.
    expect([diagnostics[0]!.line, diagnostics[0]!.column]).toEqual([7, 3]);
    expect(readFileSync(file('writeErrors.ts'), 'utf8').slice(diagnostics[0]!.start, diagnostics[0]!.end)).toBe(
      'p.limit++',
    );
    expect(diagnostics[0]!.related).toEqual([
      expect.objectContaining({ line: 8, column: 27, message: 'the argument "p.limit" it makes stale' }),
    ]);
    expect(diagnostics[3]!.message).toContain('"count" is a `let` its module can change at any time');
    expect(diagnostics[7]!.message).toContain(
      '`bumpOne(p)` at line 58 (it runs `o.n++` at writeErrors.ts:42:3) changes "p.n" after that',
    );
    expect(diagnostics[12]!.message).toContain(
      '`o.n++` at line 90 changes "p.o.n" after that (it writes "n"), so the value sent would be stale where it is read',
    );
    expect(diagnostics[14]!.message).toContain('`defaults.n++` at line 104 changes "defaults.n" after that');
    expect((await run('writes.ts', 'WrittenBefore', { limit: 1 })).sent).toEqual([
      { operation: 'soundness_writes_WrittenBeforeQuery', variables: { limit: 2 } },
    ]);
    // The guard widens: the field is fetched whatever `show` was when the query started.
    expect((await run('writes.ts', 'GuardWritten', { show: false })).value).toBe('todo 1');
    expect((await run('writes.ts', 'OtherProperty', { limit: 2, seen: 0 })).value).toBe(2);
    expect((await run('writes.ts', 'LocalOtherMember', { size: 2 })).value).toBe(3);
    // Changes before the query starts are done by then, through calls and other names too.
    expect((await run('writes.ts', 'CalledBefore', { n: 1 })).sent).toEqual([
      { operation: 'soundness_writes_CalledBeforeQuery', variables: { n: 2 } },
    ]);
    expect((await run('writes.ts', 'DestructuredBefore', { o: { n: 1 } })).sent).toEqual([
      { operation: 'soundness_writes_DestructuredBeforeQuery', variables: { n: 2 } },
    ]);
    // A binding of the same name in an inner block is another object.
    expect((await run('writes.ts', 'Shadowed', { n: 3 })).value).toBe(3);
  });

  it('sees writes through this, elements, outer bindings and rest parameters', async () => {
    expect(staleReads('unseenWriteErrors.ts')).toEqual([
      // `this` in a method (not hoisted at all), a method called on the object, and one it calls.
      '13:29 TACTIQL1004',
      '26:27 TACTIQL1004',
      '32:27 TACTIQL1004',
      // An element of the list: a callback's parameter of forEach and map, a for...of and a
      // for...in variable, a function passed by name.
      '40:27 TACTIQL1004',
      '46:27 TACTIQL1004',
      '52:27 TACTIQL1004',
      '58:27 TACTIQL1004',
      '68:27 TACTIQL1004',
      // A module-level object, in this module and another, and a captured parameter.
      '79:27 TACTIQL1004',
      '85:27 TACTIQL1004',
      '94:27 TACTIQL1004',
      // Rest parameters and spread arguments.
      '105:27 TACTIQL1004',
      '115:27 TACTIQL1004',
      '121:27 TACTIQL1004',
    ]);
    const diagnostics = compile('unseenWriteErrors.ts').diagnostics;
    expect(diagnostics[1]!.message).toContain(
      '`p.bump()` at line 25 (it runs `this.n++` at unseenWriteErrors.ts:16:5) changes "p.n" after that',
    );
    expect(diagnostics[9]!.message).toContain(
      '`bumpLimits()` at line 84 (it runs `limits.n++` at counter.ts:13:3) changes "limits.n" after that',
    );
    expect((await run('writes.ts', 'MethodBefore')).sent).toEqual([
      { operation: 'soundness_writes_MethodBeforeQuery', variables: { n: 2 } },
    ]);
    expect((await run('writes.ts', 'ForEachBefore', [{ n: 1 }])).sent).toEqual([
      { operation: 'soundness_writes_ForEachBeforeQuery', variables: { n: 2 } },
    ]);
    expect((await run('writes.ts', 'RestBefore', { n: 1 })).sent).toEqual([
      { operation: 'soundness_writes_RestBeforeQuery', variables: { n: 2 } },
    ]);
    expect((await run('writes.ts', 'OtherMember', { n: 3 })).value).toBe(3);
    // The guard widens: the field is fetched whatever the flag was when the query started.
    expect((await run('writes.ts', 'GuardByMethod')).value).toBe('todo 1');
    expect((await run('writes.ts', 'Handler', { n: 1 })).sent).toEqual([
      { operation: 'soundness_writes_HandlerQuery', variables: { n: 1 } },
    ]);
  });

  it('sees writes through every other name for an object, and only those', async () => {
    // Table: each way to reach p.o through another name (destructured, a rest or spread
    // copy, a literal holding it, an alias, a helper's result, a let) times each way to
    // change it (assigned, ++, a helper, Object.assign, inside an object passed on, a
    // spread tuple). Then lets assigned a new object only on some ways to the write.
    const source = readFileSync(file('aliasWriteErrors.ts'), 'utf8').split('\n');
    const reads = source.flatMap((line, index) => (line.includes('q.todos(') ? [`${index + 1}:27 TACTIQL1004`] : []));
    expect(reads).toHaveLength(13 * 6);
    expect(staleReads('aliasWriteErrors.ts')).toEqual(reads);
    // Writes that cannot change what the query read: they send the value the source reads.
    const p = () => ({ o: { n: 1 }, n: 1 });
    // One variable each, named after what it reads.
    const limit = async (name: string, ...args: unknown[]) =>
      Object.values((await run('aliasWrites.ts', name, ...args)).sent[0]!.variables!)[0];
    for (const name of [
      'AssignOther',
      'ReflectOther',
      'DefineOther',
      'CopyOwn',
      'CopyAssigned',
      'CopyPassed',
      'ReassignedInLoop',
    ]) {
      expect([name, await limit(name, p())]).toEqual([name, 1]);
    }
    for (const name of ['RestOwn', 'WrapperOwn']) expect([name, await limit(name, p())]).toEqual([name, 1]);
    expect(await limit('ArrayCopyPushed', [{ n: 1 }])).toBe(1);
    expect(await limit('Reassigned', p())).toBe(2);
    expect(await limit('ReassignedInBlock', p(), true)).toBe(1);
  });

  it('sees a write through another name for an object that it follows with certainty, and only on objects that are the one read', async () => {
    // Each makes another name for `p` (or its first element) the compiler follows with
    // certainty and writes `n` through it after the query starts. (Names it does not
    // follow compile, and the development check catches them: fieldWritesCaught.ts.)
    const mechanisms = ['Closure', 'ArrayPattern', 'RestMember', 'CallMethod', 'AliasSpread'];
    const source = readFileSync(file('fieldWriteErrors.ts'), 'utf8').split('\n');
    const functions = source.flatMap((line, index) => {
      const name = /^export (?:async )?function (\w+)/.exec(line)?.[1];
      const at = line.indexOf('q.todos({ limit: ');
      return name ? [{ name, read: `${index + 1}:${at + 'q.todos({ limit: '.length + 1} TACTIQL1004` }] : [];
    });
    expect(functions.map((fn) => fn.name)).toEqual(mechanisms);
    const result = compile('fieldWriteErrors.ts');
    expect(staleReads('fieldWriteErrors.ts')).toEqual(functions.map((fn) => fn.read));
    // The message names the write, and for a call what it runs.
    const message = (name: string) => result.diagnostics[mechanisms.indexOf(name)]!.message;
    expect(message('Closure')).toContain(
      '`get().n++` at line 15 changes "p.n" after that (it writes "n"), so the value sent would be stale where it is read',
    );
    expect(message('CallMethod')).toContain(
      '`bump.call(undefined, p)` at line 18 (it runs `o.n++` at fieldWriteErrors.ts:12:3) changes "p.n"',
    );
    // New objects: copies, a deep copy, a JSON round trip, what `.with()` puts at the index it replaces, a local.
    const list = () => [{ n: 1 }, { n: 2 }];
    for (const [name, arg, value] of [
      ['AliasAssignedCopy', list(), [1, 2]],
      ['AliasWithNew', list(), [1, 8]],
      ['AliasWithReplacement', list(), [1, 2]],
      ['Cloned', list(), [1, 2]],
      ['JsonRoundTrip', { n: 1 }, [1, 2]],
      ['SpreadCopy', { n: 1 }, [1, 3]],
      ['NewMembers', { n: 1 }, [1, 7]],
      ['KeptLocal', { n: 1 }, [1, 5]],
      ['MappedCopies', list(), [1, 6]],
    ] as const) {
      const { value: got, sent } = await run('fieldWrites.ts', name, arg);
      expect([name, got, Object.values(sent[0]!.variables!)]).toEqual([name, value, [1]]);
    }
  });

  it('summarizes a ring of functions that call each other and hand on a callback once per function, not per path through it', async () => {
    // 16 functions, each calling two others of the ring with the callback: 2^16 paths, of which
    // each summary used to walk every one (a feed's request -> answer -> retry closures did the same).
    const { value, sent } = await run('fieldWritesRing.ts', 'Ringed', { n: 1 });
    expect([value, Object.values(sent[0]!.variables!)]).toEqual([[1, 8], [1]]);
  });

  it("counts what a ring's function writes through the ring when its summary was made while the ring was in progress", () => {
    // Was (80792dc6): Both compiled with $n, silently. `member`'s summary made while `head` was being summarized has, for
    // what `head` writes, the assumption made for a function in progress (not counted as a write); it was used again after
    // `head` was done, in the same summary of `both`. Before 80792dc6, and now: TACTIQL1004 at both.
    expect(errors('fieldWritesRingLeak.ts')).toEqual(['25:3 TACTIQL1004', '32:3 TACTIQL1004']);
  });

  it('follows a tagged template as a call of its tag, with the strings and then each substitution (QA12 #1)', async () => {
    // Was (723c9554): a substitution handed to a tag selected nothing of what the tag reads, silently; the compiled
    // code read a field the operation did not select. Now what each function the tag may be reads is fetched.
    for (const [name, args, value] of [
      ['Tagged', [true], 'todo 1'],
      ['Tagged', [false], 'false'],
      ['Named', [], '#todo 1'],
      ['ByKey', ['text'], 'todo 1'],
      ['ByKey', ['done'], 'false'],
      ['Handed', [], ['todo 1', 'false']],
    ] as const) {
      const { value: got } = await run('taggedTemplateCalls.ts', name, ...args);
      expect([name, args, got]).toEqual([name, args, value]);
    }
    // A tag declared without code: what its type says the parameter takes.
    expect(
      compile('taggedTemplateCalls.ts').operations.find(
        (operation) => operation.name === 'taggedTemplateCalls_DeclaredQuery',
      )!.document,
    ).toMatch(/\btext\b/);
    // A tag the compiler cannot follow, handed schema data: TACTIQL1055, not nothing.
    expect(errors('taggedTemplateErrors.ts')).toEqual(['12:10 TACTIQL1055', '22:10 TACTIQL1055']);
    // A tag writes what a substitution holds: the value read after the query starts is stale.
    expect(errors('taggedTemplateWrites.ts')).toEqual(['15:8 TACTIQL1004', '25:3 TACTIQL1004']);
  });

  it('takes functions that hand each other the same object as one flat selection, not a recursive component (QA12 #10)', async () => {
    // Was (723c9554): TACTIQL2002, "Recursive components need a query per level", for first(todo) -> second(todo) ->
    // first(todo): the fragments of the two spread each other on the same object. Only a cycle through a field recurses.
    for (const [name, value] of [
      ['Bound', ['todo 1', 'false']],
      ['FromPong', 'false'],
      ['Both', ['todo 1', 'false']],
    ] as const) {
      for (const depth of [0, 1, 2]) {
        const { value: got } = await run('sameObjectRing.ts', name, depth);
        // (FromPong at depth 1 runs ping, which reads the text.)
        expect([name, depth, got]).toEqual([
          name,
          depth,
          name === 'FromPong' && depth === 1 ? 'todo 1' : name === 'Both' && depth === 1 ? ['false', 'todo 1'] : value,
        ]);
      }
    }
    // Functions that return each other's reader: followed so many calls deep, then TACTIQL1055.
    expect(errors('sameObjectRingErrors.ts')).toEqual(['19:10 TACTIQL1055']);
  });

  it('refuses schema data handed to a callee typed Function or (...args: any[]) => any, whatever else is read of it (QA12 #8)', () => {
    // Was (723c9554): with `todo.id` read before the call, nothing was reported, and what the callee reads was not
    // fetched (the compiled code threw at its read). Its type says nothing of the function that runs: TACTIQL1007.
    expect(errors('opaqueCalleeErrors.ts')).toEqual(['12:26 TACTIQL1007', '17:29 TACTIQL1007', '23:26 TACTIQL1007']);
    expect(
      compile('opaqueCalleeErrors.ts').diagnostics.map(
        (diagnostic) => /is typed ([^,]+), which says nothing/.exec(diagnostic.message)?.[1],
      ),
    ).toEqual(['Function', '(...args: any[]) => any', 'Function']);
  });

  it('takes code of a kind not known not to throw as throwing, and a parameter default as the code of its function (QA12 #2, #3)', async () => {
    // Was (723c9554): each compiled, computing `1n / divisor` where the query starts, ahead of code that throws first
    // (a RangeError in place of its error). The rule named what may throw (a call, `in`, a bigint division); now it names
    // what cannot, the same list for the value, the code before it and the functions that code calls, and a function's
    // parameters' defaults are walked with its body (`peer(depth, value = JSON.parse('invalid'))`).
    const source = readFileSync(file('throwingKindsErrors.ts'), 'utf8').split('\n');
    const reads = source.flatMap((line, index) =>
      line.includes('query.todos(') ? [`${index + 1}:${line.indexOf('1n / divisor') + 1} TACTIQL1015`] : [],
    );
    // (And QA12's Optional and BigIntPower, refused before and now.)
    expect(reads).toHaveLength(8);
    expect(errors('throwingKindsErrors.ts')).toEqual(reads);
    // The same kinds on what they cannot throw on: the value is computed where the query starts. Divided by zero, it
    // throws there the RangeError the code would throw at the read, as nothing before it can throw first.
    const quiet = (divisor: bigint) =>
      run('throwingKinds.ts', 'Quiet', 'ab', [1], new Set([2]), new Map([['k', 3]]), [1, 'x'], { x: 2 }, divisor);
    expect(errors('throwingKinds.ts')).toEqual([]);
    expect((await quiet(1n)).value).toEqual([11, 1]);
    await expect(quiet(0n)).rejects.toThrow(RangeError);
  });

  it('follows the function a getter returns or a binding holds after an await, and names the forms it cannot follow (QA12)', () => {
    // QA12's tests that passed, kept: what both candidates read is selected, or the call is TACTIQL1055, saying why.
    const { operations } = compile('functionValueForms.ts');
    for (const name of ['Getter', 'AfterAwait']) {
      const document = operations.find((operation) => operation.name === `functionValueForms_${name}Query`)!.document;
      expect([name, /\btext\b/.test(document), /\bdone\b/.test(document)]).toEqual([name, true, true]);
    }
    // .bind() and .apply() with a list written out, of a value of several functions, are followed to each since a project
    // function run through them is (they were TACTIQL1055 at 17:10 and 23:10): what both candidates read is selected.
    for (const name of ['Bind', 'Apply']) {
      const document = operations.find((operation) => operation.name === `functionValueForms_${name}Query`)!.document;
      expect([name, /\btext\b/.test(document), /\bdone\b/.test(document)]).toEqual([name, true, true]);
    }
    // A tuple of functions called by an index typed 0 | 1 (`readers[second ? 1 : 0]`) is followed as a list called by a
    // number, to each function the tuple holds, also the one its spread puts in (it was TACTIQL1055 at 42:10).
    const tuple = operations.find((operation) => operation.name === 'functionValueForms_TupleQuery')!.document;
    expect(['Tuple', /\btext\b/.test(tuple), /\bdone\b/.test(tuple)]).toEqual(['Tuple', true, true]);
    expect(errors('functionValueForms.ts')).toEqual([]);
    // A function typed any handed schema data: TACTIQL1160, naming why it is typed any.
    expect(errors('anyCalleeNames.ts')).toEqual(['22:22 TACTIQL1160', '10:10 TACTIQL1160', '15:10 TACTIQL1160']);
    expect(compile('anyCalleeNames.ts').diagnostics.map((diagnostic) => diagnostic.message)).toEqual([
      expect.stringContaining('"value" of (choice === 0 ? text : choice === 1 ? done : id)'),
      expect.stringContaining('"read" is a value of type any'),
      expect.stringContaining('"readers[key]" is a value of type any'),
    ]);
  });

  it('finds the write of a ring of methods, of a parameter default in a ring, and of a ring across modules from either entry (QA12)', async () => {
    // QA12's tests that passed, kept.
    expect(errors('ringWritesMethodDefault.ts')).toEqual(['24:3 TACTIQL1004', '38:3 TACTIQL1004']);
    expect(compile('ringWritesMethodDefault.ts').diagnostics.map((diagnostic) => diagnostic.message)).toEqual([
      expect.stringContaining('changes "second.n"'),
      expect.stringContaining('changes "box.n"'),
    ]);
    // Across two modules, whichever is transformed first in a new session: each knows the other's write, and depends on it.
    const files = ['crossModuleRingHead.ts', 'crossModuleRingPeer.ts'];
    const expected: Record<string, string> = {
      'crossModuleRingHead.ts': '15:3 TACTIQL1004',
      'crossModuleRingPeer.ts': '11:3 TACTIQL1004',
    };
    for (const order of [files, [...files].reverse()]) {
      const session = await Compiler.create(
        resolveConfig({ root: projectOf(files[0]!), schema: 'schema.graphql', backend, keyFields: false }),
      );
      try {
        for (const name of order) {
          const result = session.transform(file(name))!;
          expect([
            order[0],
            name,
            failures(result.diagnostics).map(
              (diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code}`,
            ),
          ]).toEqual([order[0], name, [expected[name]]]);
          expect(result.diagnostics[0]!.message).toContain('changes "box.n"');
          expect(result.dependencies).toContain(file(files.find((other) => other !== name)!));
        }
      } finally {
        session.close();
      }
    }
  });

  it('takes the value of a tagged template as what its tag returns, and a tag typed any as a callee typed any (QA13 #7, #8)', async () => {
    // Was (72b29a08): a tagged template's value was not followed: nested in another tag's substitution it selected only
    // __typename, silently, and read on its own it was TACTIQL1001. A generic tag returns its substitution, as `same(todo)` does.
    for (const [name, value] of [
      ['NestedTag', 'todo 1'],
      ['GenericTag', 'todo 1'],
      ['NestedCall', 'todo 1'],
      ['GenericDone', false],
    ] as const) {
      expect([name, (await run('taggedTemplateValues.ts', name)).value]).toEqual([name, value]);
    }
    expect(errors('taggedTemplateValues.ts')).toEqual([]);
    // Was: silent, the tag's reads of the Todo not fetched.
    expect(errors('taggedTemplateAnyErrors.ts')).toEqual(['6:20 TACTIQL1160', '13:10 TACTIQL1160']);
  });
}
