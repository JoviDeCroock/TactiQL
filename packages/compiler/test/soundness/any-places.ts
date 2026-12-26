/** Data at places typed any or loosely, and generic helpers that read by a key. Run by `soundness.test.ts`. */
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { file } from './projects.ts';
import { rootFields, type Suite } from './suite.ts';

export function anyPlaces(suite: Suite): void {
  const { compile, documents, failures, flat, reportedDocuments, run } = suite;

  it('says of data put into a member typed unknown that the member forgets its fields, where something takes it out', () => {
    const reported = compile('heldInUnknownMembers.tsx').diagnostics.filter((d) => d.severity === 'error');
    expect(reported.map((d) => `${d.line} ${d.code}[${d.recipe}]`)).toEqual([
      '11 TACTIQL1007[type-the-member]',
      '32 TACTIQL1007[type-the-member]',
    ]);
  });

  it('says of schema data handed to a place of a project function the checker types any what it says of a parameter written any: a prop, a child, a spread, a member, implicit any, the error type', () => {
    // Each was a warning that nothing is read, or nothing at all for the spread. Now TACTIQL1160 at the annotation, as for
    // `show(todo: any)`: one for the component a JSX element and a call both hand the data to (`MemberAny`).
    const reported = compile('anyPlaces.tsx').diagnostics;
    expect(reported.map((d) => `${d.line}:${d.column} ${d.code}[${d.recipe}]`)).toEqual([
      '9:29 TACTIQL1160[type-parameter]',
      '18:26 TACTIQL1160[type-parameter]',
      '27:27 TACTIQL1160[type-parameter]',
      '36:33 TACTIQL1160[type-parameter]',
      '45:35 TACTIQL1160[type-parameter]',
      '60:24 TACTIQL1160[fix-type]',
      '69:25 TACTIQL1160[fix-type]',
      '79:19 TACTIQL1160[annotate-parameter]',
      '111:19 TACTIQL1160[return-read-fields]',
      '121:23 TACTIQL1160[return-read-fields]',
      '126:27 TACTIQL1160[return-read-fields]',
      '137:33 TACTIQL1160[return-read-fields]',
      '139:34 TACTIQL1160[return-read-fields]',
      '149:25 TACTIQL1160[type-parameter]',
      '163:23 TACTIQL1160[return-read-fields]',
      '163:59 TACTIQL1160[return-read-fields]',
      '191:19 TACTIQL1160[return-read-fields]',
      '192:32 TACTIQL1160[return-read-fields]',
      '193:22 TACTIQL1160[return-read-fields]',
      '194:17 TACTIQL1160[return-read-fields]',
      '195:18 TACTIQL1160[return-read-fields]',
      '216:28 TACTIQL1160[return-read-fields]',
      '216:53 TACTIQL1160[type-parameter]',
      '224:14 TACTIQL1160[remove-any]',
      '230:14 TACTIQL1160[remove-any]',
      '237:14 TACTIQL1160[remove-any]',
      '244:9 TACTIQL1160[remove-any]',
      '250:36 TACTIQL1160[remove-any]',
      '262:14 TACTIQL1160[remove-any]',
      '263:15 TACTIQL1160[remove-any]',
      '264:15 TACTIQL1160[remove-any]',
      '138:36 TACTIQL1160[return-read-fields]',
    ]);
    const why = reported.map((d) => d.message);
    expect(why[0]).toMatch(
      /^"todo" is schema data \(Todo\) passed as "todo" to "\{ todo \}" of <AnyProps>, which is typed any,/,
    );
    expect(why[3]).toMatch(/passed as "children" to "\{ children \}" of <ChildAny>/);
    expect(why[4]).toMatch(/of <MemberAny>, whose "todo" is typed any, .* Type "todo" there as Todo/);
    expect(why[5]).toMatch(/which the checker types any \(Missing: "Missing" names no type\)/);
    expect(why[6]).toMatch(
      /which the checker types any \(ComponentPropz<typeof AnyProps>: the module 'react' has no export "ComponentPropz"\)/,
    );
    expect(why[7]).toMatch(/which has no type \(implicit any\), .* Give "todo" the type of what it is handed: Todo/);
    expect(why[8]).toContain('"get()" typed any');
    expect(why[10]).toContain('"source.get()" typed any');
    const docs = reportedDocuments('anyPlaces.tsx');
    for (const name of [
      'JsxDestructured',
      'JsxWhole',
      'JsxSpread',
      'JsxChild',
      'JsxMember',
      'CallMember',
      'CallErrorType',
      'JsxErrorType',
      'CallImplicit',
    ]) {
      expect(docs[`anyPlaces_${name}Query`], name).not.toMatch(/\b(text|done)\b/);
    }
    // A component typed with its props, handed the data in a spread: followed.
    expect(docs.anyPlaces_JsxSpreadTypedQuery).toMatch(/\btext\b/);
    expect(docs.anyPlaces_JsxSpreadTypedHeldQuery).toMatch(/\btext\b/);
    expect(docs.anyPlaces_ScalarResultQuery).toMatch(/\bdone\b/);
    expect(docs.anyPlaces_ReplacedQuery).toMatch(/\bdone\b/);
    expect(docs.anyPlaces_ScalarRestQuery).toMatch(/\btext\b/);
    expect(docs.anyPlaces_TypedScalarQuery).toMatch(/\btext\b/);
    expect(flat(docs.anyPlaces_TypedPairQuery!)).toMatch(/\bdone\b.*\btext\b/);
  });

  it('follows a component made by memo() or forwardRef() renamed by a const and picked by a condition, as a plain function, and says TACTIQL1055 at each branch it cannot see into', () => {
    // Each one it may be is followed: both reads (`&&`: only the one it may render). A branch it cannot see into is
    // TACTIQL1055, at the tag where it is rendered, and at each branch where it is handed to a component that renders it.
    expect(
      compile('wrappedAliases.tsx').diagnostics.map((d) => `${d.line}:${d.column} ${d.code}[${d.recipe}]`),
    ).toEqual([
      '74:11 TACTIQL1055[render-each-by-name]',
      '80:11 TACTIQL1055[render-each-by-name]',
      '85:29 TACTIQL1055[pass-function-written]',
      '85:38 TACTIQL1055[pass-function-written]',
    ]);
    const docs = reportedDocuments('wrappedAliases.tsx');
    for (const name of ['Conditional', 'Swapped', 'Or', 'Nullish', 'Generic']) {
      expect(flat(docs[`wrappedAliases_${name}Query`]!), name).toMatch(/\bdone\b.*\btext\b/);
    }
    expect(flat(docs.wrappedAliases_ThreeWayQuery!)).toMatch(/\bdone\b.*\btags\b.*\btext\b/);
    expect(docs.wrappedAliases_AndQuery).toMatch(/\btext\b/);
    expect(flat(docs.wrappedAliases_HandedQuery!)).toMatch(
      /fragment wrappedAliases_Show_todo on Todo \{[^}]*\bdone\b[^}]*\btext\b/,
    );
  });

  it('reports schema data a context types any at its provider, including a member or callback result', () => {
    const errors = [...compile('contextAny.tsx').diagnostics].sort((a, b) => a.line - b.line);
    expect(errors.map((d) => [d.line, d.code, d.recipe])).toEqual([
      ...[21, 27, 33, 38, 43, 58, 78, 82].map((line) => [line, 'TACTIQL1160', 'type-context-value']),
      [99, 'TACTIQL1055', 'render-each-by-name'],
    ]);
    expect(errors[0]!.message).toContain('Row');
    expect(errors[1]!.message).toContain('second');
    // A scalar in an untyped place loses no read. Other members still supply the reader's fields.
    const docs = reportedDocuments('contextAny.tsx');
    expect(docs.contextAny_WithScalarQuery).toMatch(/\btext\b/);
    expect(docs.contextAny_WithScalarQuery).toMatch(/\bdone\b/);
    expect(docs.contextAny_WithPairQuery).toMatch(/\bauthor\b[^}]*\bname\b/);
    expect(docs.contextAny_PlainQuery).toMatch(/\btext\b/);
  });

  it('reports schema data copied by Object.assign into an object typed any, where it is copied', () => {
    expect(
      compile('anyInsideAssigned.ts').diagnostics.map((d) => `${d.line}:${d.column} ${d.code}[${d.recipe}]`),
    ).toEqual(['6:30 TACTIQL1160[remove-any]']);
  });

  it.each(['Plain', 'Annotated', 'Destructured', 'Parameter', 'Satisfied', 'MutableList', 'ShelfMethod'])(
    'follows schema data where its type keeps it, as the fixes of TACTIQL1160 leave it: %s',
    async (name) => {
      expect(compile('anyInside.ts').diagnostics).toEqual([]);
      expect(documents('anyInside.ts')[`anyInside_${name}Query`]).toMatch(/\btext\b/);
      expect((await run('anyInside.ts', name)).value).toEqual(['todo 1', 'todo 2']);
    },
  );

  it('follows schema data into useState without a type argument, as the fix of TACTIQL1160 leaves it', () => {
    expect(compile('anyInsideState.ts').diagnostics).toEqual([]);
    expect(documents('anyInsideState.ts').anyInsideState_StateOfQuery).toMatch(/\btext\b/);
  });

  it.each<[string, string[], unknown]>([
    ['Pluck', ['done'], [false, true]],
    ['MapLoop', ['done'], [false, true]],
    ['RecordLoop', ['done'], { false: 1, true: 1 }],
    ['DiscardedPluck', ['done'], 2],
    ['SiteDone', ['done'], [false, true]],
    ['SiteText', ['text'], ['todo 1', 'todo 2']],
    ['UnusedKey', ['done'], [false, true]],
    ['Scalar', ['done'], false],
    ['ArrowPluck', ['done'], [false, true]],
    ['MethodPluck', ['done'], [false, true]],
    ['DefaultKey', ['done'], [false, true]],
    ['SortedCopy', ['done'], 2],
    ['Picks', ['done'], [false, false, true, false, 1]],
    ['FilteredCopy', ['done'], [false, true, false, true]],
    ['EntriesLoop', ['done'], ['0:false', '1:true']],
    ['NestedPluck', ['done'], [false, true]],
    ['NamedComparator', ['done'], 2],
  ])(
    "follows what the app's own generic helper reads of each element, for the key its call gives: %s",
    async (name, fields, value) => {
      expect(rootFields(documents('genericHelpers.ts')[`genericHelpers_${name}Query`]!, 'todos')).toEqual(fields);
      expect((await run('genericHelpers.ts', name)).value).toEqual(value);
    },
  );

  it.each<[string, string[], unknown]>([
    ['ImportedPluck', ['done'], [false, true]],
    ['ImportedTwice', ['text'], ['todo 1', 'todo 2']],
  ])(
    'follows a generic helper of another module (genericHelpersShared.ts) for the key its call gives: %s',
    async (name, fields, value) => {
      expect(rootFields(documents('genericImported.ts')[`genericImported_${name}Query`]!, 'todos')).toEqual(fields);
      expect((await run('genericImported.ts', name)).value).toEqual(value);
    },
  );

  it.each<[string, string[], unknown]>([
    ['GroupByCallback', ['done', 'text'], ['todo 1', 'todo 2']],
    ['KeyBy', ['text'], ['todo 1', 'todo 2']],
    ['CallbackKey', ['text'], 'todo 1'],
    ['ReduceGroup', ['text'], ['todo 1', 'todo 2']],
    ['CountBy', ['done'], 1],
    ['MaxBy', ['done', 'text'], 'todo 2'],
    ['FirstOf', ['text'], 'todo 1'],
    ['ZipBy', ['text'], ['todo 1', 'todo 2']],
    ['Without', ['text'], 'todo 1'],
    ['Chunks', ['text'], ['todo 1', 'todo 2']],
    ['Forked', ['done', 'text'], [['todo 2'], 1]],
  ])(
    "selects what is read of the result of the app's own generic helper on the elements it holds: %s",
    async (name, fields, value) => {
      expect(rootFields(documents('genericResults.ts')[`genericResults_${name}Query`]!, 'todos')).toEqual(fields);
      expect((await run('genericResults.ts', name)).value).toEqual(value);
    },
  );

  it.each([
    ['ViaLocal', /author \{[^{}]*name/],
    ['Destructured', /author \{[^{}]*name/],
    ['TwoLevels', /todos \{[^{}]*text/],
    ['HandedOn', /author \{[^{}]*name/],
    ['ListLocal', /todos \{[^{}]*text[^]*\btags\b/],
    ['CallbackLocal', /author \{[^{}]*name/],
    ['CallbackDestructured', /author \{[^{}]*name/],
    ['CallbackTwoLevels', /todos \{[^{}]*text/],
    ['CallbackHandedOn', /author \{[^{}]*name/],
    ['CallbackListLocal', /todos \{[^{}]*text[^]*\btags\b/],
  ])(
    'selects an object field a generic helper reads by its name through a local, as the analysis before generic helpers did, with no diagnostic: %s',
    (name, read) => {
      expect(failures(compile('genericLocals.ts').diagnostics)).toEqual([]);
      expect(documents('genericLocals.ts')[`genericLocals_${name}Query`]).toMatch(read);
    },
  );

  it.each([
    ['Destructure', ['text']],
    ['HasOwn', ['text']],
    ['In', ['done']],
    ['Recurse', ['done', 'text']],
    ['ViaMethod', ['text']],
  ])(
    "selects what a generic helper reads by the call's key through a computed binding, a presence test, a call of itself or a method of a const object: %s",
    (name, fields) => {
      expect(rootFields(documents('genericShapes.ts')[`genericShapes_${name}Query`]!, 'todos')).toEqual(fields);
    },
  );

  it('says where a generic helper hands the data whole to code that reads or lists every field, or to a helper that calls it back', () => {
    const diagnostics = failures(compile('genericShapesErrors.ts').diagnostics);
    expect(diagnostics.map((diagnostic) => `${diagnostic.line} ${diagnostic.code} ${diagnostic.recipe}`)).toEqual([
      '9 TACTIQL1351 read-fields-by-name',
      '15 TACTIQL1351 read-fields-by-name',
      '21 TACTIQL1351 read-fields-by-name',
      '27 TACTIQL1351 name-the-fields',
      '37 TACTIQL1351 read-fields-by-name',
      '48 TACTIQL1007 type-with-fields',
    ]);
    expect(diagnostics.map((diagnostic) => diagnostic.message.match(/hands whole to ([^ ]+)/)?.[1])).toEqual([
      'Object.keys()',
      'Object.values()',
      'Object.entries()',
      'JSON.stringify()',
      'for...in',
      undefined,
    ]);
    expect(diagnostics[5]!.message).toContain('"ping" hands it to a function that calls this one back');
  });

  it.each([
    ['SetSpreadQuery', ['text']],
    ['IdentityQuery', ['text']],
    ['MapGetQuery', ['text']],
    ['DefaultListQuery', ['text']],
    ['ConcatQuery', ['text']],
    ['ConcatQuery3', ['text']],
    ['EitherCalleeQuery', ['done', 'text']],
  ])(
    'selects what a generic helper reads of the data after it moves it to a Set, a Map, an identity, a defaulted list, the second list of a concat or the other arm of a conditional callee: %s',
    (name, fields) => {
      expect(failures(compile('genericRoles.ts').diagnostics)).toEqual([]);
      expect(rootFields(documents('genericRoles.ts')[`genericRoles_${name}`]!, 'todos')).toEqual(fields);
    },
  );

  it.each([
    ['ExplicitUndefinedQuery', ['text']],
    ['MaybeUndefinedQuery', ['done', 'text']],
    ['OtherParameterQuery', ['text']],
    ['DelegatedQuery', ['text']],
    ['OverloadQuery', ['done']],
    ['OverloadQuery2', ['done', 'text']],
  ])(
    'selects what a generic helper reads by a key its default gives: passed undefined, maybe undefined, another parameter, left out by a helper that calls it, an optional key an overload leaves out: %s',
    (name, fields) => {
      expect(rootFields(documents('genericDefaults.ts')[`genericDefaults_${name}`]!, 'todos')).toEqual(fields);
    },
  );

  it("selects the row a generic helper's callback takes by its index in a rest parameter, and says a key given as every field of the row as TACTIQL1013 with the union", () => {
    const all = documents('genericKeys.ts');
    expect(rootFields(all.genericKeys_RestArgumentsQuery!, 'todos')).toEqual(['text']);
    expect(rootFields(all.genericKeys_RestPatternQuery!, 'todos')).toEqual(['text']);
    const diagnostics = failures(compile('genericKeysErrors.ts').diagnostics);
    expect(diagnostics.map((diagnostic) => `${diagnostic.line} ${diagnostic.code} ${diagnostic.recipe}`)).toEqual([
      '9 TACTIQL1013 type-key',
    ]);
    expect(diagnostics[0]!.message).toMatch(
      /the key it is given can be any of "__typename", "author", .*"text".*, and "author" is not a field it can read by key/,
    );
  });

  it('selects what a curried prop handed to map, a generic callback, keys given as rest arguments or a list, and rows given as rest arguments read; says a memoizing wrapper at the call', () => {
    const result = compile('genericKnown.ts');
    expect(
      failures(result.diagnostics).map((diagnostic) => `${diagnostic.line} ${diagnostic.code} ${diagnostic.recipe}`),
    ).toEqual(['49 TACTIQL1007 type-with-fields']);
    expect(failures(result.diagnostics)[0]!.message).toContain(
      '"memoPick" takes "startQuery().todos({ limit: 2 })" in its rest parameter "args"',
    );
    const all = Object.fromEntries(result.operations.map((operation) => [operation.name, operation.document]));
    expect(rootFields(all.genericKnown_PropQuery!, 'todos')).toEqual(['text']);
    expect(rootFields(all.genericKnown_WrittenGenericQuery!, 'todos')).toEqual(['text']);
    expect(rootFields(all.genericKnown_RestKeysQuery!, 'todos')).toEqual(['done', 'text']);
    expect(rootFields(all.genericKnown_PickManyQuery!, 'todo')).toEqual(['done', 'text']);
    expect(rootFields(all.genericKnown_RestItemsQuery!, 'todo')).toEqual(['text']);
    expect(rootFields(all.genericKnown_RestSpreadQuery!, 'todos')).toEqual(['text']);
  });

  it.each<[string, string[], unknown]>([
    ['LoopPick', ['done', 'text'], ['todo 1', false]],
    ['LoopPickRest', ['done', 'text'], false],
    ['LoopPickConst', ['text'], 'todo 1'],
  ])(
    'follows a generic pick that copies each key the call gives in a for...of loop: %s',
    async (name, fields, value) => {
      expect(rootFields(documents('genericLoopKeys.ts')[`genericLoopKeys_${name}Query`]!, 'todo')).toEqual(fields);
      expect((await run('genericLoopKeys.ts', name)).value).toEqual(value);
    },
  );

  it('says why a generic pick reads by keys other than the call wrote: the list changed or handed on, the key assigned, every key of the object', () => {
    const diagnostics = failures(compile('genericLoopKeysErrors.ts').diagnostics);
    expect(diagnostics.map((diagnostic) => `${diagnostic.line} ${diagnostic.code} ${diagnostic.recipe}`)).toEqual([
      '14 TACTIQL1013 type-key',
      '23 TACTIQL1013 type-key',
      '37 TACTIQL1013 type-key',
      '50 TACTIQL1013 type-key',
      '60 TACTIQL1007 type-with-fields',
    ]);
    const why = diagnostics.map((diagnostic) => diagnostic.message);
    expect(why[0]).toContain(
      'may hold other keys than the call wrote by the time it is read ("keys.push(extra)", line 7)',
    );
    expect(why[1]).toContain('("keys.push(extra)", line 18)');
    expect(why[2]).toContain('("addDone(keys as string[])", line 30)');
    expect(why[3]).toContain('it assigns "k" another key ("k = other", line 43)');
  });

  it('says where a generic helper hands the data in an object it makes to a function of the app no type parameter follows it into', () => {
    const diagnostics = failures(compile('genericHandedErrors.ts').diagnostics);
    expect(diagnostics.map((diagnostic) => `${diagnostic.line} ${diagnostic.code} ${diagnostic.recipe}`)).toEqual([
      '13 TACTIQL1007 type-with-fields',
    ]);
    expect(diagnostics[0]!.message).toContain('"wrap" is handed to a function the compiler does not follow');
  });

  it('says TACTIQL1352 where a generic helper hands the data, alone or in an object, to a function typed to take any value, as plain code says it', () => {
    const diagnostics = failures(compile('genericOpaqueErrors.ts').diagnostics);
    expect(diagnostics.map((diagnostic) => `${diagnostic.line} ${diagnostic.code} ${diagnostic.recipe}`)).toEqual([
      '11 TACTIQL1352 hand-the-fields',
      '17 TACTIQL1352 hand-the-fields',
      '21 TACTIQL1352 hand-the-fields',
    ]);
    expect(diagnostics[0]!.message).toContain('"wrapInBox" hands to "opaque" as "row" of its argument, typed unknown');
    expect(diagnostics[1]!.message).toContain('"wrapRow" hands to "opaque" as its argument 1, typed unknown');
  });

  it('selects what a function returned by another reads by the key the outer call was given: handed to map, or called with the row', () => {
    const all = documents('genericCurried.ts');
    expect(rootFields(all.genericCurried_ByKeyQuery!, 'todos')).toEqual(['text']);
    expect(rootFields(all.genericCurried_CalledWithRowQuery!, 'todo')).toEqual(['done']);
  });

  it('says where a generic helper stores the data through a literal or this, returns it from a getter, is given it in a spread, or returns it beside a captured value', () => {
    const diagnostics = failures(compile('genericRolesErrors.ts').diagnostics);
    expect(
      diagnostics
        .map((diagnostic) => `${diagnostic.line} ${diagnostic.code} ${diagnostic.recipe}`)
        .sort((a, b) => parseInt(a) - parseInt(b)),
    ).toEqual([
      '8 TACTIQL1007 keep-in-caller',
      '16 TACTIQL1007 keep-in-caller',
      '25 TACTIQL1007 keep-in-caller',
      '37 TACTIQL1007 type-with-fields',
      '43 TACTIQL1007 type-with-fields',
      '51 TACTIQL1001 pass-as-parameter',
    ]);
  });

  it("selects what is read of a generic helper's result on every source it can come from: the argument and the callback that supplies another", async () => {
    const all = documents('genericResults.ts');
    expect(rootFields(all.genericResults_ChooseQuery!, 'todos')).toEqual(['text']);
    expect(rootFields(all.genericResults_ChooseQuery2!, 'todo')).toEqual(['text']);
    expect((await run('genericResults.ts', 'Choose')).value).toBe('todo 1');
    // (The supplier declared in the module, not written in place: its own query selects what is read of the result.)
    expect(rootFields(all.genericResults_ChooseNamedQuery!, 'todos')).toEqual(['text']);
    expect(rootFields(all.genericResults_secondTodoQuery!, 'todo')).toEqual(['text']);
    expect((await run('genericResults.ts', 'ChooseNamed')).value).toBe('todo 1');
  });

  it('reports where a generic helper lets a row or a key go where the call cannot follow it: a store, an untracked array, a widened key, an opaque source', () => {
    const diagnostics = failures(compile('genericHelpersErrors.ts').diagnostics);
    expect(
      diagnostics
        .map((diagnostic) => `${diagnostic.line} ${diagnostic.code}`)
        .sort((a, b) => parseInt(a) - parseInt(b)),
    ).toEqual([
      // swap's store in module state, at the store; remember's caller array, at the call; widened's key; restore's cache,
      // at the call whose result may be it; a container filled with what the helper is given and with a row it stored; a
      // function the caller passes, not typed with T; an array the caller passes, filled by a helper the helper calls; a
      // key copied into a list and read back.
      '11 TACTIQL1007',
      '29 TACTIQL1007',
      '42 TACTIQL1013',
      '52 TACTIQL1001',
      '68 TACTIQL1001',
      '76 TACTIQL1007',
      '88 TACTIQL1007',
      '96 TACTIQL1013',
    ]);
    const at = (line: number) => diagnostics.find((diagnostic) => diagnostic.line === line)!;
    expect(at(11).message).toContain('"previous"');
    expect(at(29).message).toContain('"seen"');
    expect(at(52).message).toContain("cache.get('last')");
    expect(at(76).message).toContain('"visit"');
    expect(at(88).message).toContain('"seen"');
    expect([at(11), at(29), at(76), at(96)].map((diagnostic) => diagnostic.recipe)).toEqual([
      'keep-in-caller',
      'keep-in-caller',
      'callback-of-type-parameter',
      'index-with-parameter',
    ]);
  });

  it.each([
    ['GroupAnnotated', ['todo 2']],
    ['GroupAnnotatedUntyped', ['todo 2']],
    ['MapGroupAnnotated', ['todo 2']],
    ['FromAnnotated', ['false', 'true']],
  ])('follows a callback annotated with the schema type into a library call generic in it: %s', async (name, value) => {
    expect(compile('annotatedLibraryCallbacks.ts').diagnostics).toEqual([]);
    expect((await run('annotatedLibraryCallbacks.ts', name)).value).toEqual(value);
  });

  it('selects the field named at a call to a keyed or generic helper alongside other fields', async () => {
    expect(compile('gapKeyedPartly.ts').diagnostics).toEqual([]);
    expect((await run('gapKeyedPartly.ts', 'Partly')).value).toEqual(['todo 1: false', 'todo 2: true']);
    expect(compile('genericCellCalls.ts').diagnostics).toEqual([]);
    expect((await run('genericCellCalls.ts', 'GenericCell')).value).toEqual(['todo 1: false', 'todo 2: true']);
    expect((await run('genericCellCalls.ts', 'UnionCell', 'done')).value).toEqual(['false', 'true']);
    expect((await run('genericCellCalls.ts', 'UnionCell', 'id')).value).toEqual(['1', '2']);
  });

  it.each([
    ['KeyOfUnion', ['done'], ['todo 1: false', 'todo 2: true']],
    ['KeysWritten', [], ['todo 1: false/1', 'todo 2: true/2']],
    ['KeyOnly', [], ['false', 'true']],
  ])('selects the keys code reads data by: %s', async (name, args, value) => {
    expect(compile('keyedPartly.ts').diagnostics).toEqual([]);
    expect((await run('keyedPartly.ts', name, ...args)).value).toEqual(value);
  });

  // (Main's keyed helper reads decide these: TACTIQL1013 for a key no call tells, TACTIQL1007 for a helper reading every key.)
  it.each([
    [
      'KeyUnknown',
      'TACTIQL1013[type-key] Cannot tell which field "cell" reads on "todo". Pass a literal field name or a union of field names, or pass an object with the fields it needs.',
    ],
    [
      'EveryKey',
      'TACTIQL1007[type-with-fields] "every" takes a field key and uses the whole object where the compiler cannot follow its indexed reads. ' +
        'Read the field directly in the helper, or pass an object with the fields it needs.',
    ],
  ])('reports a key the compiler cannot tell, whatever else reads the data: %s', async (name, message) => {
    const { diagnostics } = compile('keyedPartlyErrors.ts');
    const line =
      readFileSync(file('keyedPartlyErrors.ts'), 'utf8')
        .split('\n')
        .findIndex((text) => text.includes(`function ${name}(`)) + 1;
    expect(
      diagnostics
        .filter((d) => d.line > line && d.line <= line + 3)
        .map((d) => `${d.severity} ${d.code}[${d.recipe}] ${d.message}`),
    ).toEqual([`error ${message}`]);
    // What it advises: send the fields meant.
    expect((await run('keyedPartlyAdvice.ts', 'KeyUnknownSent', 'done')).value).toEqual([
      'todo 1: false',
      'todo 2: true',
    ]);
  });

  it('reports reads by key when the caller cannot supply a scalar selection', () => {
    const { diagnostics } = compile('unresolvedCell.ts');
    expect(failures(diagnostics).map((diagnostic) => [diagnostic.line, diagnostic.code])).toEqual([
      [5, 'TACTIQL1007'],
      [14, 'TACTIQL1013'],
      [22, 'TACTIQL1007'],
      [30, 'TACTIQL1007'],
      [39, 'TACTIQL1007'],
    ]);
  });

  it('selects the field named by a keyed helper and rejects reading whole schema data through an unbounded record', () => {
    const { diagnostics } = compile('keyedReads.ts');
    expect(
      diagnostics.map(
        (diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code}[${diagnostic.recipe}]`,
      ),
    ).toEqual(['16:43 TACTIQL1013[read-by-name]']);
  });
}
