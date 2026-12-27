/** Functions kept in values (a const Map, a prototype, a default, a factory): the call runs each one it may be. Run by `soundness.test.ts`. */
import { basename } from 'node:path';
import { beforeAll, expect, it } from 'vitest';
import { screenFixtureOf, why, whyFile, type Compiler } from '../../src/index.ts';
import { file } from './projects.ts';
import type { Suite } from './suite.ts';

export function functionsHeld(suite: Suite): void {
  let ownCompiler: Compiler;
  beforeAll(() => {
    ownCompiler = suite.ownCompiler;
  });
  const { compile, compilerOf, documents, errors, exported, failures, flat, reportedDocuments, run, runProgram } =
    suite;

  it('follows a call of a method to a function put on its prototype, as to the method declared in the class', async () => {
    // A function written to a member is followed (see writes.ts), so this is not TACTIQL1001 any more: what it reads is selected.
    expect(errors('prototypeMethod.ts')).toEqual([]);
    expect((await run('prototypeMethod.ts', 'Extra')).value).toEqual(['todo 1', false]);
    expect((await run('prototypeMethodAdvised.ts', 'Extra')).value).toEqual(['todo 1', false]);
  });

  it('selects what a function taking a whole parameter reads of a copy of schema data on the data copied, and says what to pass when the copy holds other data', async () => {
    expect((await run('dataCopy.ts', 'Copy')).value).toEqual([true, 'todo 2']);
    expect((await run('dataCopy.ts', 'Override')).value).toEqual([true, 'x']);
    expect((await run('dataCopy.ts', 'Nested')).value).toBe('user 2');
    const action = await run('dataCopy.ts', 'Action');
    expect([action.value, action.sent.at(-1)]).toEqual([
      true,
      { operation: expect.stringMatching(/deleteTodoMutation$/), variables: { id: '2' } },
    ]);
    expect(documents('dataCopy.ts').dataCopy_MixedQuery).toMatch(/\by\b/);
    // One error, at the copy: not one for each property it copies.
    expect(errors('dataCopyErrors.ts')).toEqual(['9:21 TACTIQL1007', '13:21 TACTIQL1007']);
    const messages = compile('dataCopyErrors.ts').diagnostics.map((diagnostic) => diagnostic.message);
    expect(messages[0]).toBe(
      '"authorName" takes "t" whole, so what it reads of a copy is selected on the data copied, "first!", and the copy also holds "author: second!.author", ' +
        'which may hold other schema data that would not be selected. Pass the data itself, authorName(first!), and give "authorName" what you would write over it as a parameter of its own.',
    );
    expect(messages[1]).toContain('and the copy also spreads "second!"');
    expect(compile('dataCopyAdvised.ts').diagnostics).toEqual([]);
    expect((await run('dataCopyAdvised.ts', 'Other')).value).toBe('user 2');
  });

  it('selects what a component or function reads of a copy of schema data on the data copied, wherever the copy is made', () => {
    // Was: a copy handed to a component (in place, in a const, from a helper, as children or a render prop's value)
    // selected nothing and said nothing; one handed to a function did so unless written in place; a list of copies
    // selected every field one level deep, with TACTIQL1016 for each field that takes arguments, and not what the rows'
    // components read further down; copies handed to a package's grid did not select its columns' fields. A copy's type
    // is now the data's (`TypeFacts.copyOf`), so every rule that follows the data follows the copy.
    const documents = reportedDocuments('copyProps.tsx');
    const of = (name: string) => flat(documents[`copyProps_${name}Query`]!);
    const fields = (name: string) =>
      [...of(name).matchAll(/\b([a-z]\w*)\b(?= |$)/g)]
        .map((match) => match[1])
        .filter(
          (field) =>
            !['query', 'fragment', 'on', 'todos', 'limit', '__typename'].includes(field!) &&
            !/^todos_/.test(field!) &&
            !/^copyProps_/.test(field!),
        );
    expect(of('Override')).toMatch(
      /fragment copyProps_Show_todo on Todo \{ __typename author \{ __typename name \} \}/,
    );
    expect(of('Plain')).toMatch(/copyProps_ShowText_todo on Todo \{ __typename text \}/);
    expect(of('InConst')).toMatch(/copyProps_Show_todo on Todo \{ __typename author \{ __typename name \} \}/);
    expect(of('FromHelper')).toMatch(/copyProps_Flagged_todo on Todo \{ __typename done \}/);
    // The rows of a list of copies, and what the row's own component reads of each.
    for (const name of ['ListOfCopies', 'FilteredCopies']) {
      expect(of(name)).toMatch(/copyProps_Table_rows on Todo \{ __typename id text \.\.\.copyProps_RowAuthor_row \}/);
      expect(of(name)).toMatch(/copyProps_RowAuthor_row on Todo \{ __typename author \{ __typename name \} \}/);
      expect(of(name)).not.toMatch(/comments|tags/);
    }
    expect(of('ListSpread')).toMatch(/copyProps_Plainlist_rows on Todo \{ __typename done id \}/);
    expect(of('NestedSpreadAttribute')).toMatch(/copyProps_ShowText_todo on Todo \{ __typename text \}/);
    expect(of('AsChildren')).toMatch(/copyProps_Slot_children on Todo \{ __typename tags \}/);
    expect(of('ThroughContext')).toMatch(/todos\(limit: 1\) \{ __typename text \}/);
    expect(of('RenderProp')).toMatch(/copyProps_Render_value on Todo \{ __typename done \}/);
    // A field written over is selected with the rest the fragment reads (its value is the one written), and nothing is said.
    expect(of('Overridden')).toMatch(/copyProps_ShowBoth_todo on Todo \{ __typename done text \}/);
    // Copies handed to a package's grid: as the rows themselves.
    expect(fields('PackageCopies')).toEqual(fields('PackageRows'));
    expect(fields('PackageRows')).toEqual(['author', 'name', 'done', 'text']);
    expect(of('TwoSpreads')).toMatch(
      /copyProps_ShowAuthor_todo on Todo \{ __typename author \{ __typename name \} text \}/,
    );
    // The same copies handed to functions.
    expect(of('CallInConst')).toMatch(/copyProps_authorName_t on Todo \{ __typename author \{ __typename name \} \}/);
    expect(of('CallFromHelper')).toMatch(
      /copyProps_authorName_t on Todo \{ __typename author \{ __typename name \} \}/,
    );
    expect(of('CallListOfCopies')).toMatch(
      /copyProps_texts_rows on Todo \{ __typename author \{ __typename name \} text \}/,
    );
    // The data spread into an element's props, where the component takes its props as the data (was: TACTIQL1007 naming User
    // data, with TACTIQL1002 for note); and the rest of the data (was: only the key selected, and nothing said).
    for (const name of ['SpreadProps', 'SpreadPropsExtra', 'SpreadPropsCopy']) {
      expect(of(name)).toMatch(/copyProps_ShowProps_props on Todo \{ __typename author \{ __typename name \} text \}/);
    }
    expect(of('RestWhole')).toMatch(
      /copyProps_ShowWhole_todo on Todo \{ __typename author \{ __typename name \} text \}/,
    );
    expect(of('RestCalled')).toMatch(/copyProps_authorName_t on Todo \{ __typename author \{ __typename name \} \}/);
    // Said: a copy in an object of a component that gets no fragment for it, as the data itself there; one handed to a
    // package function whose type lets it read anything (React's cloneElement, its props `Partial<any>` from the element: the
    // stub's took them as a function declared without a body, TACTIQL1007; before that "User data", with TACTIQL1016); the
    // rest of an object typed with the fields it keeps, an Omit that includes a field with arguments (one TACTIQL1016 naming
    // it: was TACTIQL1007 naming User data beside it); and a copy that also holds, under a field of the data copied, schema
    // data of another selection (of the same one, the field is selected there: OtherAuthor).
    expect(errors('copyProps.tsx')).toEqual([
      '67:14 TACTIQL1001',
      '71:32 TACTIQL1007',
      '94:57 TACTIQL1352',
      '121:33 TACTIQL1016',
      '188:21 TACTIQL1007',
      '211:28 TACTIQL1007',
    ]);
    expect(of('OtherAuthor')).toMatch(
      /todos\(limit: 2\) \{ __typename author \{ __typename \} \.\.\.copyProps_ShowAuthor_todo \}/,
    );
    expect(of('OtherAuthor')).toMatch(
      /copyProps_ShowAuthor_todo on Todo \{ __typename author \{ __typename name \} text \}/,
    );
    expect(compile('copyProps.tsx').diagnostics.find((diagnostic) => diagnostic.line === 121)!.message).toBe(
      '"rest" is passed as "todo", typed Omit<Todo, \'id\'>, which includes "note": note takes arguments, so the query cannot fetch it as a plain ' +
        'field. Type "todo" by the fields "ShowRest" reads, Pick<Todo, ...>, or leave note out as well: Omit<Todo, \'id\' | \'note\'>.',
    );
    expect(compile('copyProps.tsx').diagnostics.find((diagnostic) => diagnostic.line === 188)!.message).toBe(
      '"<ShowProps>" takes its props whole, so what it reads of them is selected on the data spread into them, "todo!", and they also hold ' +
        '"author={other!.author}", which may hold other schema data that would not be selected. Pass the data as a prop of its own, <ShowProps ' +
        "todo={todo!} />, typed with the data's type.",
    );
    expect(compile('copyProps.tsx').diagnostics.find((diagnostic) => diagnostic.line === 94)!.message).toContain(
      'is Todo data handed to "cloneElement"',
    );
    expect(compile('copyProps.tsx').diagnostics.find((diagnostic) => diagnostic.line === 211)!.message).toBe(
      '"{ ...todo, author: other.author }" is a copy of Todo data that also holds "author: other.author", other schema data: what <ShowAuthor> reads of the ' +
        'copy is selected on the data copied, so a field it reads of "author" would be missing. Pass the data itself, and what you write over it as a prop of its own.',
    );
  });

  it('says what a tag it cannot follow returns, with the advice to call the function by its name', () => {
    expect(errors('taggedByValue.ts')).toEqual(['6:10 TACTIQL1001']);
    const [tagged] = failures(compile('taggedByValue.ts').diagnostics);
    expect(tagged!.message).toContain(
      'it is what the tag "tag" returns, and the compiler follows what a tag returns only where it names its functions',
    );
    expect(tagged!.recipe).toBe('call-it-by-name');
  });

  it('follows a tag named where it is used that starts its own query as a call by name: what is read of it is added to that query', async () => {
    // Was: TACTIQL1001 on each, '"firstTodo" may run "firstTodo" (or any function of its type)': a tag got no consumer
    // fragment, though its function is named, as `firstTodo(strings)`'s is.
    expect(errors('taggedByName.ts')).toEqual([]);
    for (const [name, value] of [
      ['ByName', 'todo 1'],
      ['ByConst', false],
      ['Imported', 'todo 2'],
    ] as const) {
      expect([name, (await runProgram('taggedByName.ts', 'taggedByName.ts', name)).value]).toEqual([name, value]);
    }
  });

  it('says to call a function chosen by ?: where it is chosen, and the advice runs', async () => {
    expect(compile('chosenFunction.ts').diagnostics[0]!.message).toContain(
      '"t" is a parameter of one of the two functions "pick" chooses between with "flag ? ... : ...", and a call of "pick" is not followed into a function chosen that way. ' +
        'Give each function a name and call the one chosen where it is chosen: const pickB = (t: Todo) => t.done; then flag ? text(todo) : pickB(todo) in place of pick(todo).',
    );
    expect((await run('chosenFunctionAdvised.ts', 'Chosen', true)).value).toBe('todo 1');
    expect((await run('chosenFunctionAdvised.ts', 'Chosen', false)).value).toBe(false);
    // Both functions written in the ?:: one error, whose advice names both, with the other read as related.
    const both = failures(compile('chosenFunction.ts').diagnostics).find((diagnostic) => diagnostic.line === 15)!;
    expect(errors('chosenFunction.ts')).toEqual(['9:43 TACTIQL1001', '15:38 TACTIQL1001']);
    expect(both.message).toContain(
      'const chooseA = (t: Todo) => t.text; const chooseB = (t: Todo) => t.done; then flag ? chooseA(todo) : chooseB(todo) in place of choose(todo).',
    );
    expect(both.message).toContain('The other function chosen reads it too (listed as related): this fixes both.');
    expect(both.related?.map((related) => `${related.line}:${related.column}`)).toEqual(['15:60']);
    expect((await run('chosenFunctionAdvised.ts', 'Both', true)).value).toBe('todo 1');
    expect((await run('chosenFunctionAdvised.ts', 'Both', false)).value).toBe(false);
    // Through an action of another module: one error, in the module with the code to change, and none where the action is.
    expect(errors('chosenAction.ts')).toEqual(['11:50 TACTIQL1001']);
    // (Was the fallback, "Receive the data as a parameter": the advice is to call each function by its name.)
    expect(
      [...failures(compile('chosenFunction.ts').diagnostics), ...failures(compile('chosenAction.ts').diagnostics)].map(
        (diagnostic) => diagnostic.recipe,
      ),
    ).toEqual(Array(3).fill('call-it-by-name'));
    expect(errors('chosenActionHook.ts')).toEqual([]);
    // The fragment its mutation spreads for what chosenAction.ts passes is not made there: \`check\` of the hook's module alone
    // still shows that module's error, the cause, and not TACTIQL2004.
    const alone = compilerOf('chosenActionHook.ts').check([file('chosenActionHook.ts')]).diagnostics;
    expect(
      alone.map(
        (diagnostic) => `${basename(diagnostic.file)}:${diagnostic.line}:${diagnostic.column} ${diagnostic.code}`,
      ),
    ).toEqual(['chosenAction.ts:11:50 TACTIQL1001']);
    expect(compile('chosenActionHook.ts').dependencies).toContain(file('chosenAction.ts'));
  });

  it('follows a prototype another module sets on a value, or a method it writes there, as a bundle runs it', async () => {
    // Was (main at e329c37): SetProto, ReflectProto, Dunder, Reexported, Namespaced and Unimported compiled with no
    // diagnostic and a query without done; each threw at the read of done (silent at build time).
    expect(compile('xprotoReaders.ts').diagnostics).toEqual([]);
    const done = {
      SetProto: false,
      ReflectProto: false,
      Dunder: false,
      Reexported: false,
      Namespaced: false,
      Unimported: false,
    };
    const author = Object.fromEntries(
      [
        'Define',
        'Defines',
        'Assign',
        'Upgraded',
        'Prepared',
        'UpgradedElsewhere',
        'ProtoDefine',
        'ProtoDefines',
        'ProtoAssign',
      ].map((fn) => [fn, 'user 1']),
    );
    for (const [fn, value] of Object.entries({ ...done, ...author })) {
      // The oracle: the program runs with what the document fetched; a read it does not fetch throws.
      expect([fn, (await runProgram('xprotoEntry.ts', 'xprotoReaders.ts', fn)).value]).toEqual([fn, value]);
    }
    // A prototype the compiler cannot tell, set in another module: TACTIQL1055 naming that write.
    expect(
      compile('xprotoUnknownReader.ts').diagnostics.map(
        (d) => `${d.line}:${d.column} ${d.code}[${d.recipe}] ${d.message}`,
      ),
    ).toEqual([
      '6:10 TACTIQL1055[declare-method-in-class] Cannot see which functions "xUnknown.render" may be: it is called with schema data, and what those ' +
        'functions read has to be added to the query, but "Object.setPrototypeOf(xUnknown, loadPrototype())" (xprotoUnknown.ts:7:3) sets the prototype ' +
        'of a value it may be called on to one the compiler does not follow. Declare the method in a class and make an instance of it ' +
        '(`class Done extends Base { override render(todo: Todo) { ... } }`, `new Done().render(todo)`), or call the function by its name (`renderDone(todo)`).',
    ]);
    expect((await run('xprotoUnknownAdvice.ts', 'Unknown')).value).toBe(false);
  });

  it('follows a const Map another module exports and nothing changes, as a bundle runs it, and names the module that changes one', async () => {
    // Was (main at e329c37): Imported, Namespaced and Reexported TACTIQL1007, Literal TACTIQL1055 (a function a call returns).
    // (Getter, Picked, FixedBox and AssignedBox were followed on main: what another module exports holds there.)
    expect(compile('xmapReaders.ts').diagnostics).toEqual([]);
    const expected: Record<string, [unknown[], unknown]> = {
      Imported: [['done'], 'false'],
      ImportedAuthor: [['author'], 'user 1'],
      Literal: [[], 'false'],
      Namespaced: [['author'], 'user 1'],
      Reexported: [['done'], 'false'],
      Getter: [[], 'false'],
      Picked: [['author'], 'user 1'],
      FixedBox: [[], 'false'],
      AssignedBox: [[], 'todo 1'],
    };
    for (const [name, [args, value]] of Object.entries(expected)) {
      const fn = name === 'ImportedAuthor' ? 'Imported' : name;
      expect([name, (await runProgram('xmapEntry.ts', 'xmapReaders.ts', fn, ...args)).value]).toEqual([name, value]);
    }
    // One another module adds to (in a module no reader imports), or hands to a function: TACTIQL1055 naming that use.
    expect(
      compile('xmapRefused.ts').diagnostics.map((d) => `${d.line}:${d.column} ${d.code}[${d.recipe}] ${d.message}`),
    ).toEqual([
      expect.stringMatching(
        /^6:10 TACTIQL1055\[keep-a-key\] .*"added" is changed at xmapSetter\.ts:3:1 \(`added\.set\('text', mapText\)`\), so the functions it holds/,
      ),
      expect.stringMatching(
        /^9:10 TACTIQL1055\[keep-a-key\] .*"handed" is handed on at xmapHandOn\.ts:7:1 \(`fill\(handed\)`\), so the functions it holds/,
      ),
    ]);
  });

  // QA pass 8 (FINDINGS-qa8-compiler.md): each program as the finding writes it, and its neighbours, run as a bundle runs them.
  it('follows a method another module replaces through a value that is no class name: a loop, forEach, for…in, a helper (QA8 #3, #12)', async () => {
    // Was (main at 0207e71): every reader compiled with no diagnostic and a query of text only; each threw at the read of done.
    // (Unrelated, #13: TACTIQL1055 on main, see the next test. Own and OwnSet, #25: fetched done too.)
    expect(compile('qa8ProtoReaders.ts').diagnostics).toEqual([]);
    const expected = {
      Loop: 'false',
      Each: 'false',
      In: 'false',
      Help: 'false',
      HelpAssign: 'false',
      Unrelated: 'todo 1',
      Own: 'todo 1',
      OwnSet: 'todo 1',
    };
    for (const [fn, value] of Object.entries(expected)) {
      expect([fn, (await runProgram('qa8ProtoReaders.ts', 'qa8ProtoReaders.ts', fn)).value]).toEqual([fn, value]);
    }
    // Onto the prototype of a value whose type says nothing (`C: any`): TACTIQL1055 naming the write and the parameter to type.
    expect(
      compile('qa8ProtoLooseReader.ts').diagnostics.map(
        (d) => `${d.line}:${d.column} ${d.code}[${d.recipe}] ${d.message}`,
      ),
    ).toEqual([
      '5:10 TACTIQL1055[declare-method-in-class] Cannot see which functions "qaLoose.showLoose" may be: it is called with schema data, and what those ' +
        'functions read has to be added to the query, but "C.prototype.showLoose" (qa8ProtoLoose.ts:8:3) writes "showLoose" onto the prototype of "C", ' +
        'whose type says nothing (`any`), so it may be this class\'s. Give "C" the type of the classes it is given (`C: typeof View`), or declare the ' +
        'method in a class and make an instance of it (`class Done extends View { override render(todo: Todo) { ... } }`).',
    ]);
  });

  it('keeps a method that Object.assign of a const of other members leaves alone, and one an instance field shadows (QA8 #13, #25)', () => {
    // Was (main at 0207e71): Unrelated TACTIQL1055 ("writes \"a member\""); Own and OwnSet selected done, which nothing reads.
    const docs = documents('qa8ProtoReaders.ts');
    expect(docs.qa8ProtoReaders_UnrelatedQuery).toMatch(/\btext\b/);
    expect(docs.qa8ProtoReaders_UnrelatedQuery).not.toMatch(/\bdone\b/);
    for (const name of ['qa8ProtoReaders_OwnQuery', 'qa8ProtoReaders_OwnSetQuery']) {
      expect([name, /\bdone\b/.test(docs[name]!), /\btext\b/.test(docs[name]!)]).toEqual([name, false, true]);
    }
  });

  it('follows every function a const Map or list holds through iterating it, and names an iterable it cannot see into (QA8 #5, #6)', async () => {
    // Was (main at 0207e71): ValuesFrom, SpreadMap, FromMap, SpreadValues and SpreadEntries compiled with no diagnostic and a query of
    // neither field; ForOf, ForOfValues, ForOfEntries, ListValues and ListEntries selected text only (the first function, as the
    // checker types the value). Each threw at a read.
    expect(compile('qa8MapReaders.ts').diagnostics).toEqual([]);
    for (const fn of exported('qa8MapReaders.ts')) {
      expect([fn, (await runProgram('qa8MapReaders.ts', 'qa8MapReaders.ts', fn)).value]).toEqual([
        fn,
        ['todo 1', 'false'],
      ]);
    }
    // Was: ValuesNext and MappedFrom selected text only; SetOf text only. Now: TACTIQL1055 naming the value.
    expect(compile('qa8MapRefused.ts').diagnostics.map((d) => `${d.line}:${d.column} ${d.code}[${d.recipe}]`)).toEqual([
      '6:10 TACTIQL1055[call-function-list]',
      '9:10 TACTIQL1055[call-function-list]',
      '13:30 TACTIQL1055[call-function-list]',
    ]);
    expect(compile('qa8MapRefused.ts').diagnostics[2]!.message).toContain(
      'what "qaMapSet" hands out when iterated is out of sight',
    );
  });

  it('follows a call of what any of several factories returns (QA8 #7)', async () => {
    // Was (main at 0207e71): each selected what the first factory's function reads only; the others threw at their read.
    expect(compile('qa8Factories.ts').diagnostics).toEqual([]);
    expect((await run('qa8Factories.ts', 'Picked', false)).value).toBe('false');
    expect((await run('qa8Factories.ts', 'PickedOfThree', 2)).value).toBe('user 1');
    expect((await run('qa8Factories.ts', 'PickedOrDefault', false)).value).toBe('false');
    expect((await run('qa8Factories.ts', 'PickedTwice', false)).value).toBe('false');
  });

  it('reads `dynamic({ loader })`, and refuses a loader or `default` a later spread may replace (QA8 #1, #2, #14)', async () => {
    // Was (main at 0207e71): FromShorthand TACTIQL1055 (a library wrapper); FromSpreadFirst and FromOptionsFirst followed.
    expect(compile('qa8Lazy.tsx').diagnostics).toEqual([]);
    expect((await runProgram('qa8Lazy.tsx', 'qa8Lazy.tsx', 'FromShorthand')).value).toBe('todo 1');
    expect((await runProgram('qa8Lazy.tsx', 'qa8Lazy.tsx', 'FromSpreadFirst')).value).toBe('todo 1');
    expect((await runProgram('qa8Lazy.tsx', 'qa8Lazy.tsx', 'FromOptionsFirst')).value).toBe('false');
    // Was: both followed the first `default` / `loader` with no diagnostic (the program may render the other).
    const refused = compile('qa8LazyRefused.tsx').diagnostics;
    expect(refused.map((d) => `${d.line}:${d.column} ${d.code}[${d.recipe}]`)).toEqual([
      '8:11 TACTIQL1055[write-loader-in-place]',
      '14:11 TACTIQL1055[write-loader-in-place]',
    ]);
    expect(refused[0]!.message).toContain('"...m.qaOverride" is written after `default` and may replace the component');
    expect(refused[1]!.message).toContain('"...config" is written after its `loader` and may replace it');
  });

  it('follows a function written in an entry of a const Map, of this module or another (QA8 #21)', async () => {
    // Was (main at 0207e71): Get, GetDone and Local TACTIQL1001 at the read in the function and TACTIQL1007 at the call (only named
    // functions get a fragment); Iterated selected text only.
    expect(compile('qa8MapInlineReaders.ts').diagnostics).toEqual([]);
    const expected = { Get: 'todo 1', GetDone: 'false', Iterated: ['todo 1', 'false'], Local: 'user 1' };
    for (const [fn, value] of Object.entries(expected)) {
      expect([fn, (await runProgram('qa8MapInlineReaders.ts', 'qa8MapInlineReaders.ts', fn)).value]).toEqual([
        fn,
        value,
      ]);
    }
  });

  it("follows a function a parameter's default gives, called where nothing is passed for it (QA8 #4)", async () => {
    // Was (main at 0207e71): TACTIQL1001 at each default's read ("Cannot tell where \"todo\" comes from"); Given compiled.
    expect(compile('qa8Defaults.ts').diagnostics).toEqual([]);
    const expected = { Default: 'todo 1', Given: 'false', NamedDefault: 'user 1', Applied: 'false' };
    for (const [fn, value] of Object.entries(expected))
      expect([fn, (await run('qa8Defaults.ts', fn)).value]).toEqual([fn, value]);
  });

  // QA9: the checker's declaration taken for the function a value-callee runs, place by place (see oracleMatrix.test.ts).
  it("runs a parameter's default where the argument passed may be undefined, as well as what is passed (QA9)", async () => {
    // Was (merge/an-8 at 113e9e0): done only, silently (the default has a fragment since QA8 #4, and only the argument was
    // followed); main at 65e8e9c7: TACTIQL1001 at each default's read.
    expect(compile('qa9Defaults.ts').diagnostics).toEqual([]);
    for (const fn of ['MaybeGiven', 'MaybeAliased', 'MaybeApplied']) {
      expect([
        fn,
        (await run('qa9Defaults.ts', fn, true)).value,
        (await run('qa9Defaults.ts', fn, false)).value,
      ]).toEqual([fn, 'todo 1', 'false']);
    }
  });

  it('follows every function of a const Map through map.forEach (QA9)', async () => {
    // Was (main at 65e8e9c7): TACTIQL1055 at the call in the callback.
    expect(compile('qa9MapForEach.ts').diagnostics).toEqual([]);
    expect((await run('qa9MapForEach.ts', 'EachValue')).value).toEqual(['todo 1', 'false']);
    expect((await run('qa9MapForEach.ts', 'EachKeyed')).value).toEqual(['text:2:todo 1', 'done:2:false']);
  });

  it('reads what each function a value-callee may be returns, not what the first one does (QA9)', async () => {
    // Was (main at 65e8e9c7): Aliased, Keyed, EitherObject, FromMap TACTIQL1001 (the candidates are typed through an alias, so
    // the checker names no function); typed by inference instead, the second's result fetched only `author { __typename }`.
    // MethodAlias (a method a prototype write replaces, read into a const) selected the comment's author without its name.
    expect(compile('qa9Returned.ts').diagnostics).toEqual([]);
    for (const fn of ['Aliased', 'Keyed', 'EitherObject']) {
      expect([
        fn,
        (await run('qa9Returned.ts', fn, true)).value,
        (await run('qa9Returned.ts', fn, false)).value,
      ]).toEqual([fn, 'user 1', 'user 9']);
    }
    expect([
      (await run('qa9Returned.ts', 'FromMap', true)).value,
      (await run('qa9Returned.ts', 'FromMap', false)).value,
    ]).toEqual(['user 2', 'user 9']);
    expect((await run('qa9Returned.ts', 'MethodAlias')).value).toBe('user 2');
    expect(documents('qa9Returned.ts').qa9Returned_MethodAliasQuery).toMatch(/comments[^}]*author \{[^}]*\bname\b/);
  });

  it('runs every function a pattern binding or a helper writing into a const may hold (QA9)', async () => {
    // Was (main at 65e8e9c7): the first function only, silently: Destructured selected text (qaMakeText, which the checker
    // names), WrittenByHelper text (qaSetHeldDone's write into the object through its parameter unseen).
    expect(compile('qa9Callees.ts').diagnostics).toEqual([]);
    for (const fn of ['Destructured', 'WrittenByHelper']) {
      expect([fn, (await run('qa9Callees.ts', fn, true)).value, (await run('qa9Callees.ts', fn, false)).value]).toEqual(
        [fn, 'todo 1', 'false'],
      );
    }
  });

  it('reads what the action of each hook a value may be returns (QA9)', async () => {
    // Was (main at 65e8e9c7): useQaAddDone's mutation selected nothing, silently: the run was useQaAdd's only.
    expect(compile('qa9Actions.ts').diagnostics).toEqual([]);
    expect([
      (await run('qa9Actions.ts', 'EitherHook', true)).value,
      (await run('qa9Actions.ts', 'EitherHook', false)).value,
    ]).toEqual(['a', 'b']);
  });

  it('follows each function a value callee may be where a list is filled and where a parameter is typed any', () => {
    // Was (a2eb08a1): FillEither selected no text on the viewer's todos (what addSecond puts in the list was not followed,
    // only addFirst, the function the checker names), and AnyEither compiled without TACTIQL1160, fetching no done: both silent.
    const result = compile('valueCalleeSites.tsx');
    expect(
      failures(result.diagnostics).map((diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code}`),
    ).toEqual(['25:24 TACTIQL1160']);
    const fill = result.operations
      .find((operation) => operation.name === 'valueCalleeSites_FillEitherQuery')!
      .document.replace(/\s+/g, ' ');
    expect(fill).toMatch(/viewer \{ __typename todos \{ __typename (id )?text/);
    // A hook a value names, reading a context: each hook's context, the reads in each provider's query (as before: pinned).
    const context = result.operations
      .find((operation) => operation.name === 'valueCalleeSites_ContextEitherQuery')!
      .document.replace(/\s+/g, ' ');
    expect(context).toMatch(/todos\(limit: 1\) \{ __typename (id )?text/);
    expect(context).toMatch(/viewer \{ __typename (id )?todos \{ __typename (id )?text/);
  });

  it("takes a type predicate's check around a read as the document's own condition: tactiql why lists no guard dropped there", () => {
    // With isDone declared to return boolean, why lists `isDone(todo)` as a guard the query drops (checked: 1 dropped).
    expect(errors('guardPredicate.ts')).toEqual([]);
    const text = whyFile(compilerOf('guardPredicate.ts'), file('guardPredicate.ts'))!.find(
      (result) => result.read?.text === 'todo.text',
    )!;
    expect(text.operations.length).toBeGreaterThan(0);
    expect(text.operations.map((inclusion) => inclusion.dropped?.length ?? 0)).toEqual(text.operations.map(() => 0));
  });

  it('keeps a hoisted value that can throw behind a call of a value that may be a function that throws (QA9)', () => {
    // Was (main at 65e8e9c7): Reassigned and Passed hoisted `1n / n` to the query start, silently: the checker names qaQuiet
    // for the `let`, a function type for the parameter, neither of which throws; Passed(0n) threw a RangeError, not 'zero input'.
    expect(errors('qa9Throwing.ts')).toEqual(['23:27 TACTIQL1015', '30:27 TACTIQL1015']);
    // Either of two functions that cannot throw: the value is a variable of the query, as before.
    const either = compile('qa9Throwing.ts').operations.find(
      (operation) => operation.name === 'qa9Throwing_EitherQuietQuery',
    );
    expect(either?.document).toContain('$limit');
  });

  it('keeps a hoisted value that can throw behind a library call, a function declared without code, a getter or a read of what `!` asserts (QA10)', () => {
    // Was (main at 114d2fa0): each of these but AssertBefore hoisted `1n / n` to the query start, silently: a library call
    // was taken not to throw, and a function or getter declared without code too. JsonBefore compiled to
    // `startQuery(..., { limit: 1n / n > 0n ? 1 : 2 })` before `JSON.parse(raw)`: JsonBefore('not json', 0n) threw a RangeError, not a SyntaxError.
    expect(errors('qa10Library.ts')).toEqual([
      '16:27 TACTIQL1015',
      '21:34 TACTIQL1015',
      '26:38 TACTIQL1015',
      '31:35 TACTIQL1015',
      '36:27 TACTIQL1015',
      '41:27 TACTIQL1015',
      '46:31 TACTIQL1015',
      '51:35 TACTIQL1015',
    ]);
    // Math's of numbers, Array.isArray, Number.isInteger and Object.is cannot throw: the value is a variable of the query, as before.
    const quiet = compile('qa10Library.ts').operations.find(
      (operation) => operation.name === 'qa10Library_QuietBeforeQuery',
    );
    expect(quiet?.document).toContain('$limit');
  });

  it('follows functions made by functions as deep as the source nests them, and calls returning calls past 8 while none repeats', async () => {
    // Was (main at e329c37): Call12, Call30 TACTIQL1055 at the call and TACTIQL1001 at the function made (named only 8 factories up);
    // Hops12 TACTIQL1055 naming "hop12_9()" (followed 8 calls deep). A factory calling itself still stops at 8 (returnedFnErrors.ts).
    expect(compile('deepFactories.ts').diagnostics).toEqual([]);
    for (const fn of ['Call3', 'Call8', 'Call9', 'Call12', 'Call30'])
      expect([fn, (await run('deepFactories.ts', fn)).value]).toEqual([fn, 'false0']);
    for (const fn of ['Hops8', 'Hops12'])
      expect([fn, (await run('deepFactories.ts', fn)).value]).toEqual([fn, 'false']);
  });

  it('renders a component lazy() or dynamic() loads as one imported: its reads in the query, run with the chunk loaded later', async () => {
    // Was (main at e329c37): each TACTIQL1055 at the tag ("Import the component and render it by its name").
    expect(compile('lazyParents.tsx').diagnostics).toEqual([]);
    const expected: Record<string, [unknown[], unknown]> = {
      FromDefault: [[], 'todo 1'],
      FromThenDefault: [[], 'false'],
      FromAwaitDefault: [[], 'false'],
      FromBlock: [[], 'todo 1'],
      FromDynamicThen: [[], 'false'],
      FromDynamicAwait: [[], 'false'],
      FromDynamicPattern: [[], 'false'],
      FromDynamicOptions: [[], 'todo 1'],
      FromDynamicLoader: [[], 'todo 1'],
      FromPreact: [[], 'todo 1'],
      FromMemoOfLazy: [[], 'todo 1'],
      FromLazyOfMemo: [[], 'user 1'],
      FromLazyOfRef: [[], 'user 1'],
      FromConstLoader: [[], 'todo 1'],
      FromImportedLoader: [[], 'false'],
      FromArgument: [[5], 'avatar-5'],
      FromList: [[], ['todo 1', 'todo 2']],
      FromSuspense: [[], 'false'],
    };
    for (const [fn, [args, value]] of Object.entries(expected)) {
      // The oracle: the parent renders, the lazy component suspends on its chunk, the render after it reads what the query fetched.
      const ran = await runProgram('lazyParents.tsx', 'lazyParents.tsx', fn, ...args);
      expect([fn, ran.value, ran.sent.length]).toEqual([fn, value, 2]);
    }
    // What it reads counts as a static import's does: `tactiql why` names the hop, the insert check (TACTIQL1129), the screen's fixture.
    const read = why(ownCompiler, file('lazyDetails.tsx'), 5, 18)!.operations.find(
      (inclusion) => inclusion.operation.name === 'lazyParents_FromDefaultQuery',
    )!;
    expect(read.through).toEqual([
      { fragment: 'lazyDetails_LazyDetails_todo', call: "lazy(() => import('./lazyDetails'))" },
    ]);
    expect(compile('lazyInsert.tsx').diagnostics.map((d) => `${d.line}:${d.column} ${d.code} ${d.message}`)).toEqual([
      expect.stringMatching(
        /^9:108 TACTIQL1129 The value addTodo\(\) inserts into query\.todos\(\{ limit: 30 \}\) has no "text", which lazyDetails_LazyDetails_todo \(lazyDetails\.tsx:5\) reads/,
      ),
    ]);
    expect(screenFixtureOf(ownCompiler, 'FromLazyOfMemo', { files: [file('lazyParents.tsx')] })!.code).toBe(
      "mockClient({ query: { todos: [{ author: { name: 'name' } }] } })",
    );
  });

  it('follows a function kept by a generic class, or handed beside the data, with what is handed where the type says T', async () => {
    expect(errors('keptGenericBus.ts')).toEqual([]);
    expect((await run('keptGenericBus.ts', 'KgbEmitted')).value).toBe('todo 1');
    expect((await run('keptGenericBus.ts', 'KgbShown')).value).toEqual(['todo 1']);
    expect(flat(documents('keptGenericBus.ts').keptGenericBus_KgbApartQuery!)).not.toMatch(/\bdone\b|\btext\b/);
  });
}
