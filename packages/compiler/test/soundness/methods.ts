/** Methods: overrides, prototypes, mixins, and calls that run every implementation a type admits. Run by `soundness.test.ts`. */
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { compileLimit } from '../../../../vitest.shared.ts';
import { file } from './projects.ts';
import type { Suite } from './suite.ts';

export function methods(suite: Suite): void {
  const { compile, compilerOf, documents, errors, exported, failures, run } = suite;

  it('selects what each function of a list or object written out may read wherever a call reaches it, or reports the call', async () => {
    // However a call reaches a function held in a list or an object of the project, what
    // every function it may run reads is selected (the development guard passes on each),
    // or the call is an error: never a call that selects what only some of them read.
    const table: [string, unknown[], unknown][] = [
      ['Destructured', [], ['todo 1', 'user 1']],
      ['Alias', [], ['todo 1', 'user 1']],
      ['Index', [], ['todo 1', 'user 1']],
      ['LiteralIndex', [], 'user 1'],
      ['ComputedKey', ['author'], 'user 1'],
      ['Keys', [['text', 'author', 'done']], ['todo 1', 'user 1', false]],
      ['Values', [], ['todo 1', 'user 1', false]],
      ['Entries', [], ['text=todo 1', 'author=user 1', 'done=false']],
      ['EntriesLoop', [], ['todo 1', 'user 1', false]],
      ['MappedOut', [], ['todo 1', 'user 1']],
      ['Remapped', [], ['todo 1', 'user 1']],
      ['Filtered', ['x'], ['todo 1', 'user 1']],
      ['Found', ['Author'], 'user 1'],
      ['Helper', [], ['todo 1', 'user 1']],
      ['Optional', [], ['todo 1', 'user 1']],
      ['DestructuredLoop', [], ['todo 1', 'user 1']],
      ['FirstOf', [], 'todo 1'],
      ['Conditional', [false], 'user 1'],
      ['Methods', [], ['todo 1', false]],
      ['SpreadInto', [], ['todo 1', 'user 1', false]],
      ['Imported', ['author'], ['u1', 'todo 1', 'u1', false, 'user 1']],
      ['Returned', ['author'], 'user 1'],
      ['TupleIndex', [1], 'user 1'],
    ];
    expect(table.map(([fn]) => fn).sort()).toEqual(exported('registries.ts').sort());
    for (const [fn, args, value] of table)
      expect([fn, (await run('registries.ts', fn, ...args)).value]).toEqual([fn, value]);
    // A key computed from a prop selects what each function it may name reads.
    expect(documents('registries.ts').registries_ComputedKeyQuery).toMatch(
      /author \{[^}]*\bname\b[^]*\bdone\b[^]*\btext\b/,
    );
    // An index typed as some positions of a tuple (`i: 0 | 1`) selects what each function there reads, as a number does of a list.
    expect(documents('registries.ts').registries_TupleIndexQuery).toMatch(/author \{[^}]*\bname\b[^]*\btext\b/);
    // `.call`, `.apply`, `.bind`, one a `Map` holds, a callback a function of the project calls.
    expect(errors('registryErrors.ts')).toEqual([
      '26:34 TACTIQL1055',
      '31:34 TACTIQL1055',
      '36:62 TACTIQL1007',
      '41:10 TACTIQL1055',
      '47:40 TACTIQL1055',
    ]);
    expect(exported('registryErrors.ts')).toHaveLength(5);
    // Advice that applies to a list or object of functions: iterate it, or call by name (was: type the parameter, pass the id).
    const [called, , , , handed] = compile('registryErrors.ts').diagnostics;
    expect(called!.message).toContain('Call it directly: `column.cell(...)`');
    expect(handed!.message).toContain(
      'the function "({ cell }) => out.push(cell(todo))" gets it from the call it is handed to',
    );
  });

  it('selects what the method of every class or object of the project a receiver may be reads, or reports the call', async () => {
    // An override in a subclass (here, or of a class of another module), a class or object
    // implementing an interface, each implementation of an abstract method; an exported
    // function's parameter, which a caller out of sight may pass any of.
    const table: [string, unknown[], unknown][] = [
      ['Overridden', [false], 'todo 1'],
      ['Overridden', [true], 'user 1'],
      ['AnyBase', [{ render: (todo: { author?: { name: string } }) => todo.author?.name }], 'user 1'],
      ['Interface', [true], false],
      ['Interface', [false], '1'],
      ['Abstract', [true], 'u1'],
      ['Abstract', [false], 'todo 1'],
      ['Imported', [true], 'user 1'],
      ['Imported', [false], 'todo 1'],
    ];
    expect([...new Set(table.map(([fn]) => fn))].sort()).toEqual(exported('overrides.ts').sort());
    for (const [fn, args, value] of table)
      expect([fn, args, (await run('overrides.ts', fn, ...args)).value]).toEqual([fn, args, value]);
    // An abstract method nothing implements; an override that writes what an argument was computed from.
    expect(errors('overridesErrors.ts')).toEqual(['30:3 TACTIQL1004', '9:24 TACTIQL1007']);
  });

  it('selects what every override reads wherever the receiver comes from, when the compiler does not follow it to where it is made', async () => {
    // A factory or singleton of another module, a reassigned let, useMemo, useRef, useState, Map.get, a field, ??,
    // a static factory, a getter, a module-level let, a class picked by a conditional, an identity function,
    // an anonymous subclass, a subclass of a class implementing an interface; and what such a method returns.
    const table: [string, unknown[], unknown][] = [
      ['ImportedFactory', [], false],
      ['ImportedSingleton', [], false],
      ['Reassigned', [true], false],
      ['Memo', [true], false],
      ['Ref', [], false],
      ['State', [], false],
      ['InMap', ['done'], false],
      ['Field', [], false],
      ['FieldInitializer', [], false],
      ['Fallback', [true], false],
      ['StaticFactory', [], false],
      ['Getter', [], false],
      ['ModuleLet', [], false],
      ['ConditionalClass', [true], false],
      ['Identity', [], false],
      ['Anonymous', [], false],
      ['InterfaceSubclass', [true], false],
      ['Returned', [true], 'user 9'],
    ];
    expect(compile('receivers.ts').diagnostics).toEqual([]);
    expect(table.map(([fn]) => fn).sort()).toEqual(exported('receivers.ts').sort());
    for (const [fn, args, value] of table)
      expect([fn, (await run('receivers.ts', fn, ...args)).value]).toEqual([fn, value]);
  });

  it('widens a guard around a call of a function of the project that calls a method whose override runs a function out of sight', async () => {
    // A template method (this.each(f)), a field, a constructor-set field, ?., a static field, a closure,
    // an object's field, a helper on a module-level instance, on a parameter, in another module, on a
    // factory's result, a host of another module, a method held in a const; and the call in the component.
    const names = exported('guardOverrides.ts');
    expect(names).toHaveLength(15);
    expect(compile('guardOverrides.ts').diagnostics).toEqual([]);
    const documents_ = documents('guardOverrides.ts');
    for (const name of names) {
      expect([name, documents_[`guardOverrides_${name}Query`]]).toEqual([
        name,
        expect.not.stringContaining('@include'),
      ]);
      const flags = { on: false };
      expect([
        name,
        (
          await run('guardOverrides.ts', name, {
            flags,
            toggle: () => {
              flags.on = true;
            },
          })
        ).value,
      ]).toEqual([name, 'user 0']);
    }
  });

  it('selects what overridden static methods, mixins and class expressions read', async () => {
    const table: [string, unknown[], unknown][] = [
      ['Static', [true], false],
      ['StaticThis', [], false],
      ['Mixed', [], [['todo 1', false]]],
      ['MixedParameter', [], [['todo 1', false]]],
      ['Expression', [], ['user 1']],
      ['NamedExpression', [], [false]],
      ['MixinInterface', [true], [false]],
    ];
    expect(compile('classForms.ts').diagnostics).toEqual([]);
    expect(table.map(([fn]) => fn).sort()).toEqual(exported('classForms.ts').sort());
    for (const [fn, args, value] of table)
      expect([fn, (await run('classForms.ts', fn, ...args)).value]).toEqual([fn, value]);
  });

  it('selects what the type of the parameter of every function a call may run names (an implementation, an object literal, a generic subclass, a registry, a callback)', async () => {
    const table: [string, unknown[], unknown][] = [
      ['ThroughInterface', [], false],
      ['ObjectLiteral', [], 6],
      ['GenericImplementation', [], [false, true, false]],
      ['Registry', [], [['todo 1', false]]],
      ['CallbackNamed', [], [false]],
      ['CallbackInline', [], [false]],
      ['Direct', [], false],
    ];
    expect(compile('structuralImplementations.ts').diagnostics).toEqual([]);
    expect(table.map(([fn]) => fn).sort()).toEqual(exported('structuralImplementations.ts').sort());
    for (const [fn, args, value] of table)
      expect([fn, (await run('structuralImplementations.ts', fn, ...args)).value]).toEqual([fn, value]);
  });

  it('selects what class members of every spelling read (arrow fields, static arrow fields, #private and symbol-named methods), and says what to write for a class that keeps functions or data in fields', async () => {
    const table: [string, string, unknown][] = [
      ['classMembers.ts', 'ArrowFields', ['todo 1', false]],
      ['classMembers.ts', 'StaticArrow', 'todo 1'],
      ['classMembers.ts', 'PrivateMethod', 'todo 1'],
      ['classMembers.ts', 'SymbolMethod', false],
      ['classMemberAdvice.ts', 'TableMethod', [['todo 1', false]]],
      ['classMemberAdvice.ts', 'TableFunction', [['todo 1', false]]],
      ['classMemberAdvice.ts', 'ViewModelMethod', 'todo 1'],
    ];
    for (const file of ['classMembers.ts', 'classMemberAdvice.ts']) {
      expect(compile(file).diagnostics).toEqual([]);
      expect(
        table
          .filter(([at]) => at === file)
          .map(([, fn]) => fn)
          .sort(),
      ).toEqual(exported(file).sort());
    }
    for (const [file, fn, value] of table) expect([fn, (await run(file, fn)).value]).toEqual([fn, value]);
    const messages = compile('classMemberErrors.ts').diagnostics.map(
      (d) => `${d.line}:${d.column} ${d.code} ${d.message}`,
    );
    expect(
      messages.filter((message) => message.includes('"GenericTable" keeps the functions its constructor is given'))
        .length,
    ).toBe(2);
    expect(messages.some((message) => message.includes('renderTable(todos, columns)'))).toBe(true);
    expect(
      messages.some((message) =>
        /^28:28 TACTIQL1007 .*"TodoViewModel" keeps what its constructor is given.*new TodoViewModel\(\)\.title\(todo\)/.test(
          message,
        ),
      ),
    ).toBe(true);
    expect(messages.join('\n')).not.toContain('cannot see the code of');
  });

  it('follows Object.assign to the method it puts in, a provider an interface method places, and leaves out classes only test files make', async () => {
    // `Object.assign({ n: 1 }, { renderAssigned })` handed where an interface is expected (was: nothing selected, no diagnostic).
    expect(compile('objectAssigned.ts').diagnostics).toEqual([]);
    expect((await run('objectAssigned.ts', 'Assigned')).value).toBe(false);
    // A provider `layout().wrap(children)` places through an interface method (was: no TACTIQL1137, the guard threw at the read).
    expect(errors('providerByMethod.tsx')).toEqual(['13:40 TACTIQL1137']);
    // A subclass only a test file makes is no candidate for a class-typed parameter elsewhere.
    expect(compile('testOnlyRenderers.ts').diagnostics).toEqual([]);
    expect(Object.values(documents('testOnlyRenderers.ts')).join('\n')).not.toMatch(/\bauthor\b/);
    expect((await run('testOnlyRenderers.ts', 'TestOnly', true)).value).toEqual([false]);
    expect((await run('testOnlyRenderers.ts', 'TestOnly', false)).value).toEqual(['todo 1']);
  });

  it('runs what a prototype set or a method replaced after the value is made puts there, or names the statement', async () => {
    // Object.setPrototypeOf, Reflect.setPrototypeOf, __proto__, Object.create, Object.defineProperty(ies), Object.assign onto
    // it, X.prototype.m = f in this module and another, r.m = f, through an alias (was: the class's method, no diagnostic,
    // the guard threw at what the new one reads).
    expect(compile('prototypeWrites.ts').diagnostics).toEqual([]);
    const names = exported('prototypeWrites.ts');
    expect(names).toHaveLength(12);
    const values: Record<string, unknown> = {};
    for (const name of names) values[name] = (await run('prototypeWrites.ts', name)).value;
    expect(Object.values(values).every((value) => value !== undefined)).toBe(true);
    expect(values.SetPrototype).toBe(false);
    expect(values.PrototypeObject).toBe((await run('prototypeWrites.ts', 'PrototypeObject')).value);
    // A prototype the compiler does not follow, a getter: TACTIQL1055 naming the statement, and the advice compiles and runs.
    expect(
      compile('prototypeWriteErrors.ts').diagnostics.map((d) => `${d.line}:${d.column} ${d.code} ${d.message}`),
    ).toEqual([
      expect.stringMatching(
        /^14:10 TACTIQL1055 .*"Object\.setPrototypeOf\(r, proto\)" sets the prototype of a value it may be called on/,
      ),
      expect.stringMatching(/^20:10 TACTIQL1055 .*"Object\.defineProperty\(r, 'render', \{ get: .*" writes "render"/),
    ]);
    expect(compile('prototypeWriteAdvice.ts').diagnostics).toEqual([]);
    expect((await run('prototypeWriteAdvice.ts', 'DeclaredInClass')).value).toBe(false);
    expect((await run('prototypeWriteAdvice.ts', 'CalledByName')).value).toBeDefined();
  });

  it('runs what a function a function returns reads, kept, picked or handed to a library function, or names the call', async () => {
    // A function written in a return or an arrow's body, of this module or another, a method, closing over a key, in an
    // object or list returned, passed through a function returning its argument, several, nested (was: TACTIQL1001 at the
    // returned function and TACTIQL1055 at the call); one handed to a library function, picked by a key, a condition or a
    // default, or made by a call (was: compiled, and the guard threw at what it reads).
    expect(compile('returnedFns.ts').diagnostics).toEqual([]);
    expect(compile('returnedFnMakers.ts').diagnostics).toEqual([]);
    const args: Record<string, unknown[]> = {
      Several: [true],
      PickedByKey: ['done'],
      PickedByCondition: [true],
      PickedByDefault: [undefined],
    };
    const names = exported('returnedFns.ts');
    expect(names).toHaveLength(20);
    const values: Record<string, unknown> = {};
    for (const name of names) values[name] = (await run('returnedFns.ts', name, ...(args[name] ?? []))).value;
    for (const name of names)
      expect([name, values[name] === undefined || String(values[name]).includes('undefined')]).toEqual([name, false]);
    expect(values).toMatchObject({
      AtOnce: 'todo 1',
      ExpressionBody: 'false',
      OtherKept: 'false',
      Method: 'todo 1',
      ClosedKey: 'false',
      ClosedKeyOther: '1',
      ObjectOf: 'todo 1',
      ObjectOfAtOnce: 'false',
      ListOf: '1,todo 1',
      Identity: 'todo 1',
      IdentityLocal: 'false',
      Several: 'false',
      Nested: '<todo 1>',
      MadeInList: 'todo 1,false',
    });
    expect((await run('returnedFns.ts', 'Several', false)).value).toBe('todo 1');
    expect((await run('returnedFns.ts', 'PickedByKey', 'text')).value).toMatch(/^todo 1,todo 2/);
    // The key a factory closes over is what its calls pass (`facByKey('text')`), not every field its type allows; which
    // depends on every module that may call it.
    const sorted = documents('returnedFns.ts').returnedFns_SortedQuery!.replace(/\s+/g, ' ');
    expect(sorted).toContain('text');
    expect(sorted).not.toMatch(/\bdone\b|\bauthor\b/);
    expect(compile('returnedFns.ts').dependencies).toContain(file('prototypeWrites.ts'));
    // A factory calling itself, a returned list a caller adds to, a function a library call picks: one error naming the call.
    expect(
      compile('returnedFnErrors.ts').diagnostics.map(
        (d) => `${d.line}:${d.column} ${d.code}[${d.recipe}] ${d.message}`,
      ),
    ).toEqual([
      expect.stringMatching(
        /^8:10 TACTIQL1055\[call-function-list\] .*"facDeep\(n - 1\)" is a call of "facDeep" in itself, and the compiler follows what a call returns only 8 calls deep/,
      ),
      expect.stringMatching(
        /^17:37 TACTIQL1055\[write-holder-out\] .*"facShared" is changed at returnedFnErrors\.ts:20:3 \(`facSharedList\(\)\.push\(facOther\)`\)/,
      ),
      expect.stringMatching(
        /^25:47 TACTIQL1055\[call-function-list\] .*"facPickFrom\(facCellsOut, key\)" is a function that call returns.*`\(item\) => cells\[key\]\(item\)`/,
      ),
    ]);
    expect(compile('returnedFnAdvice.ts').diagnostics).toEqual([]);
    expect((await run('returnedFnAdvice.ts', 'Recursive')).value).toBe('todo 1');
    expect((await run('returnedFnAdvice.ts', 'ChangedByCaller')).value).toBe('1,todo 1');
    expect((await run('returnedFnAdvice.ts', 'LibraryPick', 'done')).value).toMatch(/^false/);
  });

  it('runs what a Map, a ref, state, a getter, an object of another module or a computed pattern keeps, or names where it is lost', async () => {
    // A Map written out and only read, by a key, a union of keys or any key; a ref, also assigned; state, also set; a getter, of
    // an instance or of any value of its class; a singleton of another module; one a third module fills in; `const { [kind]: W }`
    // (was: TACTIQL1055 at each, but for the singleton).
    expect(compile('keptFns.ts').diagnostics).toEqual([]);
    const args: Record<string, unknown[]> = {
      MapUnion: ['done'],
      MapAnyKey: ['author'],
      RefSet: [true],
      StateSet: [true],
      Destructured: ['done'],
    };
    const names = exported('keptFns.ts');
    expect(names).toHaveLength(12);
    const values: Record<string, unknown> = {};
    for (const name of names) values[name] = (await run('keptFns.ts', name, ...(args[name] ?? []))).value;
    expect(values).toMatchObject({
      MapLiteral: 'false',
      MapUnion: 'false',
      MapAnyKey: 'user 1',
      Ref: 'false',
      RefSet: 'false',
      State: 'false',
      // (The test's useState runs no setter: what it sets is selected, below.)
      StateSet: 'todo 1',
      Getter: 'false',
      GetterByType: 'false',
      Singleton: 'false',
      Filled: 'todo 1',
      Destructured: 'false',
    });
    const kept = documents('keptFns.ts');
    const document = (name: string) => kept[`keptFns_${name}Query`]!.replace(/\s+/g, ' ');
    // A key picks its entry only; what a setter sets and what a third module fills in are selected too.
    expect(document('MapLiteral')).not.toMatch(/\btext\b/);
    expect(document('MapUnion')).toMatch(/\bdone\b.*\btext\b|\btext\b.*\bdone\b/);
    expect(document('StateSet')).toMatch(/\bauthor\b/);
    expect(document('Filled')).toMatch(/\bauthor\b/);
    // A Map changed, a ref or setter handed on, a setter given a function the compiler cannot see the returns of: TACTIQL1055 naming it.
    expect(
      compile('keptFnErrors.ts').diagnostics.map((d) => `${d.line}:${d.column} ${d.code}[${d.recipe}] ${d.message}`),
    ).toEqual([
      expect.stringMatching(
        /^9:10 TACTIQL1055\[keep-a-key\] .*"growing" is changed at keptFnErrors\.ts:8:3 \(`growing\.set\('done', keptDone\)`\)/,
      ),
      expect.stringMatching(
        /^17:10 TACTIQL1055\[keep-a-key\] .*"ref" is handed on at keptFnErrors\.ts:16:3 \(`keepRef\(ref\)`\), where what is assigned to "ref\.current" is out of sight/,
      ),
      expect.stringMatching(
        /^25:10 TACTIQL1055\[keep-a-key\] .*"setRender" is handed on at keptFnErrors\.ts:24:19 \(`keepSetter\(setRender\)`\), where what it sets is out of sight/,
      ),
      expect.stringMatching(
        /^31:10 TACTIQL1055\[keep-a-key\] .*"setRender" is given a function at keptFnErrors\.ts:30:19 \(`setRender\(pickUpdate\(\)\)`\), which React calls/,
      ),
    ]);
    // Each one advises keeping a key and picking from an object written out (keptFnAdvice.ts), which runs.
    expect(compile('keptFnAdvice.ts').diagnostics).toEqual([]);
    expect((await run('keptFnAdvice.ts', 'KeyInState')).value).toBe('false');
    expect((await run('keptFnAdvice.ts', 'KeyInRef')).value).toBe('false');
  });

  it(
    'distinguishes a fresh instance from copied methods even when a constructor or cast changes the receiver',
    () => {
      const name = 'rowFactoryCaller.tsx';
      const caller = file(name);
      const owner = file('rowFactory.ts');
      const source = readFileSync(owner, 'utf8');
      const page = readFileSync(caller, 'utf8');
      const compiler = compilerOf(name);
      const problems = () => failures(compiler.check([caller]).diagnostics);
      const clean = () => {
        expect(problems()).toEqual([]);
        expect(Object.values(documents(name)).join('\n')).toMatch(/\btext\b/);
      };
      clean();
      try {
        compiler.update({ overlay: { [owner]: source.replace('row: Row) {}', 'row: Row) { return copy(other); }') } });
        expect(problems()).toMatchObject([
          { code: 'TACTIQL1001', message: expect.stringContaining('RowFactory.make().build') },
          { code: 'TACTIQL1055', recipe: 'declare-method-in-class', message: expect.stringContaining('constructor') },
        ]);
        const cast = page
          .replace('{ RowFactory,', '{ copy, other, RowFactory,')
          .replace('RowFactory.make().captionFor', '(copy(other) as RowFactory).captionFor');
        compiler.update({ overlay: { [caller]: cast, [owner]: source } });
        expect(problems()).toMatchObject([
          { code: 'TACTIQL1055', recipe: 'declare-method-in-class', message: expect.stringContaining('captionFor') },
        ]);
        // Copying the same descriptors in a second statement does not write
        // onto the factory. The copy may still reach a call through an alias.
        const copied = source.replace(
          ', Object.getOwnPropertyDescriptors(source))',
          ');\n  Object.defineProperties(result, Object.getOwnPropertyDescriptors(source))',
        );
        compiler.update({ overlay: { [owner]: copied, [caller]: page } });
        clean();
        compiler.update({ overlay: { [caller]: cast } });
        expect(problems()).toMatchObject([{ code: 'TACTIQL1055', message: expect.stringContaining('captionFor') }]);
        // The write target alone changes. The compiler must check the call
        // again even though the factory and caller are identical.
        compiler.update({
          overlay: {
            [caller]: page,
            [owner]: copied.replace('Object.create(Object.getPrototypeOf(source))', 'RowFactory as any'),
          },
        });
        expect(problems().some((d) => d.code === 'TACTIQL1055' && d.message.includes('captionFor'))).toBe(true);
        compiler.update({
          overlay: {
            [caller]: page,
            [owner]: copied.replace("new RowFactory({ id: 'plain' })", 'copy(other) as RowFactory'),
          },
        });
        expect(problems().some((d) => d.code === 'TACTIQL1055' && d.message.includes('captionFor'))).toBe(true);
      } finally {
        compiler.update({ overlay: { [caller]: page, [owner]: source } });
      }
      clean();
    },
    compileLimit(1),
  );

  it('makes a call that runs every implementation a type admits depend on modules it does not import', () => {
    // A subclass in a module the caller does not reach can add an override (was: not a dependency, so watch mode kept the old query).
    const caller = compile('dispatchCaller.ts');
    expect(caller.diagnostics).toEqual([]);
    expect(caller.dependencies).toContain(file('dispatchPlain.ts'));
    // A second call of the same member on the same type takes the answer computed for the first: it depends on the same.
    expect(compile('dispatchSharedQuery.ts').depends.names).toContain('paintOnce');
    const again = compile('dispatchSharedFragment.ts');
    expect(again.diagnostics).toEqual([]);
    expect(again.depends.names).toContain('paintOnce');
    expect(again.dependencies).toContain(file('dispatchPlain.ts'));
  });

  it('compiles a call that runs every implementation again when a module it does not import starts writing one', () => {
    const plain = file('dispatchPlain.ts');
    const original = readFileSync(plain, 'utf8');
    const before = compile('dispatchCaller.ts');
    const compiler = compilerOf('dispatchCaller.ts');
    // What it looked up by name, rather than every module of the project: an edit elsewhere leaves it alone.
    expect(before.depends.names).toContain('render');
    expect(compiler.writesMember(plain, before.depends.names)).toBe(false);
    expect(Object.values(documents('dispatchCaller.ts')).join('\n')).not.toMatch(/\btags\b/);
    try {
      compiler.update({
        overlay: {
          [plain]:
            "import type { Todo } from '../graphql';\nimport { DispatchBase } from './dispatchBase';\n\n// Overrides render now.\nexport class DispatchPlain extends DispatchBase {\n  render(todo: Todo): unknown {\n    return todo.tags;\n  }\n}\n",
        },
      });
      // What a session asks of the changed module: it writes a member the caller looked up.
      expect(compiler.writesMember(plain, before.depends.names)).toBe(true);
      expect(Object.values(documents('dispatchCaller.ts')).join('\n')).toMatch(/\btags\b/);
    } finally {
      compiler.update({ overlay: { [plain]: original } });
    }
  });

  it('compiles a call that runs every implementation again when a type a module writing one imports changes', () => {
    // The writer's class is a ShapePainter only as dispatchShapeKind.ts says: an edit there, which writes no member of
    // the name, changes what the caller runs (was: the writer's imports were not among its dependencies after 6d00724f).
    const kind = file('dispatchShapeKind.ts');
    const original = readFileSync(kind, 'utf8');
    const before = compile('dispatchShapeCaller.ts');
    const compiler = compilerOf('dispatchShapeCaller.ts');
    expect(before.diagnostics).toEqual([]);
    expect(before.depends.files).toContain(kind);
    expect(compiler.writesMember(kind, before.depends.names)).toBe(false);
    expect(Object.values(documents('dispatchShapeCaller.ts')).join('\n')).not.toMatch(/\btags\b/);
    try {
      compiler.update({ overlay: { [kind]: original.replace("'other'", "'painter'") } });
      expect(compiler.changes(before.depends, new Set([kind]), new Set())).toBe(true);
      expect(Object.values(documents('dispatchShapeCaller.ts')).join('\n')).toMatch(/\btags\b/);
    } finally {
      compiler.update({ overlay: { [kind]: original } });
    }
  });

  it('says nothing of an object of plain helpers handed to several calls that give its functions no schema data', async () => {
    // As the runtime's refetch rule hands `{ refOf, keyOf }` to `decidable(result)` and `decide(result, ...)` (after the merge with main: was TACTIQL1018 at each).
    expect(compile('helpersPassedTwice.ts').diagnostics).toEqual([]);
    expect((await run('helpersPassedTwice.ts', 'DecideTodos')).value).toEqual(['a', expect.any(String)]);
  });

  it('runs what a call passes for the parameter a function of another module returns, or names the call', async () => {
    // `passOn(doneOnly)`, `passOnOr(undefined, doneOnly)` (was: TACTIQL1007, the higher-order component it cannot see through).
    expect(compile('returnedParameter.ts').diagnostics).toEqual([]);
    expect((await run('returnedParameter.ts', 'PassedOn')).value).toBe(false);
    expect((await run('returnedParameter.ts', 'PassedOnOr')).value).toBe(false);
    // `<Widget>` of `passOn<typeof TextWidget>(DoneWidget)` (was: TextWidget's fragment, no diagnostic, the guard threw at `done`),
    // and of a function that may return its other argument (was the same; now TACTIQL1055 naming the call; a callback, TACTIQL1007 as before).
    const tags = compile('returnedParameterTags.tsx');
    expect(
      tags.operations.find((operation) => operation.name === 'returnedParameterTags_TagPassedOnQuery')!.document,
    ).toMatch(/\bdone\b/);
    // A wrapper declared without code, as `memo` is: what it is given (after the merge with main: was TACTIQL1055 for `<Memo>` of `memo(Card)`).
    expect(
      tags.operations.find((operation) => operation.name === 'returnedParameterTags_TagKeptAsIsQuery')!.document,
    ).toMatch(/\bdone\b/);
    expect(tags.diagnostics.map((d) => `${d.line}:${d.column} ${d.code} ${d.message}`)).toEqual([
      expect.stringMatching(
        /^14:58 TACTIQL1055 Cannot see which components "<Widget>" may render: .*"passOnLast<typeof TextWidget>\(TextWidget, DoneWidget\)" is a component that call returns/,
      ),
      expect.stringMatching(/^19:15 TACTIQL1007 .*passOnLast/),
    ]);
  });

  it('selects what every component a JSX tag picked at run time may render reads, or names the tag', () => {
    // A map, a conditional, a function of another module, a let, a switch, a list, a local map, ||,
    // useMemo, a spread of props, a component passed as a prop, memo() and forwardRef().
    expect(compile('pickedComponents.tsx').diagnostics).toEqual([]);
    const picked = documents('pickedComponents.tsx');
    const names = exported('pickedComponents.tsx');
    expect(names).toHaveLength(12);
    for (const name of names) {
      const document = picked[`pickedComponents_${name}Query`]!;
      expect([name, /\bdone\b/.test(document), /\btext\b/.test(document)]).toEqual([name, true, true]);
    }
    // What lazy() makes renders the component its loader loads (was TACTIQL1055 at 14:58: see lazyParents.tsx). (A computed pattern
    // is followed: was TACTIQL1055 at 8:58.)
    expect(compile('pickedComponentErrors.tsx').diagnostics).toEqual([]);
    const lazyDone = compile('pickedComponentErrors.tsx').operations.find(
      (operation) => operation.name === 'pickedComponentErrors_FromLazyQuery',
    )!.document;
    expect(lazyDone).toMatch(/\bdone\b/);
    const computed = compile('pickedComponentErrors.tsx').operations.find(
      (operation) => operation.name === 'pickedComponentErrors_FromComputedPatternQuery',
    )!.document;
    expect([/\bdone\b/.test(computed), /\btext\b/.test(computed)]).toEqual([true, true]);
  });

  it('reports a call of a function of an object another module changes, naming where', () => {
    // An assignment where it is imported, `Object.assign`, a computed key, through a re-export
    // and `import * as`, through `import()`: never what the function written there reads.
    expect(errors('changedRegistries.ts')).toEqual([
      '13:10 TACTIQL1055',
      '16:10 TACTIQL1055',
      '19:10 TACTIQL1055',
      '22:10 TACTIQL1055',
      '25:10 TACTIQL1055',
    ]);
    expect(exported('changedRegistries.ts').filter((name) => /^[A-Z]/.test(name))).toHaveLength(5);
    const messages = compile('changedRegistries.ts').diagnostics.map((diagnostic) => diagnostic.message);
    expect(messages[0]).toContain(
      'but "assigned" is changed at changedRegistriesWriter.ts:6:1 (`assigned.text = (todo) => todo.author?.name`), so the functions it holds are not all written where it is declared. Write every function where "assigned" is declared and have no module change it',
    );
    expect(messages[1]).toContain('"merged" is changed at changedRegistriesWriter.ts:7:1 (`Object.assign(merged,');
    expect(messages[2]).toContain(
      '"keyed" is changed at changedRegistriesWriter.ts:9:1 (`keyed[key] = (todo) => todo.id`)',
    );
    expect(messages[3]).toContain(
      '"reexported" is changed at changedRegistriesWriter.ts:10:1 (`again.reexported.text = (todo) => todo.author?.id`)',
    );
    expect(messages[4]).toContain(
      '"loaded" is changed at changedRegistriesWriter.ts:11:6 (`import(\'./changedRegistries\')`)',
    );
  });

  it('reports a call of a function of an object its own module changes, naming where', () => {
    // Before, the call was followed through the literal alone (a replaced function's reads were not
    // selected), or reported as a function type (TACTIQL1007) with the assigned function untraced (TACTIQL1001).
    expect(
      compile('changedHere.ts').diagnostics.map(
        (diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code}[${diagnostic.recipe}]`,
      ),
    ).toEqual(['13:10 TACTIQL1055[write-holder-out]', '16:10 TACTIQL1055[write-holder-out]']);
    const messages = compile('changedHere.ts').diagnostics.map((diagnostic) => diagnostic.message);
    expect(messages[0]).toContain(
      'but "cells" is changed at changedHere.ts:7:1 (`cells.done = (todo: Todo) => todo.done`)',
    );
    expect(messages[1]).toContain(
      'but "replaced" is changed at changedHere.ts:10:1 (`replaced[\'text\'] = (todo: Todo) => todo.done`)',
    );
  });
}
