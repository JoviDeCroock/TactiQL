/** Values computed where the query starts: computed keys, guards that can throw, and the check in development that they are what the source computes. Run by `soundness.test.ts`. */
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { mock } from '../../../runtime/src/testing.ts';
import { Compiler } from '../../src/index.ts';
import { returnedCells } from '../returned.ts';
import { file } from './projects.ts';
import { provide, signal } from './stand-ins.ts';
import { runnable, type Suite } from './suite.ts';

export function hoisting(suite: Suite): void {
  const { compile, documents, errors, exported, failures, matrix, run, runCode } = suite;

  it('follows a list an array method makes from schema data to what a hook or helper returns, kept in a const, a let, an object or useMemo', async () => {
    const path = file('returnedCell.ts');
    const compiler = await Compiler.create(matrix);
    const problems: string[] = [];
    try {
      for (const cell of returnedCells()) {
        const result = runnable(compiler.transform(path, cell.code, { verify: true })!);
        const errors = failures(result.diagnostics);
        if (errors.length) {
          problems.push(`${cell.id}: ${errors.map((error) => `${error.code} ${error.message}`).join(' | ')}`);
          continue;
        }
        try {
          const { value } = await runCode(result.code!, 'Run');
          if (JSON.stringify(value) !== JSON.stringify(cell.expected))
            problems.push(`${cell.id}: reads ${JSON.stringify(value)}, the source ${JSON.stringify(cell.expected)}`);
        } catch (error) {
          problems.push(`${cell.id}: throws when run: ${(error as Error).message}`);
        }
      }
    } finally {
      compiler.close();
    }
    expect(problems).toEqual([]);
  });

  it('rewrites computed field keys at their brackets, keeping keys with effects', async () => {
    expect((await run('rewrites.ts', 'BracketInKey')).value).toBe('todo 1');
    expect((await run('rewrites.ts', 'BracketInComment')).value).toBe('todo 1');
    const p = { n: 1 };
    expect((await run('rewrites.ts', 'KeyWithEffects', p)).value).toEqual(['todo 1', 2]);
    expect(p.n).toBe(2);
  });

  it('evaluates hoisted guards and values without throwing before the narrowing they rely on', async () => {
    expect((await run('guards.ts', 'OperandOrder', {})).value).toBeNull();
    expect((await run('guards.ts', 'OperandOrder', { opts: { size: 3 } })).value).toBe('avatar-3');
    expect((await run('guards.ts', 'NestedAfterExit', undefined)).value).toBeNull();
    expect((await run('guards.ts', 'NestedAfterExit', { n: 4 })).value).toBe('avatar-4');
    expect((await run('guards.ts', 'SwitchNarrowed', undefined)).value).toBeNull();
    expect((await run('guards.ts', 'SwitchNarrowed', { kind: 'a', size: 5 })).value).toBe('avatar-5');
    expect((await run('guards.ts', 'TypeGuardExit', undefined)).value).toBeNull();
    expect((await run('guards.ts', 'TypeGuardExit', { on: true })).value).toBe('user 0');
    // Operands keep their order, made optional where the source relies on narrowing.
    const order = compile('guards.ts').operations.find(
      (operation) => operation.name === 'soundness_guards_OperandOrderQuery',
    )!;
    expect(order.variables.map((variable) => variable.expr)).toEqual([
      '!!(p.opts) && !!(p.opts.size > 0)',
      '!!(p.opts) && !!(p.opts.size > 0) ? p.opts?.size : 0',
    ]);
  });

  it('evaluates hoisted values that can throw only where the guards of their read hold', async () => {
    expect((await run('throwing.ts', 'Divided', false, 0n)).value).toBe(false);
    expect((await run('throwing.ts', 'Divided', true, 1n)).sent).toEqual([
      { operation: 'throwing_DividedQuery', variables: { limit: 1, on: true } },
    ]);
    expect((await run('throwing.ts', 'Fallback', 5, 0n)).value).toBe(5);
    expect((await run('throwing.ts', 'Fallback', undefined, 1n)).value).toBe(1);
    expect((await run('throwing.ts', 'KeyIn', { o: 1 })).value).toBe(false);
    expect((await run('throwing.ts', 'KeyIn', { o: { n: 1 } })).value).toBe(1);
    expect((await run('throwing.ts', 'Template', Symbol('s'))).value).toBe(false);
    expect((await run('throwing.ts', 'Template', 'ab')).value).toBe(2);
    expect((await run('throwing.ts', 'Passed', false, 0n)).value).toBe(false);
    expect((await run('throwing.ts', 'Passed', true, 1n)).value).toBe('avatar-1');
    // Where the guards cannot be evaluated as the query starts: a loop, a call, `try`,
    // an exit that is not an `if` of its own.
    expect(errors('throwingErrors.ts')).toEqual([
      '8:29 TACTIQL1015',
      '20:41 TACTIQL1015',
      '28:29 TACTIQL1015',
      '40:27 TACTIQL1015',
    ]);
    expect(compile('throwingErrors.ts').diagnostics[0]!.message).toContain(
      'whether it runs depends on "for (const on of [false])"',
    );
  });

  it('keeps a hoisted value that can throw behind its guards and the calls before it, however it is written', async () => {
    // A symbol interpolated in a template: through a dot, a literal key, a conditional,
    // `??`, `&&`, a comma, a nested template. Behind the typeof guard, none throws.
    for (const form of ['Dot', 'Bracket', 'Conditional', 'Nullish', 'Or', 'Comma', 'Nested']) {
      expect([form, (await run('throwingSyntax.ts', `Template${form}`, { x: Symbol('s') }, true)).value]).toEqual([
        form,
        false,
      ]);
      expect([form, (await run('throwingSyntax.ts', `Template${form}`, { x: 'ab' }, true)).value]).toEqual([form, 2]);
    }
    // A bigint operator with a literal on the right that cannot throw needs no guard.
    for (const form of ['DivideLiteral', 'RemainderLiteral', 'PowerLiteral', 'DivideParenthesized']) {
      expect([form, (await run('throwingSyntax.ts', form, 4n)).value]).toEqual([form, 1]);
    }
    // An `in` guard made safe by an earlier typeof (and truthiness) or by the declared type.
    expect((await run('throwingSyntax.ts', 'InAfterTypeof', { o: 1 }, 0n)).value).toBe(false);
    expect((await run('throwingSyntax.ts', 'InAfterTypeof', { o: { n: 1 } }, 1n)).value).toBe(1);
    expect((await run('throwingSyntax.ts', 'InOnObject', { o: {} }, 0n)).value).toBe(false);
    expect((await run('throwingSyntax.ts', 'InAfterTruthyTypeof', { o: null }, 0n)).value).toBe(null);
    expect((await run('throwingSyntax.ts', 'InAfterTruthyTypeof', { o: { n: 1 } }, 1n)).value).toBe(1);
    // An exit of its own is a guard; a call that cannot throw is no exit; one before the query start is done by then.
    await expect(run('throwingSyntax.ts', 'ThrowsBefore', 0n)).rejects.toThrow('zero input');
    expect((await run('throwingSyntax.ts', 'QuietCallBefore', 1n)).value).toBe(1);
    expect((await run('throwingSyntax.ts', 'CheckedBefore', 1n)).value).toBe(1);
    // The unsound neighbours: a divisor that may be zero, an `in` nothing makes safe, and
    // a call that may throw between the query start and the read (an assertion function,
    // a function that throws, directly, through another, as a constructor or a method).
    const source = readFileSync(file('throwingSyntaxErrors.ts'), 'utf8').split('\n');
    const reads = source.flatMap((line, index) => (line.includes('q.todos(') ? [`${index + 1} TACTIQL1015`] : []));
    expect(reads).toHaveLength(11);
    const { diagnostics } = compile('throwingSyntaxErrors.ts');
    expect(diagnostics.map((diagnostic) => `${diagnostic.line} ${diagnostic.code}`)).toEqual(reads);
    expect(diagnostics[6]!.message).toContain('whether it runs depends on "check(n);"');
  });

  it('checks in development that a hoisted argument is the value the source computes at the read', async () => {
    const stale = /with \$\w+ = .* for it: the value changed after that/;
    const touch = (o: Record<string, unknown>) => {
      for (const key of Object.keys(o)) o[key] = typeof o[key] === 'boolean' ? !o[key] : (o[key] as number) + 1;
    };
    await expect(run('verify.ts', 'OutOfSight', { n: 1 }, touch)).rejects.toThrow(
      'tactiql: "todos" is read from the data of verify_OutOfSightQuery with limit = 2, but verify_OutOfSightQuery was started with $n = 1 for it',
    );
    let reads = 0;
    await expect(
      run('verify.ts', 'Getter', {
        get n() {
          return ++reads;
        },
      }),
    ).rejects.toThrow(stale);
    await expect(run('verify.ts', 'Nested', { done: false }, touch)).rejects.toThrow(
      'with filter.done = true, but verify_NestedQuery was started with $done = false',
    );
    await expect(run('verify.ts', 'AfterMutation', { n: 1 }, touch)).rejects.toThrow(
      'with first = 2, but the mutation verify_AfterMutation_addTodoMutation was sent with $n = 1 for it',
    );
    // Inside a fragment, against the value the operation binds its argument to.
    await expect(run('verify.ts', 'FragmentArgument', { n: 1 }, touch)).rejects.toThrow(
      'tactiql: "comments" is read from the data of verify_FragmentArgumentQuery at todo_58c353e4 with first = 2, but verify_FragmentArgumentQuery was started with $n = 1 for it',
    );
    expect((await run('verify.ts', 'FragmentArgument', { n: 1 }, () => {})).value).toBe(1);
    expect((await run('verify.ts', 'FragmentLiteral')).value).toBe(2);
    // Spread twice with different values: against the spread the data is under.
    expect((await run('verify.ts', 'FragmentTwice', { a: 1, b: 3 }, () => {})).value).toEqual([1, 3]);
    await expect(run('verify.ts', 'FragmentTwice', { a: 1, b: 3 }, (o: { a: number }) => void o.a++)).rejects.toThrow(
      /at todo_\w+ with first = 2, but verify_FragmentTwiceQuery was started with \$a = 1 for it/,
    );
    await expect(run('verify.ts', 'FragmentTwice', { a: 1, b: 3 }, (o: { b: number }) => void o.b--)).rejects.toThrow(
      /at todo_\w+ with first = 2, but verify_FragmentTwiceQuery was started with \$b = 3 for it/,
    );
    // Spread on an object and on one inside it, the read made below both: each read
    // against the spread its receiver is under, not the deepest spread above it.
    expect((await run('verify.ts', 'FragmentNested', { a: 1, b: 3 }, () => {})).value).toEqual([1, 3]);
    await expect(run('verify.ts', 'FragmentNested', { a: 1, b: 3 }, (o: { a: number }) => void o.a++)).rejects.toThrow(
      /at todo_\w+\.author\.todos\.0 with first = 2, but verify_FragmentNestedQuery was started with \$a = 1 for it/,
    );
    await expect(run('verify.ts', 'FragmentNested', { a: 1, b: 3 }, (o: { b: number }) => void o.b++)).rejects.toThrow(
      /at todo_\w+\.author\.todos\.0\.author\.todos\.0 with first = 4, but verify_FragmentNestedQuery was started with \$b = 3 for it/,
    );
    // A guard that changed where the compiler cannot see: the field is not in the response,
    // and the message says why.
    let shown = 0;
    await expect(
      run('verify.ts', 'GuardedGetter', {
        get show() {
          return shown++ > 0;
        },
      }),
    ).rejects.toThrow(
      /selects it only under a condition, and verify_GuardedGetterQuery was started with \$\w+ = false/,
    );
    // A function the compiler cannot see is handed what the guard reads: the guard is widened.
    expect((await run('verify.ts', 'Guarded', { show: false }, touch)).value).toBe(1);
    // Valid programs do not trip it.
    expect((await run('verify.ts', 'Props', { n: 2, status: null, ids: ['u1'] })).value).toEqual([2, 3]);
    expect((await run('verify.ts', 'Optional', {})).value).toBe(3);
    expect((await run('verify.ts', 'InputObject', { filter: { done: true, authorIds: undefined } })).value).toBe(3);
    expect((await run('verify.ts', 'Loop', { first: 1 })).value).toEqual([1, 1]);
    expect((await run('verify.ts', 'OptionalChain', { id: null, first: 1 })).value).toBeNull();
    expect((await run('verify.ts', 'OptionalChain', { id: '1', first: 1 })).value).toEqual(['comment 0']);
    expect((await run('verify.ts', 'Bracket', { n: 1 })).value).toBe(1);
    expect((await run('verify.ts', 'WrittenBefore', { n: 1 })).value).toBe(2);
    // Without the option the compiled read is the plain key, and the documents are the same.
    expect(compile('verify.ts').code).not.toContain('$tactiqlVerify(');
    expect(compile('verify.ts', true).code).toContain('q[$tactiqlVerify(q, "todos_');
    expect(compile('verify.ts', true).operations.map((operation) => [operation.id, operation.document])).toEqual(
      compile('verify.ts').operations.map((operation) => [operation.id, operation.document]),
    );
  });

  it('follows elements through built-ins that box them again, and copies', async () => {
    const table: [string, unknown[], unknown][] = [
      ['GroupBy', [], ['todo 1', 'todo 3']],
      ['MapGroupBy', [], ['todo 2']],
      ['ArrayFrom', [], ['todo 1', 'todo 2', 'todo 3']],
      ['ById', ['2'], 'todo 2'],
      ['SetIteration', [], ['todo 1', 'todo 2', 'todo 3']],
      ['Entries', [], ['todo 1', [false, true, false], ['u1', 'u2', 'u3']]],
      ['Cloned', [], ['todo 1', 'todo 2', 'todo 3']],
      [
        'GroupedFromEntries',
        [],
        [
          ['OPEN', ['user 1', 'user 3']],
          ['DONE', ['user 2']],
        ],
      ],
    ];
    for (const [fn, args, value] of table)
      expect([fn, (await run('reboxed.ts', fn, ...args)).value]).toEqual([fn, value]);
  });

  it('widens a guard across a call that runs, or is handed, a function whose code is out of sight, and only there', async () => {
    // `f` comes from out of sight and turns the guard on while the call runs: the field is
    // selected whatever the guard was at the start (each form, `Hidden...`), and run
    // against the server with the development guard on. A call that runs nothing out of
    // sight keeps the guard (`Kept...`).
    const operations = documents('hiddenCalls.ts');
    const names = exported('hiddenCalls.ts');
    const hidden = names.filter((name) => name.startsWith('Hidden'));
    expect(hidden).toHaveLength(39);
    for (const name of hidden) {
      expect([name, operations[`hiddenCalls_${name}Query`]]).not.toEqual([name, expect.stringContaining('@include')]);
      const p = { on: false };
      expect([name, (await run('hiddenCalls.ts', name, p, () => ((p.on = true), 0))).value]).toEqual([name, 'user 0']);
    }
    const kept = names.filter((name) => name.startsWith('Kept'));
    expect(kept).toHaveLength(7);
    for (const name of kept) {
      expect([name, operations[`hiddenCalls_${name}Query`]]).toEqual([
        name,
        expect.stringContaining('viewer @include(if: $on)'),
      ]);
      const p = { on: false };
      expect([name, (await run('hiddenCalls.ts', name, p, () => ((p.on = true), 0))).value]).toEqual([name, null]);
    }
    // `using` and `await using` run `Symbol.dispose` where the block ends (compiled only: Node 22 does not run `using`).
    const using = documents('hiddenUsing.ts');
    expect(exported('hiddenUsing.ts')).toHaveLength(3);
    for (const name of exported('hiddenUsing.ts'))
      expect([name, using[`hiddenUsing_${name}Query`]]).toEqual([name, expect.not.stringContaining('@include')]);
  });

  it('reads a non-null field whose arguments are optional as a plain property, without arguments', async () => {
    const { optionalArgs_PlainQuery: plain } = documents('optionalArgs.ts');
    expect(plain).toContain('    comments {\n      __typename\n      body\n    }');
    expect(plain).toContain('comments_cfae54d3: comments(first: 1)');
    expect((await run('optionalArgs.ts', 'Plain')).value).toEqual([2, 1, 2, ['comment 0', 'comment 1']]);
  });

  it('runs a component on a fixture of mock(): aliased reads answered from the field, with the arguments passed', async () => {
    type Todo = {
      text: string;
      comments: (args: { first?: number }) => { body: string }[];
      note: unknown;
      author: unknown;
    };
    const seen: unknown[] = [];
    const todo = mock<Todo>({
      text: 'Write tests',
      comments: [{ body: 'Soon' }],
      // A function of the arguments the component passes, literal or from its parameters.
      author: { avatar: (args: { size: number }) => `/avatar-${args.size}.png` },
      note: (args: unknown) => (seen.push(args), 'Notitie'),
    });
    expect((await run('fixtures.ts', 'Card', todo, 32)).value).toEqual([
      'Write tests',
      ['Soon'],
      '/avatar-32.png',
      'Notitie',
    ]);
    expect(seen).toEqual([{ locale: 'nl' }]);
    // A field the fixture lacks throws, naming it.
    await expect(run('fixtures.ts', 'Card', mock<Todo>({ text: 'x', comments: [] }), 1)).rejects.toThrow(
      'tactiql: the component reads "author", but the fixture passed to mock() has no "author"',
    );
    await expect(run('fixtures.ts', 'Card', mock<Todo>({ text: 'x', comments: [{}] }), 1)).rejects.toThrow(
      'reads "body" at comments(…).0, but the fixture passed to mock() has no "body"',
    );
  });

  it('reads signals where the query starts, guards included, with the check on', async () => {
    const peeked = await run('signals.ts', 'Peeked', signal(2), signal(true));
    expect(peeked.value).toEqual([['todo 1', 'todo 2'], 'user 0']);
    expect(peeked.sent).toEqual([{ operation: 'soundness_signals_PeekedQuery', variables: { limit: 2, show: true } }]);
    expect((await run('signals.ts', 'Peeked', signal(1), signal(false))).value).toEqual([['todo 1'], null]);
    const effect = await run('signals.ts', 'Effect', signal(1));
    expect(effect.value).toEqual([1, 1]);
    expect(effect.sent).toEqual([{ operation: 'soundness_signals_EffectQuery', variables: { first: 1 } }]);
  });

  it('sends what ambient values of fragments are where the query starts, and catches a provider out of sight at the read', async () => {
    provide(undefined);
    // A signal and a constant read in fragments: the server received what the reads compute.
    const signals = await run('ambient.ts', 'Signal');
    expect(signals.value).toEqual(['avatar-24', 3]);
    expect(signals.sent).toEqual([{ operation: 'ambient_SignalQuery', variables: { size: 24, comments: 3 } }]);
    // A context: read again where the query starts.
    const context = await run('ambient.ts', 'Context');
    expect(context.value).toEqual(['avatar-32', 1]);
    expect(context.sent).toEqual([{ operation: 'ambient_ContextQuery', variables: { size: 32, comments: 1 } }]);
    // A provider between the start and the read gives the reader another value: the check says which context.
    try {
      await expect(run('ambient.ts', 'Nested', provide)).rejects.toThrow(
        'with $size = 32 for it, read from Theme where the query starts: a provider of Theme between that component and this one gives this read another value',
      );
    } finally {
      provide(undefined);
    }
  });

  it("starts the query with the child's literal default where a value every query computes is undefined, at every level", async () => {
    const rows = async (fn: string, settings: Record<string, unknown>) => {
      const { value, sent } = await run('passedDefaults.ts', fn, settings);
      return [value, sent.map((each) => each.variables)];
    };
    expect(await rows('Plain', {})).toEqual([['avatar-32'], [{ avatar: 32 }]]);
    expect(await rows('Plain', { avatar: 8 })).toEqual([['avatar-8'], [{ avatar: 8 }]]);
    expect(await rows('Inner', {})).toEqual([['avatar-32'], [{ avatar: 32 }]]);
    expect(await rows('Inner', { avatar: 8 })).toEqual([['avatar-8'], [{ avatar: 8 }]]);
    expect(await rows('Whole', {})).toEqual([['avatar-32'], [{ size: 32 }]]);
    expect(await rows('Whole', { size: 8 })).toEqual([['avatar-8'], [{ size: 8 }]]);
    expect(await rows('Condition', {})).toEqual([['user 1'], [{ show: true }]]);
    expect(await rows('Condition', { show: false })).toEqual([[null], [{ show: false }]]);
    // The default of the function between applies first.
    expect(await rows('Twice', {})).toEqual([['avatar-16'], [{ avatar: 16 }]]);
    expect(await rows('Twice', { avatar: 8 })).toEqual([['avatar-8'], [{ avatar: 8 }]]);
  });

  it('checks each read with hoisted arguments against its own data, however it is written, and nothing else', async () => {
    const touch = (o: Record<string, unknown>) => {
      for (const key of Object.keys(o)) if (typeof o[key] === 'number') o[key] = (o[key] as number) + 1;
    };
    const stale = /the value changed after that/;
    // A copy is not checked and leaves nothing behind for the next read of another result.
    expect((await run('verifyExact.ts', 'CopyThenParenthesized', 1, 2)).value).toEqual([1, 2]);
    expect((await run('verifyExact.ts', 'HookCopyThenParenthesized', 1, 2)).value).toEqual([1, 2]);
    // Parentheses, `as`, `satisfies`, `!` and `<T>` around the callee: compiled and checked like a plain call.
    for (const form of [0, 1, 2, 3, 4]) {
      expect([form, (await run('verifyExact.ts', 'Wrapped', { n: 1 }, () => {}, form)).value]).toEqual([form, 1]);
      await expect(run('verifyExact.ts', 'Wrapped', { n: 1 }, touch, form)).rejects.toThrow(stale);
    }
    // A receiver that is not a name runs once, and keeps the short circuit of its optional chain.
    expect((await run('verifyExact.ts', 'Receivers', { id: null, first: 1 }, () => {})).value).toEqual([1, 1, null]);
    expect((await run('verifyExact.ts', 'Receivers', { id: '1', first: 1 }, () => {})).value).toEqual([1, 1, 1]);
    await expect(run('verifyExact.ts', 'Receivers', { id: null, first: 1 }, touch)).rejects.toThrow(stale);
    // A read inside another read's computed key or callback keeps its check.
    expect((await run('verifyExact.ts', 'NestedKey', { n: 1, m: 2 }, () => {}, [])).value).toBe(1);
    await expect(
      run('verifyExact.ts', 'NestedKey', { n: 1, m: 2 }, (o: { n: number }) => void o.n++, []),
    ).rejects.toThrow('with limit = 2, but verifyExact_NestedKeyQuery was started with $n = 1 for it');
    await expect(run('verifyExact.ts', 'NestedCallback', { n: 1 }, touch)).rejects.toThrow(stale);
    // An input object changed in place is compared with what was sent.
    expect((await run('verifyExact.ts', 'InPlace', { done: false }, () => {})).value).toBe(3);
    await expect(
      run('verifyExact.ts', 'InPlace', { done: false }, (filter: { done: boolean }) => void (filter.done = true)),
    ).rejects.toThrow(
      'with filter = {"done":true}, but verifyExact_InPlaceQuery was started with $filter = {"done":false} for it',
    );
    // Values as they are sent.
    expect((await run('verifyExact.ts', 'NegativeZero')).value).toBe(0);
    expect((await run('verifyExact.ts', 'VariableDefault', {})).value).toBe(2);
    expect((await run('verifyExact.ts', 'VariableDefault', { n: null })).value).toBe(2);
    expect((await run('verifyExact.ts', 'VariableDefault', { n: 1 })).value).toBe(1);
    // Names the transform introduces never meet the source's.
    expect((await run('verifyExact.ts', 'Shadowed', 1, () => 'four', 10)).value).toBe(15);
    expect((await run('verifyNames.ts', 'Collides')).value).toBe(1 + 40 + 1 + 1 + 8);
    expect((await run('verifyNames.ts', 'Paged')).value).toEqual(['todo 1', 'todo 2', 'todo 3', '1']);
    const names = compile('verifyNames.ts', true).code!;
    expect(names).toContain('import { verifyArguments as $tactiqlVerify$1 }');
    expect(names).toContain('let $tactiqlReceiver$1;const $tactiql_verifyNames_CollidesQuery$1 = ');
    expect(names).toContain(
      '($tactiql_param$1: string | null = null) => [{ after: $tactiql_param$1 }, $tactiql_param$1]',
    );
    // Spelled with Unicode escapes, they are the same names.
    expect((await run('verifyEscapedNames.ts', 'Escaped')).value).toBe(1 + 40 + 1);
    const escaped = compile('verifyEscapedNames.ts', true).code!;
    expect(escaped).toContain('import { verifyArguments as $tactiqlVerify$1 }');
    expect(escaped).toContain('let $tactiqlReceiver$1;');
  });

  it('runs a getter that may throw before the read like a call that may', async () => {
    expect(errors('throwingGetterErrors.ts')).toEqual(['15:27 TACTIQL1015']);
    expect(compile('throwingGetterErrors.ts').diagnostics[0]!.message).toContain(
      'whether it runs depends on "void o.check;"',
    );
  });
}
