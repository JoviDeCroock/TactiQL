/** Functions of the project that are generic, take callbacks or narrow: what their callers read. Run by `soundness.test.ts`. */
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { file } from './projects.ts';
import type { Suite } from './suite.ts';

export function genericFunctions(suite: Suite): void {
  const { compile, documents, errors, failures, flat, run, staleReads } = suite;

  it('follows what a generic function returns of a callback it is given, wherever the callback sits', async () => {
    for (const name of [
      'Direct',
      'Property',
      'PropertySync',
      'Destructured',
      'Bracket',
      'Method',
      'Shorthand',
      'Declared',
      'Nested',
      'Element',
      'Either',
    ]) {
      expect([name, (await run('heldCallbacks.ts', name)).value]).toEqual([name, 'todo 2']);
    }
    // A callback whose code is out of sight, or a function that is not generic in what it returns.
    expect(errors('heldCallbackErrors.ts')).toEqual([
      '15:10 TACTIQL1001',
      '19:10 TACTIQL1001',
      '23:10 TACTIQL1001',
      '29:10 TACTIQL1001',
    ]);
    // (Out of sight, passed on: write the function in sight. Was the fallback, "Receive the data as a parameter".)
    expect(
      failures(compile('heldCallbackErrors.ts').diagnostics)
        .filter((diagnostic) => diagnostic.line < 29)
        .map((diagnostic) => diagnostic.recipe),
    ).toEqual(Array(3).fill('write-the-function-inline'));
  });

  it('reads a parameter typed by the plain values it reads as the data handed to it, or at the type the call names', async () => {
    // Was nothing: `formatAll<{ text: string }>(formats, todo)` selected no field of what it names, and a function typed
    // `(t: { text: string })` given todos where the place passes them read nothing of them.
    for (const [name, value] of [
      ['StructExplicitLiteral', 'todo 2'],
      ['StructExplicitInterface', 'user 2'],
      ['StructAlongside', 'todo 2'],
      ['StructBound', 'user 2'],
      ['StructListItem', 'todo 2 true'],
      ['StructListNested', 'user 2'],
      ['StructListFilter', '1'],
      ['StructMethodSignature', 'todo 2'],
    ] as const) {
      expect([name, (await run('structuralHanded.ts', name)).value]).toEqual([name, value]);
    }
  });

  it('follows a method of an object literal handed to a generic function of the project as a function in a property', async () => {
    // Was TACTIQL1020 at each (and for `McStructural`, typed by the plain values it reads, nothing read and nothing said).
    for (const name of [
      'McExplicit',
      'McInferred',
      'McAsync',
      'McGenerator',
      'McAsyncGenerator',
      'McComputed',
      'McNested',
      'McHeld',
      'McPassedOn',
      'McStructural',
      'McGetter',
    ]) {
      expect([name, (await run('methodCallbacks.ts', name)).value]).toEqual([name, 'todo 2']);
    }
  });

  it('follows overloaded functions and methods into their implementation', async () => {
    expect((await run('overloads.ts', 'Overloaded')).value).toBe('todo 1');
    expect((await run('overloads.ts', 'OverloadedMethod')).value).toBe('user 2');
    expect((await run('overloads.ts', 'OverloadedReader')).value).toBe('> todo 3');
    // A global declared in a `.d.ts` and implemented in the project is one function to
    // the checker; a module's `.d.ts` stays out of sight.
    expect(errors('declared.ts')).toEqual(['14:23 TACTIQL1007']);
    // What it returns is followed: `.text` of the todo it hands back is selected (its own fragment selects nothing, so it is left out).
    expect(compile('declared.ts').operations[0]!.document).toMatch(/todo\(id: "1"\) \{\n\s+__typename\n\s+text\n/);
  });

  it('selects what every place a value is handed on to can read', async () => {
    // Each function returns the value as the place it was handed to holds it; the
    // test reads `text` from it, out of the compiler's sight, through the guard.
    const positions = [
      'Annotation',
      'Return',
      'ArrowBody',
      'Cast',
      'Satisfies',
      'ObjectMember',
      'ShorthandMember',
      'ArrayElement',
      'ArraySpread',
      'CallArgument',
      'NewArgument',
      'Assignment',
      'ParameterDefault',
      'BindingDefault',
      'Yield',
      'Await',
      'Union',
      'IndexSignature',
      'NumericIndex',
      'PatternIndex',
      'Computed',
      'ComputedSpread',
      'Bracket',
    ];
    for (const position of positions) {
      const { value } = await run('sinks.ts', position);
      expect([position, (value as { text: string }).text]).toEqual([position, 'todo 1']);
    }
    const sinks = documents('sinks.ts');
    expect(Object.keys(sinks).sort()).toEqual(
      [...positions, 'TemplateSpan'].map((name) => `soundness_sinks_${name}Query`).sort(),
    );
    // A template span reads a string, and hands nothing on.
    expect(sinks.soundness_sinks_TemplateSpanQuery).not.toContain('text');
    const jsx = documents('sinksJsx.tsx');
    for (const name of ['JsxAttribute', 'JsxSpread', 'JsxChild', 'NewArgument']) {
      expect([name, /\btext\b/.test(jsx[`sinksJsx_${name}Query`]!)]).toEqual([name, true]);
    }
  });

  it('selects what an index signature or a union types, however the key is written and wherever the object comes from', async () => {
    // [function prefix, key the caller reads, arguments]: each written inline, returned by
    // a helper, awaited from an async helper and spread into a copy.
    const keys: [string, string | number, unknown[]][] = [
      ['Named', 'item', []],
      ['Numeric', 42, []],
      ['Pattern', 'item-42', []],
      ['ComputedConst', 'item-42', []],
      ['ComputedParam', 'item-42', ['item-42']],
      ['Signed', -2, []],
      ['NotANumber', NaN, []],
    ];
    for (const [key, read, args] of keys) {
      for (const source of ['Inline', 'Helper', 'Awaited', 'Spread']) {
        const { value } = await run('structuralKeys.ts', `${key}${source}`, ...args);
        expect([key, source, (value as Record<string | number, { text: string }>)[read]!.text]).toEqual([
          key,
          source,
          'todo 1',
        ]);
      }
    }
    for (const source of ['Inline', 'Helper', 'Awaited', 'Spread']) {
      const a = (await run('structuralKeys.ts', `Union${source}`, true)).value as { a: { text: string } };
      const b = (await run('structuralKeys.ts', `Union${source}`, false)).value as { b: { done: boolean } };
      expect([source, a.a.text, b.b.done]).toEqual([source, 'todo 1', false]);
    }
  });

  it('selects what each member of a union a value is handed on as can read', async () => {
    expect((await run('unions.ts', 'PropertyUnion', true)).value).toBe('todo 1');
    expect((await run('unions.ts', 'PropertyUnion', false)).value).toBe('todo 1');
    expect(((await run('unions.ts', 'Discriminated', true)).value as { v: { text: string } }).v.text).toBe('todo 1');
    expect(((await run('unions.ts', 'Discriminated', false)).value as { v: { name: string } }).v.name).toBe('user 0');
  });

  it('rejects schema data cast back from a type that says nothing about its fields', () => {
    expect(errors('erased.ts')).toEqual([
      '17:10 TACTIQL1001',
      '7:11 TACTIQL1001',
      '12:11 TACTIQL1001',
      '34:15 TACTIQL1001',
      '39:25 TACTIQL1001',
    ]);
    expect(compile('erased.ts').diagnostics[1]!.message).toContain(
      '"todo" passes through any here and comes back typed as { text: string; }',
    );
    // Object.entries of an alias takes its index-signature overload, so what it and Object.fromEntries give back holds the
    // schema types: still "todo" passing through them and cast back, not "Object.entries(todo)" that cannot be traced.
    expect(compile('erased.ts').diagnostics[2]!.message).toContain(
      '"todo" passes through Object.entries and Object.fromEntries here and comes back typed as { text: string; }',
    );
    // (Through any or an index signature of any, as through unknown: was the fallback, "Receive the data as a parameter".)
    expect(compile('erased.ts').diagnostics[3]!.message).toContain('A cast hides schema data');
    expect(compile('erased.ts').diagnostics.map((diagnostic) => diagnostic.recipe)).toEqual(
      Array(5).fill('drop-the-cast'),
    );
    expect(
      compile('erased.ts').operations.find((operation) => operation.name === 'erased_FieldOnlyQuery')!.document,
    ).toContain('text');
    expect(
      compile('erased.ts').operations.find((operation) => operation.name === 'erased_ScalarFieldQuery')!.document,
    ).toContain('text');
  });

  it("follows a function of the project named as a render hook for what its code does, not as React's hook", () => {
    // Found by AN's probes of group C (9b). Was: a provider's value made by the project's own useMemo, which wraps what
    // its function returns, was taken for what the function returns, and what its readers read was in no query (no author).
    const sent = documents('ownRenderHooks.tsx');
    for (const name of ['OwnHookHeld', 'OwnHookStraight']) {
      expect([name, flat(sent[`ownRenderHooks_${name}Query`]!)]).toEqual([
        name,
        expect.stringMatching(/on Todo \{ __typename author \{ __typename name \} \}/),
      ]);
    }
  });

  it('classifies a library hook and a built-in mutator however the callee is written', () => {
    // Callee syntax: by name, a dot, a literal or template key, a key the checker knows,
    // a const alias, an alias of a key, a destructured binding.
    const syntaxes = [
      'Direct',
      'Namespace',
      'Bracket',
      'TemplateKey',
      'ConstKey',
      'ConstAlias',
      'AliasOfKey',
      'Destructured',
    ];
    const { diagnostics, operations } = compile('rendersSyntax.ts');
    const document = (name: string) =>
      operations.find((operation) => operation.name === `rendersSyntax_${name}Query`)!.document;
    for (const syntax of syntaxes) {
      // What is read from an earlier render's value is fetched whatever the condition of the read:
      // a deferred value, and state given the query's data in its component.
      expect([syntax, document(`Deferred${syntax}`)]).toEqual([syntax, expect.stringMatching(/\btext\b(?! @include)/)]);
      expect([syntax, document(`State${syntax}`)]).toEqual([syntax, expect.stringMatching(/\btext\b(?! @include)/)]);
    }
    expect(failures(diagnostics)).toEqual([]);
    // Every way of calling Object.assign, Reflect.set and Array#push after the query starts,
    // and a mutator called on a union of array types.
    const source = readFileSync(file('mutatorErrors.ts'), 'utf8').split('\n');
    const reads = source.flatMap((line, index) => (line.includes('q.todos(') ? [`${index + 1}:27 TACTIQL1004`] : []));
    expect(reads).toHaveLength(22);
    expect(staleReads('mutatorErrors.ts')).toEqual(reads);
  });

  it('reads what functions passed to a generic function return', async () => {
    expect((await run('factories.ts', 'Factory')).value).toBe('todo 2');
    expect((await run('factories.ts', 'InlineFactory')).value).toBe('todo 3');
    expect((await run('factories.ts', 'DeclaredFactory')).value).toBe('todo 2');
    // Through an async wrapper that awaits what the callback returns.
    expect((await run('factories.ts', 'AsyncFactory')).value).toBe('todo 2');
    expect(errors('factoryErrors.ts')).toEqual(['10:10 TACTIQL1001']);
    expect(compile('factoryErrors.ts').diagnostics[0]!.message).toContain(
      '"make" is a function whose code the compiler cannot see',
    );
    expect(compile('factoryErrors.ts').diagnostics[0]!.recipe).toBe('write-the-function-inline');
    expect(documents('factoriesJsx.tsx').factoriesJsx_PropFactoryQuery!.replace(/\s+/g, ' ')).toContain(
      'todo(id: "2") { __typename text }',
    );
  });

  it('fetches what callbacks read of the data the function they are passed to calls them with', async () => {
    expect((await run('callbacks.ts', 'Selected')).value).toEqual(['todo 1', false, 'todo 2', true]);
    expect((await run('callbacks.ts', 'RenderProp')).value).toEqual(['0: user 1', '1: user 2']);
    // Passed on through two functions, the second time in a rest spread.
    expect((await run('callbacks.ts', 'Chain')).value).toEqual(['todo 1', 'todo 2', 'todo 3']);
    // The callee starts the query: what every caller reads is in it.
    expect((await run('callbacks.ts', 'PickDone')).value).toEqual([false]);
    expect((await run('callbacks.ts', 'PickAuthor')).value).toEqual(['user 1']);
    // Handed to a list method by reference; an optional one, called with `?.`.
    expect((await run('callbacks.ts', 'MapByReference', true)).value).toEqual(['todo 1', 'todo 2', 'u1', 'u2']);
    expect((await run('callbacks.ts', 'MapByReference', false)).value).toEqual(['todo 1', 'todo 2']);
    // What a callback returns of what it is given, read by the callee.
    expect((await run('callbacks.ts', 'Chosen')).value).toBe('todo 2');
    // Called by a fragment function with the data of a mutation result.
    expect((await run('callbacks.ts', 'Added')).value).toBe('new by user 9');
  });

  it('finds a callback in an object however the object is written, and only the one that runs', async () => {
    for (const fn of [
      'Held',
      'Method',
      'Getter',
      'ComputedKey',
      'SpreadConst',
      'Overridden',
      'OverriddenBySpread',
      'Member',
      'TupleSpread',
    ]) {
      expect([fn, (await run('callbackObjects.ts', fn)).value]).toEqual([fn, 'todo 1']);
    }
    // Every argument a spread hands the callback, after an explicit one or as a list.
    expect((await run('callbackObjects.ts', 'SpreadAfter')).value).toBe('todo 1 true');
    expect((await run('callbackObjects.ts', 'SpreadList')).value).toBe('todo 1 true');
    // An overridden callback never runs: it adds nothing to the document.
    const docs = documents('callbackObjects.ts');
    expect(docs.callbackObjects_pickOverriddenQuery).not.toContain('author');
    expect(docs.callbackObjects_pickLaterQuery).not.toContain('author');
    expect(errors('callbackObjectErrors.ts')).toEqual([
      // A computed key that may be "cb", and objects from code out of sight.
      '11:56 TACTIQL1001',
      '11:36 TACTIQL1055',
      '15:15 TACTIQL1055',
      '19:20 TACTIQL1055',
    ]);
  });

  it('selects a narrowing by type predicate or assertion through an inline fragment, and rejects a type the data cannot be', async () => {
    expect((await run('narrowedTypes.ts', 'NodePredicate', 'u3')).value).toBe('user 3');
    expect((await run('narrowedTypes.ts', 'NodePredicate', '2')).value).toBe('2');
    expect((await run('narrowedTypes.ts', 'NodeAssertion', '2')).value).toBe('todo 2');
    expect((await run('narrowedTypes.ts', 'SearchPredicate', 'x')).value).toEqual(['todo 1', 'user 2']);
    expect((await run('narrowedTypes.ts', 'OwnProperty')).value).toBe('todo 1 own');
    expect(errors('narrowedTypeErrors.ts')).toEqual([
      // A predicate, an assertion, through unknown, a cast, a structural predicate, an intersection.
      '17:25 TACTIQL1085',
      '24:10 TACTIQL1085',
      '29:28 TACTIQL1085',
      '35:10 TACTIQL1001',
      '40:26 TACTIQL1085',
      '44:10 TACTIQL1085',
      '53:10 TACTIQL1085',
    ]);
    // Each names what gives the data the type it cannot be.
    const messages = compile('narrowedTypeErrors.ts')
      .diagnostics.filter((diagnostic) => diagnostic.code === 'TACTIQL1085')
      .map((diagnostic) => diagnostic.message);
    expect(messages[0]).toContain('a check that narrows "todo" gives it a type it cannot be');
    expect(messages[4]).toContain('the declared type of "props.todo" (Todo & { name: string; })');
    expect(messages[5]).toContain('the declared return type of "lie" (User)');
  });

  it('names a context made inside a function of the project where what it gives or is given is not followed', () => {
    expect(errors('contextFactoryErrors.tsx')).toEqual(['19:14 TACTIQL1001', '24:11 TACTIQL1055']);
    for (const diagnostic of compile('contextFactoryErrors.tsx').diagnostics) {
      expect(diagnostic.message).toContain(
        'is made by "createSafeContext" (`createSafeContext<Todo>()`), which makes a context inside a function',
      );
    }
  });

  it('follows a binding declared again with var', async () => {
    expect((await run('redeclared.ts', 'Redeclared')).value).toBe('todo 2');
    expect((await run('redeclared.ts', 'RedeclaredInLoop')).value).toBe('todo 3');
  });

  it('follows what a generic hook computes with useMemo from what it is given, and says a memo whose dependencies leave it out', async () => {
    expect((await run('genericHooks.ts', 'HookSorted')).value).toEqual(['user 1', 'user 2', 'user 3']);
    expect((await run('genericHooks.ts', 'HookFiltered')).value).toEqual([false, false]);
    expect((await run('genericHooks.ts', 'HookParts')).value).toEqual([['todo 2'], 'user 1', 1]);
    expect(errors('genericHooksErrors.ts')).toEqual(['9:88 TACTIQL1001']);
  });

  it('follows a member of what a generic helper is given (`nodesOf(connection)`), and says what may be, or goes, somewhere else', async () => {
    expect((await run('connectionHelpers.ts', 'HelpedNodes')).value).toEqual(['todo 1', 'todo 2']);
    expect((await run('connectionHelpers.ts', 'HelpedFlatNodes')).value).toEqual(['user 1', 'user 2']);
    expect((await run('connectionHelpers.ts', 'HelpedPushedNodes')).value).toEqual([false, true]);
    expect((await run('connectionHelpers.ts', 'HelpedEdges')).value).toEqual(['todo 1', 'todo 2']);
    expect((await run('connectionHelpers.ts', 'HelpedSecond')).value).toEqual('todo 2');
    expect((await run('connectionHelpers.ts', 'HelpedPage')).value).toEqual([['todo 1', 'todo 2'], 2]);
    expect(errors('connectionHelpers.ts')).toEqual([]);
    expect(errors('connectionHelpersErrors.ts')).toEqual([
      '39:74 TACTIQL1001',
      '42:120 TACTIQL1001',
      '45:74 TACTIQL1001',
      '48:77 TACTIQL1001',
      '51:76 TACTIQL1001',
      '54:20 TACTIQL1007',
      '30:17 TACTIQL1007',
      '60:23 TACTIQL1007',
    ]);
  });
}
