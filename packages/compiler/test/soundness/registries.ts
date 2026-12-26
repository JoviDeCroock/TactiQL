/** Registries of functions: lists, records, Maps and contexts that hold them, and the code the advice about them suggests. Run by `soundness.test.ts`. */
import { executeSync, parse } from 'graphql';
import { expect, it } from 'vitest';
import { guardData } from '../../../runtime/src/guard.ts';
import { rootValue, schema } from './projects.ts';
import { provide } from './stand-ins.ts';
import { type Artifact, type Suite } from './suite.ts';

export function registries(suite: Suite): void {
  const { compile, documents, errors, exported, failures, run, runLinked, runProgram } = suite;

  it('names a loader the compiler cannot read, with what to write, and the advice runs', async () => {
    expect(
      compile('lazyUnread.tsx').diagnostics.map((d) => `${d.line}:${d.column} ${d.code}[${d.recipe}] ${d.message}`),
    ).toEqual([
      expect.stringMatching(
        /^10:11 TACTIQL1055\[write-loader-in-place\] Cannot see which component "<FromVariable>" renders: .* a loader the compiler cannot read: the path it loads, "path", is not written out\. .*Write the loader that way with the path written out and nothing spread after its `default` or `loader`, or pass the component an id/,
      ),
      expect.stringMatching(
        /^15:11 TACTIQL1055\[write-loader-in-place\] .*the path it loads, "`\.\/lazy\$\{name\}`", is not written out/,
      ),
      expect.stringMatching(
        /^19:11 TACTIQL1055\[write-loader-in-place\] .*"load" is handed in, not written where the component is made/,
      ),
      expect.stringMatching(
        /^23:11 TACTIQL1055\[write-loader-in-place\] .*it loads "lazy-package", which is not a module of the project/,
      ),
    ]);
    expect(compile('lazyAdvice.tsx').diagnostics).toEqual([]);
    expect((await runProgram('lazyAdvice.tsx', 'lazyAdvice.tsx', 'WrittenInPlace')).value).toBe('todo 1');
    const byId = await runProgram('lazyAdvice.tsx', 'lazyAdvice.tsx', 'GivenAnId');
    expect([byId.value, byId.sent.map((sent) => sent.operation)]).toEqual([
      'todo 1',
      ['lazyAdvice_GivenAnIdQuery', 'lazyAdvice_GivenAnIdQuery', 'lazyById_LazyByIdQuery'],
    ]);
  });

  it('follows an item of a local list called by its index, as for…of calls each', async () => {
    // Was (main at e329c37): TACTIQL1055 "handed on at `fns[0]!(todo)`" (an element call taken for a hand-on).
    expect(compile('elementCalls.ts').diagnostics).toEqual([]);
    expect((await run('elementCalls.ts', 'FirstItem')).value).toBe('user 1');
    expect((await run('elementCalls.ts', 'ByIndex', 1)).value).toBe('false');
  });

  it('names the push that puts a function in a list whose functions are called, and what to write in its place', async () => {
    // A list changed after it is made is refused at the call (TACTIQL1055, as main has it: compiler.test's tableErrors.ts);
    // the function pushed was TACTIQL1001 with no reason (main at e329c37), and now names the push and the list to write it in.
    const diagnostics = compile('pushedFns.ts').diagnostics.map(
      (d) => `${d.line}:${d.column} ${d.code}[${d.recipe}] ${d.message}`,
    );
    expect(diagnostics.filter((d) => d.includes('TACTIQL1001'))).toEqual([
      expect.stringMatching(
        /^7:24 TACTIQL1001\[write-in-the-list\] Cannot tell where "todo" comes from: "todo" is a parameter of a function put in "renders" at pushedFns\.ts:7:1 .*Write it there with the others: renders = \[\(todo\) => todo\.author\?\.name \?\? 'nobody', \.\.\.\]/,
      ),
      expect.stringMatching(/^15:22 TACTIQL1001\[write-in-the-list\] .*put in "fns" at pushedFns\.ts:15:3/),
      expect.stringMatching(/^21:22 TACTIQL1001\[write-in-the-list\] .*put in "fns" at pushedFns\.ts:21:3/),
    ]);
    expect(diagnostics.filter((d) => d.includes('TACTIQL1055')).map((d) => d.split(' ')[0])).toEqual([
      '11:34',
      '17:10',
      '24:34',
    ]);
    // The advice, written out: followed, and it runs.
    expect(compile('pushedFnsAdvice.ts').diagnostics).toEqual([]);
    expect((await run('pushedFnsAdvice.ts', 'ModuleList')).value).toEqual(['user 1', 'false']);
    expect((await run('pushedFnsAdvice.ts', 'LocalList')).value).toEqual(['user 1']);
  });

  it('follows a group-by written with reduce that copies the accumulator, as Object.groupBy and Map.groupBy', async () => {
    expect(errors('groupedReduce.ts')).toEqual([]);
    const expected: Record<string, unknown> = {
      OneGroup: ['todo 1', 'todo 3'],
      Kept: ['todo 1', 'todo 3'],
      EveryGroup: ['user 1', 'user 3', 'user 2'],
      ByKey: 'todo 1',
      GroupBy: [
        ['todo 1', 'todo 3'],
        ['user 1', 'user 3', 'user 2'],
      ],
      MapGroupBy: [
        ['todo 1', 'todo 3'],
        ['user 1', 'user 3', 'user 2'],
      ],
    };
    for (const [fn, value] of Object.entries(expected))
      expect([fn, (await run('groupedReduce.ts', fn, 'false')).value]).toEqual([fn, value]);
  });

  it('follows a method bound to its own object given to useAction(), and names a binding that changes the call with what to write', async () => {
    // QA p6: useAction(actions.run.bind(actions)) runs Actions.run, and this.renderer.label dispatches to both classes.
    expect(errors('actionsBoundMethod.ts')).toEqual([]);
    expect((await run('actionsBoundMethod.ts', 'BoundMethod', false)).value).toBe('todo 1');
    expect((await run('actionsBoundMethod.ts', 'BoundMethod', true)).value).toBe('false');
    expect((await run('actionsBoundMethod.ts', 'BoundFunction')).value).toBe(false);
    const diagnostics = compile('actionsBoundMethodErrors.ts').diagnostics;
    const lead = 'Cannot see what reads the Todo data passed as "todo": "run" runs what useAction() is given, ';
    const follows = 'It follows a function, a function written out, and a method bound to the object it is taken from';
    expect(diagnostics.map((d) => `${d.line}:${d.column} ${d.code}[${d.recipe}] ${d.message}`)).toEqual([
      `19:14 TACTIQL1007[write-out-action] ${lead}actions.run.bind(actions, 'urgent'), and the compiler does not follow that binding: it binds arguments too ('urgent'), ` +
        `so what a call of "run" passes lands on later parameters. ${follows} (actions.run.bind(actions)). ` +
        "Give useAction() a function written out that makes the call: useAction((todo: Todo) => actions.run('urgent', todo)).",
      `26:24 TACTIQL1007[write-out-action] ${lead}actions.run.bind(other), and the compiler does not follow that binding: it runs "actions.run" with \`this\` being "other", ` +
        `another object than the one it is taken from. ${follows} (actions.run.bind(actions)). ` +
        'Give useAction() a function written out that makes the call: useAction((tag: string, todo: Todo) => other.run(tag, todo)).',
      `33:14 TACTIQL1007[write-out-action] ${lead}makeAction(), and the compiler cannot tell which function that is (i${follows.slice(1)}). ` +
        'Give useAction() a function written out that calls the one it runs: useAction((todo: Todo) => ...).',
    ]);
    // The advice, run: the binding written out as a call.
    expect(errors('actionsBoundMethodAdvice.ts')).toEqual([]);
    const advised = { WithArguments: '> urgenttodo 1', OtherObject: '* urgenttodo 1', Made: 'todo 1' };
    for (const [fn, value] of Object.entries(advised))
      expect([fn, (await run('actionsBoundMethodAdvice.ts', fn)).value]).toEqual([fn, value]);
  });

  it('names a function written onto the member called that it cannot tell, and keeps an item changed through this an error, each with advice that runs', async () => {
    const lead =
      'Cannot see which functions "r.render" may be: it is called with schema data, and what those functions read has to be added to the query, but ';
    const advice =
      'and this call may run it. Declare the method in a class and make an instance of it (`class Done extends Base { override render(todo: Todo) { ... } }`, ' +
      '`new Done().render(todo)`), or write a function there the compiler sees, one written out or named (`r.render = renderDone`).';
    expect(
      compile('writtenUnknown.ts').diagnostics.map((d) => `${d.line}:${d.column} ${d.code}[${d.recipe}] ${d.message}`),
    ).toEqual([
      `16:10 TACTIQL1055[declare-method-in-class] ${lead}\`r.render = external\` at line 15 puts there "external", which may be any function, ${advice}`,
      `22:10 TACTIQL1055[declare-method-in-class] ${lead}\`r.render = make()\` at line 21 puts there what "make()" returns, which the compiler does not follow ` +
        `to every function it may return, ${advice}`,
    ]);
    expect(errors('writtenUnknownAdvice.ts')).toEqual([]);
    expect((await run('writtenUnknownAdvice.ts', 'InClass')).value).toBe(false);
    expect((await run('writtenUnknownAdvice.ts', 'Named')).value).toBe(false);
    // The item kept and changed through this: each place is an error (the read, both writes, the data handed to the constructor).
    expect(
      compile('heldItemSwapped.ts').diagnostics.map((d) => `${d.line}:${d.column} ${d.code}[${d.recipe}]`),
    ).toEqual([
      '14:12 TACTIQL1001[pass-as-parameter]',
      '19:29 TACTIQL1007[type-with-fields]',
      '8:17 TACTIQL1007[keep-the-id]',
      '11:17 TACTIQL1007[keep-the-id]',
    ]);
    expect(errors('heldItemSwappedAdvice.ts')).toEqual([]);
    expect((await run('heldItemSwappedAdvice.ts', 'Swapped')).value).toBe('todo 2');
  });

  it('follows an action bound to another this, and says what to write for data bound with it, an object of actions passed whole, and a rest parameter', async () => {
    // remove.bind(null): the same function.
    expect((await run('actionsBound.ts', 'Bound')).value).toBe(true);
    // Data bound with .bind() to an action whose bound function is only called (`const go = remove.bind(null, todo); go()`):
    // followed as the call it is since .bind() of a project function is (it was TACTIQL1055 at 12:14). Handed on, it still is
    // TACTIQL1055 (invokedProjectFunctionsErrors.ts).
    expect(errors('actionsBoundData.ts')).toEqual([]);
    expect(
      compile('actionsBoundData.ts').operations.find(
        (operation) => operation.name === 'actionsBoundData_BoundDataQuery',
      )!.document,
    ).toMatch(/\bdone\b/);
    expect((await run('actionsBound.ts', 'BoundAdvised')).value).toBe(true);
    // An object holding an action, passed whole where the function called calls the action with data: followed as an argument's
    // property, held in a const, nested deeper, or returned by a hook, also by a hook of another module (asked of that module what
    // the object it returns holds); the form the error used to advise still runs.
    for (const fn of ['Whole', 'Held', 'Deep', 'Called'])
      expect([fn, (await run('actionsObjectProp.ts', fn)).value]).toEqual([fn, true]);
    expect(errors('actionsObjectPropCross.ts')).toEqual([]);
    for (const fn of ['Whole', 'Held', 'Deep', 'Called']) {
      expect([fn, (await runLinked('actionsObjectPropCross.ts', ['actionsObjectPropHook.ts'], fn)).value]).toEqual([
        fn,
        true,
      ]);
      expect([
        fn,
        (await runLinked('actionsObjectPropCrossAdvised.ts', ['actionsObjectPropHook.ts'], fn)).value,
      ]).toEqual([fn, true]);
    }
    // A rest parameter: one error, in the function, naming the call to change (none at the call).
    expect(errors('actionsRest.ts')).toEqual(['7:100 TACTIQL1001', '12:54 TACTIQL1001']);
    const rest = compile('actionsRest.ts').diagnostics.map((diagnostic) => diagnostic.message);
    expect(rest[0]).toContain(
      '"list" is a rest parameter, whose items the compiler does not follow back to the arguments a call passes. ' +
        'Take the list as one parameter, (list: readonly Todo[]) in place of (...list: Todo[]), and pass a list where it is called: remove(todos) in place of remove(...todos).',
    );
    expect(rest[1]).toContain('texts([todos[0]!, todos[1]!]) in place of texts(todos[0]!, todos[1]!).');
    expect((await run('actionsRestAdvised.ts', 'Rest')).value).toBe(true);
    expect((await run('actionsRestAdvised.ts', 'RestItems')).value).toEqual(['todo 1', 'todo 2']);
  });

  it("follows a feed kept in a context to every provider: what its readers read of the pages joins each feed's pages operation, and an insert into it is checked", () => {
    // Readers through useContext(...)!, a hook returning it, { feed, filter }, a callback and an action; providers of three contexts.
    expect(compile('feedContextReaders.tsx').diagnostics).toEqual([]);
    expect(compile('feedContext.tsx').diagnostics).toEqual([]);
    const feeds = documents('feedContextFeeds.ts');
    const screens = documents('feedContext.tsx');
    /** What a document selects on each todo of a page. */
    const node = (document: string) => document.slice(document.indexOf('node {'), document.indexOf('pageInfo'));
    // Screen's feed: the rows' text, Filtered's done (the feed in { feed, filter }, made in useMemo), Authors' name (a hook
    // returning the context's value, read in a callback). The toolbar's hasMore, error and loadMore() select nothing.
    const screen = node(feeds.feedContextFeeds_useFeedPagesQuery!);
    for (const field of ['text', 'done', 'author {', 'name']) expect(screen).toContain(`    ${field}\n`);
    // A second provider of FeedContext, with its own feed (<FeedContext value={feed}>): what FeedContext's readers read, not ListContext's.
    const open = node(screens.feedContext_OpenScreen_feedPagesQuery!);
    for (const field of ['text', 'name']) expect(open).toContain(`    ${field}\n`);
    expect(open).not.toContain('done');
    // A feed under the viewer: its first page comes with the viewer's query, the later ones with its pages operation.
    const first = screens.feedContext_UserScreenQuery!;
    expect(node(first.slice(first.indexOf('todoPages_')))).toContain('      text\n');
    expect(node(feeds.feedContextFeeds_useUserFeedPagesQuery!)).toContain('text');
    // An insert into the feed of ListContext is checked against what every reader of that feed reads (Authors through FeedContext);
    // into the feed of a context no component provides, it says so and to provide it.
    const inserts = compile('feedContextErrors.tsx').diagnostics;
    expect(
      inserts.map(
        (diagnostic) =>
          `${diagnostic.line}:${diagnostic.column} ${diagnostic.severity} ${diagnostic.code} ${diagnostic.recipe}`,
      ),
    ).toEqual(
      [
        '10:91 error TACTIQL1129 undefined',
        '10:91 error TACTIQL1129 undefined',
        '18:78 warning TACTIQL1276 provide',
      ].map((line) => line.replace(' undefined', ` ${inserts[0]!.recipe}`)),
    );
    expect(inserts[0]!.message).toContain(
      'has no "author", which feedContextReaders_Authors_useFeedContext_pages (feedContextReaders.tsx:19) reads on each Todo of that list',
    );
    expect(inserts[1]!.message).toContain(
      'has no "done", which feedContextReaders_Filtered_ListContext_feed_pages (feedContextReaders.tsx:26) reads on each Todo of that list',
    );
    expect(inserts[2]!.message).toContain(
      'past the context UnprovidedContext, which no component of the project provides. ',
    );
    expect(inserts[2]!.message).toContain(
      'Provide UnprovidedContext with the feed in the component that starts it (<UnprovidedContext value={feed}>)',
    );
  });

  it('selects what a function literal provided as a context value reads where its readers call it with data', () => {
    // Every provider of the context, a named function or a literal (also two in one component), adds what it reads to the reader's fragment.
    for (const [name, document] of Object.entries(documents('contextFunctions.tsx'))) {
      const fragment = document.slice(document.indexOf('fragment contextFunctions_Row_todo'));
      for (const field of ['done', 'text', 'author {\n    __typename\n    name\n  }', 'id', 'tags'])
        expect([name, fragment]).toEqual([name, expect.stringContaining(`  ${field}\n`)]);
    }
  });

  it('follows lists filled through a copy of a Map that shares them, however the copy is held', async () => {
    const texts = ['todo 1', 'todo 2', 'todo 3'];
    expect((await run('mapCopy.ts', 'FillCopy')).value).toEqual(texts);
    expect((await run('mapCopy.ts', 'FillOriginal')).value).toEqual([false, true, false]);
    expect((await run('mapCopy.ts', 'SetOnCopy')).value).toEqual(['1', '2', '3']);
    expect((await run('mapCopy.ts', 'FillTemporary')).value).toEqual(texts);
    expect((await run('mapCopy.ts', 'FillLet')).value).toEqual([texts, 0]);
    // A list set on the copy only: the original's reads are not selected on it.
    expect((await run('mapCopy.ts', 'SetOnCopyOnly')).value).toEqual([texts, []]);
    const document = documents('mapCopy.ts').mapCopy_SetOnCopyOnlyQuery!;
    expect(document).toContain('viewer {\n    __typename\n    todos {\n      __typename\n      id\n    }\n  }');
  });

  it('follows records read by a key that is also a field name, objects filled by a computed key, lists of objects made inline, tuples a generic helper makes, and functions called where they are written', async () => {
    expect((await run('flowsThird.ts', 'ByDone')).value).toEqual([['todo 2'], ['2'], ['todo 1', 'todo 3']]);
    expect((await run('flowsThird.ts', 'ByTags')).value).toEqual(['todo 2']);
    expect((await run('flowsThird.ts', 'GroupedDone')).value).toEqual(['todo 2']);
    expect((await run('flowsThird.ts', 'Declared')).value).toEqual([['todo 2'], ['todo 1', 'todo 3']]);
    expect((await run('flowsThird.ts', 'Filtered')).value).toEqual([[['todo 2'], ['todo 1', 'todo 3']]]);
    const pairs = [
      ['todo 1', 'user 1'],
      ['todo 2', 'user 2'],
      ['todo 3', 'user 3'],
    ];
    expect((await run('flowsThird.ts', 'Zipped')).value).toEqual(pairs);
    expect((await run('flowsThird.ts', 'ZippedFrom')).value).toEqual(pairs);
    expect((await run('flowsThird.ts', 'Swapped')).value).toEqual(['user 1', 'todo 1']);
    expect((await run('flowsThird.ts', 'Picked', true)).value).toBe('todo 1');
    expect((await run('flowsThird.ts', 'Picked', false)).value).toBe('todo 2');
    expect((await run('flowsThird.ts', 'PickedBy', false)).value).toBe('todo 2');
    expect((await run('flowsThird.ts', 'PickedLater')).value).toBe('todo 3');
  });

  it('reports a function handed inside a list or object written in the call to code out of sight', () => {
    // Was: nothing, and what "show" reads (text) never selected.
    const { diagnostics, operations } = compile('nestedCallbacks.ts');
    expect(
      diagnostics.map(
        (diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code}[${diagnostic.recipe}]`,
      ),
    ).toEqual(['20:20 TACTIQL1018[call-where-data]', '26:27 TACTIQL1018[call-where-data]']);
    // Nothing handed with it carries the data: a generic "schedule" would still call it with data from anywhere.
    expect(diagnostics[0]!.message).toContain('Nothing passed to "schedule" alongside "show" carries the Todo data');
    // A callee generic in the data calls it with the items passed alongside: what it reads is selected on them.
    expect(operations.find((operation) => operation.name === 'nestedCallbacks_GenericQuery')!.document).toContain(
      'note(locale: "en")',
    );
  });

  it('names an untyped component factory when the props carry data and accepts plain options', () => {
    const result = compile('foreignWidget.tsx');
    const diagnostics = failures(result.diagnostics);
    // Data given directly, nested in options, put into a list or returned by a callback.
    expect(diagnostics.map((d) => [d.line, d.code, d.recipe])).toEqual(
      [7, 17, 32, 33, 34, 55, 56, 57].map((line) => [line, 'TACTIQL1055', 'render-typed-component']),
    );
    expect(result.operations.find((op) => op.name === 'foreignWidget_StepsQuery')!.document).toContain('text');
    expect(result.operations.find((op) => op.name === 'foreignWidget_LabelsQuery')!.document).toContain('text');
    expect(diagnostics[0]!.message).toContain(
      '"makeWidget" is typed any here (the module \'missing-widget-package\' it is imported from does not resolve)',
    );
  });

  it('follows a renderer in an object whose other function returns a member of that same object', async () => {
    // Following the return of options.defaults used to ask where options was passed again, until the stack overflowed.
    const { value, sent } = await run('selfReferencingOptions.ts', 'List');
    expect(value).toEqual(['todo 1']);
    expect(sent[0]!.variables).toEqual({ limit: 1 });
  });

  it('reports a read of a list or object of functions changed through an item, a loop, a callback, a copy or what holds it, naming where', () => {
    // Another module (registryItemPlugin.ts) changes each one, the module that declares one, the
    // module that reads one, and a function its own local list: a read is only followed when
    // every use of the list and of what is taken from it is a read.
    const diagnostics = compile('registryItemWrites.ts').diagnostics;
    const names = exported('registryItemWrites.ts').filter((name) => /^[A-Z]/.test(name));
    expect(names).toHaveLength(27);
    expect(diagnostics.map((diagnostic) => diagnostic.code)).toEqual(names.map(() => 'TACTIQL1055'));
    const message = (name: string) =>
      diagnostics.find((diagnostic) => diagnostic.message.includes(`"${name}"`))?.message;
    expect(message('inLoop')).toContain('"inLoop" is changed at registryItemPlugin.ts:');
    expect(message('inLoop')).toContain('(`column.cell = doneCell`)');
    expect(message('found')).toContain("(`found.find((column) => column.title === 'Text')!.cell");
    expect(message('protoPushed')).toContain('"protoPushed" is changed at registryItemPlugin.ts:');
    expect(message('helperPushed')).toContain('(`list.push(doneColumn)`)');
    // (Returned by a function there, and changed where that function is called: `sameList(returned).push(doneColumn)`.)
    expect(message('returned')).toContain('"returned" is changed at registryItemPlugin.ts:');
    expect(message('returned')).toContain('(`sameList(returned).push(doneColumn)`)');
    expect(message('mine')).toContain('(`column.cell = doneCell`)');
  });

  it('selects what every function a call may return reads, or reports the call', async () => {
    // A function a call returns, called with data; a function whose result is read that may
    // be one of several (a parameter typed by one, a `let`, an object's property, a call's
    // result): an error naming where the function comes from, never what the first of them reads.
    expect(errors('returned.ts')).toEqual([
      '35:10 TACTIQL1001',
      '39:10 TACTIQL1001',
      '42:10 TACTIQL1001',
      '45:10 TACTIQL1001',
      '53:10 TACTIQL1001',
      '19:35 TACTIQL1007',
      '19:21 TACTIQL1018',
    ]);
    const messages = compile('returned.ts').diagnostics.map((diagnostic) => diagnostic.message);
    // (A function written in the return, `curried(big)`, is followed: see returnedFns.ts.)
    expect(messages).toContainEqual(
      expect.stringContaining(
        '"new Holder()" keeps "author", and the compiler does not follow what the instance calls it with later',
      ),
    );
    expect(messages).toContainEqual(expect.stringContaining('"get" may run "first" (or any function of its type)'));
    // A function a call returns that is named in the project (a conditional, a key, several returns, an overload, through a const): followed.
    const followed: [string, unknown[], unknown][] = [
      ['Conditional', ['text'], 'todo 1'],
      ['ByKey', ['author'], 'user 1'],
      ['Returns', ['author'], 'user 1'],
      ['Overloaded', [], 'user 1'],
      ['ThroughConst', ['author'], 'user 1'],
    ];
    expect(compile('returnedFollowed.ts').diagnostics).toEqual([]);
    expect(followed.map(([fn]) => fn).sort()).toEqual(exported('returnedFollowed.ts').sort());
    for (const [fn, args, value] of followed)
      expect([fn, (await run('returnedFollowed.ts', fn, ...args)).value]).toEqual([fn, value]);
    // A `const` holding either of two: each one's query selects the read.
    expect((await run('returnedGetter.ts', 'ConditionalGetter', true)).value).toBe('todo 1');
    expect((await run('returnedGetter.ts', 'ConditionalGetter', false)).value).toBe('todo 2');
  });

  it('runs each form of the registries and hidden calls with an ambient value, a context, a computed argument, an action, a Map and a feed', async () => {
    // Each form combined with one feature (sweep*.ts): every export compiles and runs, and every guard widens.
    // In sweepHiddenAction.ts only the action runs the hidden function.
    const forms = [
      'Destructured',
      'Index',
      'ComputedKey',
      'Values',
      'Entries',
      'MappedOut',
      'Filtered',
      'Helper',
      'Conditional',
      'Methods',
    ];
    const single = new Set(['Index', 'Conditional']);
    const expected: Record<string, [unknown, unknown, unknown[]]> = {
      Ambient: [['todo 1', 'avatar-40'], 'avatar-40', []],
      Context: [['todo 1', 'avatar-24'], 'avatar-24', []],
      Computed: [['todo 1', 6], 6, [3]],
      Action: [true, true, []],
      Map: [
        [
          ['todo 1', 'user 1'],
          ['todo 2', 'user 2'],
        ],
        ['user 1', 'user 2'],
        [],
      ],
      Feed: [
        [
          ['todo 01', 'user 1'],
          ['todo 02', 'user 2'],
          ['todo 03', 'user 3'],
        ],
        ['user 1', 'user 2', 'user 3'],
        [],
      ],
    };
    for (const [feature, [all, one, args]] of Object.entries(expected)) {
      const name = `sweepRegistries${feature}.ts`;
      expect(compile(name).diagnostics).toEqual([]);
      expect(exported(name).sort()).toEqual([...forms].sort());
      for (const form of forms) {
        const want = form === 'Conditional' && feature === 'Map' ? ['user 1', 'todo 2'] : single.has(form) ? one : all;
        expect([feature, form, (await run(name, form, ...args)).value]).toEqual([feature, form, want]);
      }
    }
    const hidden = ['ForEach', 'Executor', 'Memo', 'Handlers', 'Let', 'Getter'];
    for (const guard of ['Ambient', 'Context', 'Action', 'Map']) {
      const name = `sweepHidden${guard}.ts`;
      // A guard read through a Map is decided after the query starts, which the compiler says; the others widen silently.
      const warned = guard === 'Map' ? hidden.map(() => 'warning TACTIQL1101') : [];
      expect(compile(name).diagnostics.map((d) => `${d.severity} ${d.code}`)).toEqual(warned);
      expect(exported(name).sort()).toEqual([...hidden].sort());
      expect(Object.values(documents(name)).join('\n')).not.toContain('@include');
      for (const form of hidden) {
        const p = { on: false };
        expect([
          guard,
          form,
          (
            await run(name, form, p, () => {
              p.on = true;
            })
          ).value,
        ]).toEqual([guard, form, 'user 0']);
      }
    }
  });

  it('runs the generic holders and formatters of the registry fixtures', async () => {
    // A formatter written here or made by a call holds no data; a holder holds what it was made with.
    expect((await run('../registry/generics.ts', 'Formatted')).value).toBe('xtodo 1');
    expect((await run('../registry/generics.ts', 'Held')).value).toBe('todo 2');
    expect((await run('../registry/formatterCalls.ts', 'Called')).value).toBe('todo 2');
  });

  it('selects what callbacks in the items of a list read, where the callee calls them', async () => {
    expect((await run('columns.ts', 'Inline')).value).toEqual([
      ['todo 1', 'user 1'],
      ['todo 2', 'user 2'],
    ]);
    expect((await run('columns.ts', 'Named')).value).toEqual([[false, 1]]);
  });

  it('follows data through the built-ins that box it again, callbacks that make boxes, and lists and collections the code fills', async () => {
    const table: [string, unknown][] = [
      ['Entries', 'todo 1'],
      ['EntriesCallback', ['todo 1']],
      ['EntriesRoundTrip', 'todo 1'],
      ['MapFromEntries', 'todo 1'],
      ['Values', 'todo 1'],
      ['Clone', 'todo 1'],
      ['CloneArgument', 'comment 0'],
      ['ArrayFromSet', 'todo 1'],
      ['SetIteration', 'todo 1'],
      ['SetSpread', 'todo 1'],
      ['SetValues', 'todo 1'],
      ['ArrayFromMapping', 'todo 1'],
      ['GroupBy', 'todo 2'],
      ['MapGroupBy', 'todo 2'],
      ['FlatMap', 'todo 1'],
      ['ReduceArray', 'todo 1'],
      ['ReduceWrapper', 'todo 2'],
      ['MapSet', 'user 0'],
      ['Filled', [['todo 2', 'todo 3', 'todo 1'], ['user 2']]],
    ];
    expect(table.map(([fn]) => fn).sort()).toEqual(exported('boxes.ts').sort());
    for (const [fn, value] of table) expect([fn, (await run('boxes.ts', fn)).value]).toEqual([fn, value]);
    // Handed to a project function that puts in what it is not given, a list may hold anything: the read says what and where.
    const [handed] = compile('boxErrors.ts').diagnostics;
    expect([`${handed!.line}:${handed!.column} ${handed!.code}`, handed!.message]).toEqual([
      '13:10 TACTIQL1001',
      expect.stringContaining(
        '"list" is filled by "fill" at line 4 with "{ text: \'made up\' }", which "fill" is not given as an argument, so the compiler cannot tell what it is. ' +
          'Give "fill" what it puts in (fill(list, todo), putting in todo as it is), or fill "list" where it is read.',
      ),
    ]);
    expect(compile('boxErrors.ts').diagnostics).toHaveLength(1);
  });

  it('compiles and runs the code the data-flow errors suggest, written as they say', async () => {
    const two = ['todo 1', 'todo 2'];
    const grouped = [['todo 1', 'todo 3'], ['todo 2']];
    const table: [string, unknown[], unknown][] = [
      ['LocalList', [], two],
      ['FilledMap', [], two],
      ['FilledSet', [], two],
      ['FilledRecord', [], two],
      ['FilledRecordOfLists', [], grouped],
      ['GroupedMap', [], grouped],
      ['GroupedRecord', [], grouped],
      ['ArgsInConst', [{ limit: 1 }], two],
      ['ArgsInConstGuarded', [{ limit: 1 }], two],
      ['ValueInConst', [{ limit: 1 }], two],
      ['InlineFunction', [], 'todo 1'],
    ];
    expect(table.map(([fn]) => fn).sort()).toEqual(exported('adviceFine.ts').sort());
    expect(compile('adviceFine.ts').diagnostics).toEqual([]);
    const results: [string, unknown][] = [];
    for (const [fn, args] of table) results.push([fn, (await run('adviceFine.ts', fn, ...args)).value]);
    expect(results).toEqual(table.map(([fn, , value]) => [fn, value]));
    expect(
      compile('adviceErrors.ts').diagnostics.map((diagnostic) => [
        `${diagnostic.line}:${diagnostic.column} ${diagnostic.code}`,
        diagnostic.message,
      ]),
    ).toEqual([
      [
        '10:18 TACTIQL1003',
        'Arguments of "todos" are what "make(paging)" returns, and calls are not moved to where the query starts, where they are needed. ' +
          'Keep the result in a const before startQuery() (const args = make(paging);) and pass it: q.todos(args)',
      ],
      [
        '15:27 TACTIQL1003',
        'Arguments of "todos" are what "make(paging)" returns, and calls are not moved to where the query starts, where they are needed. ' +
          'Keep the result in a const before startQuery() (const args = paging ? make(paging) : undefined;) and pass it where it is there: args ? q.todos(args) : ...',
      ],
    ]);
  });

  it('compiles and runs the code the recipes of TACTIQL1011, 1005, 1040, 1055, 1085 and 1139 suggest, written as they say', async () => {
    const two = ['comment 0', 'comment 1'];
    const table: [string, unknown[], unknown][] = [
      ['PassProp', [], 'avatar-32'],
      ['LiteralDefault', [], 'avatar-32'],
      ['TakeAsProp', [], two],
      ['PropDefault', [], ['comment 0']],
      ['ComputeInParent', [{ first: 0 }], ['comment 0']],
      ['UnchangedParameter', [], two],
      ['MoveIntoHook', [1], ['comment 0']],
      ['PassedFromStart', [{ n: 2, f1: true }], [['todo 1'], two]],
      ['FunctionWritten', ['pick'], 'picked 1'],
      ['ByKey', ['done'], [false, 'todo 1']],
      ['WrittenOut', [], ['todo 1', false]],
      ['ListWrittenHere', [], ['todo 1']],
      ['ByTypename', [], ['todo 1', 'user 2']],
      ['ThroughAuthor', [], 'user 1'],
    ];
    expect(table.map(([fn]) => fn).sort()).toEqual(exported('adviceRecipes.ts').sort());
    expect(compile('adviceRecipes.ts', true).diagnostics).toEqual([]);
    const results: [string, unknown][] = [];
    for (const [fn, args] of table) results.push([fn, (await run('adviceRecipes.ts', fn, ...args)).value]);
    expect(results).toEqual(table.map(([fn, , value]) => [fn, value]));
    // TACTIQL1139: the readers of contextReaders.ts read what the provider's query fetched, with the guard on.
    const provider = compile('adviceContext.tsx');
    expect(provider.diagnostics).toEqual([]);
    const operation = provider.operations[0]!;
    const result = executeSync({ schema, document: parse(operation.document), rootValue: rootValue() });
    expect(result.errors).toBeUndefined();
    const data = guardData(JSON.parse(JSON.stringify(result.data)), operation as Artifact) as { viewer: unknown };
    try {
      provide({ viewer: data.viewer, signOut: () => {} });
      expect((await run('contextReaders.ts', 'Name')).value).toBe('user 0');
      expect((await run('contextReaders.ts', 'Avatar')).value).toBe('avatar-40');
    } finally {
      provide(undefined);
    }
  });
}
