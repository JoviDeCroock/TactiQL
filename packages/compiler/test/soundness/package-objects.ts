/** Rows put into a package's object, and the keys the call that made it names. Run by `soundness.test.ts`. */
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { file } from './projects.ts';
import { rootFields, type Suite } from './suite.ts';

export function packageObjects(suite: Suite): void {
  const { compile, errors, failures } = suite;

  it('selects what a typed or generic function reads that a generic wrapper hands its rest arguments to whole, says one that keeps them, and selects what a memoized typed function handed to map reads', () => {
    const result = compile('genericForwarded.ts');
    expect(
      failures(result.diagnostics).map((diagnostic) => `${diagnostic.line} ${diagnostic.code} ${diagnostic.recipe}`),
    ).toEqual(['43 TACTIQL1007 keep-in-caller']);
    expect(failures(result.diagnostics)[0]!.message).toContain('in "kept", which is declared outside the function');
    const all = Object.fromEntries(result.operations.map((operation) => [operation.name, operation.document]));
    expect(rootFields(all.genericForwarded_DebouncedQuery!, 'todos')).toEqual(['text']);
    expect(rootFields(all.genericForwarded_DebouncedGenericQuery!, 'todos')).toEqual(['text']);
    expect(rootFields(all.genericForwarded_MemoOverMapQuery!, 'todos')).toEqual(['text']);
  });

  it('selects on rows handed to a package at a constrained type parameter what the constraint names, as the constraint itself typed there selects, a recursive one to the same depth', () => {
    // Was: `doneOnly<T extends { done: boolean }>(rows): T[]` selected nothing and said nothing, and the tree whose
    // constraint holds `T` again stopped there (`todos { id }`) without TACTIQL1017.
    const result = compile('libraryConstrained.ts');
    expect(
      failures(result.diagnostics)
        .map((diagnostic) => `${diagnostic.line} ${diagnostic.code}`)
        .sort(),
    ).toEqual(['13 TACTIQL1017', '16 TACTIQL1017']);
    const all = Object.fromEntries(result.operations.map((operation) => [operation.name, operation.document]));
    expect(rootFields(all.libraryConstrained_DoneOnlyQuery!, 'todos')).toEqual(['done']);
    expect(rootFields(all.libraryConstrained_NamedAndIndexedQuery!, 'todos')).toEqual(['done']);
    // (Named in an intersection or a union: was nothing, without a word.)
    expect(rootFields(all.libraryConstrained_IntersectedQuery!, 'todos')).toEqual(['done', 'text']);
    expect(rootFields(all.libraryConstrained_EitherOfQuery!, 'todos')).toEqual(['done', 'text']);
    // (Beside a member no row can be, `{ done: boolean } | undefined`, a function: was nothing, without a word.)
    expect(rootFields(all.libraryConstrained_MaybeDoneQuery!, 'todos')).toEqual(['done']);
    expect(rootFields(all.libraryConstrained_TextOrCallQuery!, 'todos')).toEqual(['text']);
    expect(all.libraryConstrained_TreeGenericQuery!.replaceAll('TreeGeneric', 'TreeConcrete')).toEqual(
      all.libraryConstrained_TreeConcreteQuery,
    );
  });

  it("selects on every query whose rows are put into a package's object through its methods, and says a read off one that is returned", () => {
    // Was: `box.add(other)` after `createBox(rows)` selected on `rows` alone, and nothing on `other`'s query, without a word;
    // so did rows put in through a getter, a group of it, the list it gives back, or a package's function (68 to 83).
    const result = compile('libraryFills.ts');
    expect(
      failures(result.diagnostics)
        .map((diagnostic) => `${diagnostic.line} ${diagnostic.code}`)
        .sort(),
    ).toEqual([
      '104 TACTIQL1001',
      '35 TACTIQL1007',
      '36 TACTIQL1001',
      '68 TACTIQL1001',
      '72 TACTIQL1007',
      '73 TACTIQL1001',
      '78 TACTIQL1007',
      '79 TACTIQL1001',
      '82 TACTIQL1352',
      '83 TACTIQL1001',
    ]);
    const message = (line: number) =>
      failures(result.diagnostics).find((diagnostic) => diagnostic.line === line)!.message;
    expect(message(36)).toContain('"box" is returned at line 30');
    // (Its recipe was "Receive the data as a parameter", the fallback: the advice is to return what is read of it.)
    expect(failures(result.diagnostics).find((diagnostic) => diagnostic.line === 36)!.recipe).toBe(
      'return-what-is-read',
    );
    expect([message(68), message(73), message(79), message(83)]).toEqual([
      expect.stringContaining('"box" is given data at line 67 ("box.from(() => other)")'),
      expect.stringContaining('at line 72 ("box.group()")'),
      expect.stringContaining('at line 77 ("box.all()")'),
      expect.stringContaining('at line 83 ("boxes.addAll('),
    ]);
    // (Was the fallback, "Receive the data as a parameter": the advice is to put the data in where it is read.)
    expect(
      [68, 73, 79, 83].map(
        (line) => failures(result.diagnostics).find((diagnostic) => diagnostic.line === line)!.recipe,
      ),
    ).toEqual(Array(4).fill('fill-where-read'));
    // Lost where the function that makes it returns it (104): was the place's recipe and help, "Pass the data in as a
    // parameter"; now its reason's recipe, as where it is lost here, with that recipe's help alone.
    const elsewhere = failures(result.diagnostics).find((diagnostic) => diagnostic.line === 104)!;
    expect(elsewhere.message).toContain('is where the compiler loses it');
    expect(elsewhere.recipe).toBe('fill-where-read');
    expect(elsewhere.help).not.toContain('Pass the data in as a parameter');
    const all = Object.fromEntries(result.operations.map((operation) => [operation.name, operation.document]));
    for (const name of [
      'AddedLaterQuery',
      'AddedLaterQuery2',
      'ResetLaterQuery',
      'onReloadQuery',
      'HandedOnQuery',
      'HandedOnQuery2',
      'ResetInHelperQuery',
      'ResetInHelperQuery2',
    ]) {
      expect(rootFields(all[`libraryFills_${name}`]!, 'todos'), name).toEqual(['done']);
    }
    for (const name of ['AddedInLoopQuery', 'AddedInLoopQuery2', 'VisitedQuery', 'VisitedQuery2']) {
      expect(rootFields(all[`libraryFills_${name}`]!, 'todos'), name).toEqual(['text']);
    }
    // (Put in at the method's own type parameter, `addNamed<U extends T & { text: string }>(item: U)`: was text alone, without a word.)
    expect(rootFields(all.libraryFills_AddedAsNamedQuery!, 'todos')).toEqual(['done']);
    expect(rootFields(all.libraryFills_AddedAsNamedQuery2!, 'todos')).toEqual(['done', 'text']);
  });

  it("selects on rows put into a package's object it follows the keys the call that made it names", () => {
    // Was: `index.add(todo)` after `new Keyed(rows, { keys: ['text'] })` selected on the row what is read off the results
    // alone, not `text`, which the package reads of every row it holds; so did `setCollection(todos)`.
    // One made of no rows beside options (`new Keyed<Todo>([], { keys })`) was not followed: TACTIQL1001 at its reads.
    const result = compile('libraryFillKeys.ts');
    expect(failures(result.diagnostics).map((diagnostic) => `${diagnostic.line} ${diagnostic.code}`)).toEqual([
      '29 TACTIQL1007',
    ]);
    const all = Object.fromEntries(result.operations.map((operation) => [operation.name, operation.document]));
    expect(rootFields(all.libraryFillKeys_AddedQuery!, 'todos')).toEqual(['done', 'text']);
    expect(rootFields(all.libraryFillKeys_AddedQuery2!, 'todos')).toEqual(['done', 'text']);
    for (const name of ['ReplacedQuery', 'ReplacedQuery2', 'MadeEmptyQuery', 'AliasedQuery', 'AliasedQuery2']) {
      expect(rootFields(all[`libraryFillKeys_${name}`]!, 'todos'), name).toEqual(['text']);
    }
    for (const name of ['FieldsOfFilledQuery', 'FieldsOfFilledQuery2'])
      expect(rootFields(all[`libraryFillKeys_${name}`]!, 'todos'), name).toEqual(['done', 'text']);
  });

  it("selects the fields a list of strings names in options typed by the rows' type parameter, and says one it cannot read", () => {
    // Was: `new ListIndex(rows, { fields: ['text'] })` (minisearch's `fields: string[]` of `Options<T>`) selected nothing
    // and said nothing, where `{ field: 'text' }` at a member typed `string` selects text.
    const result = compile('libraryKeyLists.ts');
    expect(
      failures(result.diagnostics)
        .map((diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code} ${diagnostic.recipe}`)
        .sort(),
    ).toEqual(
      ['24:84', '28:84', '32:67', '37:76', '41:75', '46:65']
        .map((at) => `${at} TACTIQL1352 plain-rows-that-name-the-fields`)
        .sort(),
    );
    expect(failures(result.diagnostics)[0]!.message).toContain(
      'by the names in "fields", typed string[], which nothing ties to Todo',
    );
    const all = Object.fromEntries(result.operations.map((operation) => [operation.name, operation.document]));
    for (const read of [/author \{[^}]*\bname\b/, /\bdone\b/, /\btext\b/])
      expect(all.libraryKeyLists_ListedQuery!).toMatch(read);
    expect(rootFields(all.libraryKeyLists_OptionsAsConstQuery!, 'todos')).toEqual(['done', 'text']);
    expect(rootFields(all.libraryKeyLists_NotKeysQuery!, 'todos')).toEqual(['text']);
  });

  it('says a string at a key of the rows that names no field and is near one, naming that field, with a suggested fix', () => {
    // Was: `sortBy(todos, 'txet')` selected nothing and said nothing (a first name that is no field was taken for no key),
    // `map(todos, 'author.nmae')` was TACTIQL1013 with no name, and <Bar dataKey="txet"> kept the chart's TACTIQL1352.
    const result = compile('nearestField.tsx');
    expect(
      failures(result.diagnostics).map(
        (diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code} ${diagnostic.recipe}`,
      ),
    ).toEqual(
      ['9:55', '13:68', '17:56', '21:55', '25:52', '29:70', '32:70', '36:57', '43:20', '50:52'].map(
        (at) => `${at} TACTIQL1019 nearest-field`,
      ),
    );
    const said = (line: number) => result.diagnostics.find((diagnostic) => diagnostic.line === line)!;
    expect(said(9).message).toContain(
      '"txet" names no field of Todo, so nothing is fetched for it and it reads undefined at run time. ' +
        'It is most likely a misspelling of "text" of Todo: write \'text\'.',
    );
    expect(said(36).message).toContain(
      'It is as near to "done" of Todo as to "todos" of User: write the one meant (\'done\' or \'todos\').',
    );
    // The fix writes the field in place of the name, the rest of the path kept, and is a suggestion: a tie has none.
    const source = readFileSync(file('nearestField.tsx'), 'utf8');
    const fixed = (line: number) => {
      const { fix } = said(line);
      expect(fix?.suggested).toBe(true);
      const [edit] = fix!.edits;
      return (
        source.slice(source.lastIndexOf('\n', edit!.start) + 1, edit!.start) +
        edit!.text +
        source.slice(edit!.end, source.indexOf('\n', edit!.end))
      );
    };
    expect(fixed(9)).toContain("sortBy(startQuery().todos({ limit: 1 }), 'text')");
    expect(fixed(17)).toContain("orderBy(startQuery().todos({ limit: 3 }), 'text')");
    expect(fixed(25)).toContain("map(startQuery().todos({ limit: 5 }), 'author.name')");
    expect(fixed(32)).toContain("'endCursor')");
    expect(fixed(43)).toContain('<Bar dataKey="text" />');
    expect(fixed(50)).toContain("map(startQuery().todos({ limit: 7 }), 'text')");
    expect(said(36).fix).toBeUndefined();
    // The chart's other key is selected: the misspelt one reads nothing that is fetched.
    expect(
      rootFields(
        result.operations.find((operation) => operation.name === 'nearestField_ChartKeyQuery')!.document,
        'todos',
      ),
    ).toEqual(['done']);
    // Not said: the value of a `[key, value]` pair, a list of iteratees, a name of the rows' own type or as near to one,
    // also a chart's key. Strings too far for their length are TACTIQL1013 (no field, see below); a string in a list of
    // plain strings keeps its TACTIQL1352.
    expect(errors('nearestFieldQuiet.tsx')).toEqual([
      '45:28 TACTIQL1013',
      '45:56 TACTIQL1013',
      '45:86 TACTIQL1013',
      '45:118 TACTIQL1013',
      '49:84 TACTIQL1352',
    ]);
  });

  it('says a string at a key of the rows that names no field and is near none as TACTIQL1013, as a later name of a path', () => {
    // Was on the merge of AP-b's rule: `map(todos, 'zzzz')` was a call given the data whole (TACTIQL1352, nothing in the
    // call names a field); `sortBy(todos, 'zzzz')` said nothing; <Bar dataKey="zzzz"> kept the chart's TACTIQL1352.
    const result = compile('noFieldKey.tsx');
    expect(
      failures(result.diagnostics).map(
        (diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code} ${diagnostic.recipe}`,
      ),
    ).toEqual(['10:52', '14:55', '21:20'].map((at) => `${at} TACTIQL1013 type-key`));
    expect(failures(result.diagnostics)[0]!.message).toBe(
      '"map" reads "zzzz" of "startQuery().todos({ limit: 1 })" by key, and "zzzz" is no field of Todo: it reads undefined at run time. Name a field of Todo there (for example \'text\').',
    );
    const operations = Object.fromEntries(result.operations.map((operation) => [operation.name, operation.document]));
    // The chart's other keys are selected, and the rows' own names say nothing.
    expect(rootFields(operations.noFieldKey_ChartKeyQuery!, 'todos')).toEqual(['done']);
    expect(rootFields(operations.noFieldKey_RowsOwnKeyQuery!, 'todos')).toEqual(['text']);
  });

  it('says options a call hands a package that the compiler cannot see, where a member typed plain string names the field it reads, and selects one typed as field names', () => {
    // Was: a parameter, a prop or another module's value at `options: PickOptions<T>` selected nothing and said nothing,
    // where `{ field: 'text' }` written in the call selects text; `{ field: 'text' | 'done' }` selected nothing either.
    const result = compile('libraryKeysUnseen.ts');
    expect(
      failures(result.diagnostics)
        .map((diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code} ${diagnostic.recipe}`)
        .sort(),
    ).toEqual(
      ['8:51', '11:51', '14:51', '22:52'].map((at) => `${at} TACTIQL1352 plain-rows-that-name-the-fields`).sort(),
    );
    expect(failures(result.diagnostics)[0]!.message).toContain(
      'by the name in "field", typed string, which nothing ties to Todo, and "options" is not known until the program runs',
    );
    const all = Object.fromEntries(result.operations.map((operation) => [operation.name, operation.document]));
    expect(rootFields(all.libraryKeysUnseen_NarrowedQuery!, 'todos')).toEqual(['done', 'text']);
  });

  it('says a string known only when the program runs at a member typed plain string beside the rows, naming where a label goes, and selects a union of field names', () => {
    // Was: `headerName: t('title')` beside `field: 'text'`, `{ field: name }` and `{ label: t('done') }` in a call said
    // nothing, and `{ field: key }` with key typed 'text' | 'done' selected neither (the element was said given rows whole).
    const result = compile('libraryKeysLabels.tsx');
    expect(
      failures(result.diagnostics).map(
        (diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code} ${diagnostic.recipe}`,
      ),
    ).toEqual([
      '9:100 TACTIQL1352 label-where-rendered',
      '12:100 TACTIQL1352 label-where-rendered',
      '15:62 TACTIQL1352 plain-rows-that-name-the-fields',
      '18:77 TACTIQL1352 plain-rows-that-name-the-fields',
    ]);
    expect(failures(result.diagnostics)[0]!.message).toContain(
      'If "headerName" holds a label, give it at "header" or "renderHeader" instead',
    );
    expect(failures(result.diagnostics)[2]!.message).not.toContain('holds a label');
    const all = Object.fromEntries(result.operations.map((operation) => [operation.name, operation.document]));
    for (const name of ['Translated', 'FromProp', 'Rendered', 'Written'])
      expect(rootFields(all[`libraryKeysLabels_${name}Query`]!, 'todos'), name).toEqual(['text']);
    expect(rootFields(all.libraryKeysLabels_CallLabelQuery!, 'todos')).toEqual(['done']);
    expect(rootFields(all.libraryKeysLabels_UnionQuery!, 'todos')).toEqual(['done', 'text']);
  });

  it("reads a package's class imported by name as the package's, as it does one reached through its module (`new Fuse(rows)`), also under another name in a const or taken out of a module loaded when it runs", () => {
    // Was: `new Finder(rows)` with Finder imported by name was TACTIQL1001, "finder may be the value here": the import was
    // taken for the class, and the import is in sight. So was a class imported under another name. So, TACTIQL1001 and
    // TACTIQL1007, were one under another name in a const (LocalName) and one taken out of `await import(...)` (Loaded):
    // the const was taken for the class. One of several or annotated as another (EitherClass, AnnotatedClass) is still said.
    const result = compile('libraryConstructed.ts');
    expect(failures(result.diagnostics).map((diagnostic) => `${diagnostic.line} ${diagnostic.code}`)).toEqual([
      '43 TACTIQL1001',
      '48 TACTIQL1001',
    ]);
    const all = Object.fromEntries(result.operations.map((operation) => [operation.name, operation.document]));
    for (const name of [
      'SearchedQuery',
      'AddedThenSearchedQuery',
      'AddedThenSearchedQuery2',
      'LoadedQuery',
      'LoadedQuery2',
    ]) {
      expect(rootFields(all[`libraryConstructed_${name}`]!, 'todos'), name).toEqual(['text']);
    }
    for (const name of ['RenamedQuery', 'LocalNameQuery', 'LocalNameQuery2'])
      expect(rootFields(all[`libraryConstructed_${name}`]!, 'todos'), name).toEqual(['done']);
  });

  it("says a read off a package's object reached another way than a method called on what holds it, and follows one in a let, made with await or Reflect.construct, filled by an optional method or through another made of the same list", () => {
    // Was: each said here selected on the rows the object was made of alone, and nothing on the row put in, without a
    // word; so did the five followed now (Reassignable to Reflected), which select on both. InRef, the object kept in a
    // ref React keeps for the component and filled through `ref.current`, is followed as a const (libraryFillsHooks.tsx).
    const result = compile('libraryFillsEscapes.tsx');
    expect(
      failures(result.diagnostics)
        .map((diagnostic) => `${diagnostic.line} ${diagnostic.code}`)
        .sort(),
    ).toEqual(
      [
        ...['14', '19', '25', '30', '36', '47', '53', '59'].map((line) => `${line} TACTIQL1001`),
        // (A row pushed into the object's own list, there and where it hands the list to a function: also said at the push.)
        '29 TACTIQL1007',
        '46 TACTIQL1007',
        '52 TACTIQL1007',
        '58 TACTIQL1007',
      ].sort(),
    );
    const all = Object.fromEntries(result.operations.map((operation) => [operation.name, operation.document]));
    for (const name of ['Reassignable', 'Awaited', 'Optional', 'SharedList', 'Reflected', 'InRef']) {
      for (const query of ['Query', 'Query2'])
        expect(rootFields(all[`libraryFillsEscapes_${name}${query}`]!, 'todos'), name + query).toEqual(['done']);
    }
  });

  it("names the argument a package's method puts a row into, not the object the method is called on", () => {
    // Was: "Cannot see what reads the Todo data put into "adapter"", the adapter, which keeps nothing; the row goes into
    // the state it is handed (Redux Toolkit's `adapter.addOne(state, action.payload)` in a reducer).
    const result = compile('libraryAdapter.ts');
    const said = failures(result.diagnostics);
    expect(
      said.map((diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code} ${diagnostic.recipe}`),
    ).toEqual(['8:25 TACTIQL1007 keep-the-id']);
    expect(said[0]!.message).toContain(
      'the Todo data "adapter.addOne" puts into "state" here: "state" is not an object this function makes',
    );
  });

  it("follows a package's object React keeps for the component (useMemo, useRef, useState) or a let set once, and a list of a hook's dependencies is no hand-off", () => {
    // Was: a row put in through `useMemo`'s object or a `let` set once was TACTIQL1007; through `useRef`'s `current` or
    // `useState`'s state, and with no fill at all (`useState(index)`), TACTIQL1001 at the hook; `[box, row]` of `useEffect`
    // was a hand-off (TACTIQL1001); none selected what is read of the rows put in.
    // A ref used only as `ref.current` and assigned whole is followed to what it is given (`heldRef`): read in `KeptOnly`
    // (was TACTIQL1001 at 37:80), assigned another object in `RefSet` and never read (was TACTIQL1007 at 63:17).
    const result = compile('libraryFillsHooks.tsx');
    expect(
      failures(result.diagnostics)
        .map((diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code}`)
        .sort(),
    ).toEqual(['69:22 TACTIQL1001', '71:46 TACTIQL1001', '77:10 TACTIQL1001', '81:27 TACTIQL1001'].sort());
    // Returned after a test (`ok && ref.current`, `ok || kept`): was "handed on ... Fill it where it is read", the advice for
    // one handed to a call; said as returned.
    for (const [line, at] of [
      [77, 77],
      [81, 82],
    ] as const) {
      const said = failures(result.diagnostics).find((diagnostic) => diagnostic.line === line)!;
      expect(said.message, String(line)).toContain(
        `"index" is returned at line ${at}, and where it goes its methods may put other data into it`,
      );
      expect(said.recipe, String(line)).toBe('return-what-is-read');
    }
    const all = Object.fromEntries(result.operations.map((operation) => [operation.name, operation.document]));
    const fields = (name: string) => rootFields(all[`libraryFillsHooks_${name}`]!, 'todos');
    for (const name of ['Memoized', 'InEffect', 'AssignedOnce']) {
      for (const query of ['Query', 'Query2']) expect(fields(name + query), name + query).toEqual(['done']);
    }
    for (const name of ['MemoizedKeys', 'InRef', 'InState']) {
      for (const query of ['Query', 'Query2']) expect(fields(name + query), name + query).toEqual(['done', 'text']);
    }
    // Kept with nothing put in, or replaced: as before objects were followed through their fills.
    // (`KeptOnly` reads `done` through the ref, now followed.)
    expect(fields('KeptOnlyQuery')).toEqual(['done', 'text']);
    for (const name of ['StateSetQuery', 'StateSetQuery2', 'RefSetQuery'])
      expect(fields(name), name).toEqual(['done', 'text']);
  });

  it("says rows put into a package's object the compiler does not follow to where it is read where they are put in, as a property set is", () => {
    // Was: the row put in selected nothing and said nothing, where the object was a parameter, a property, what a function
    // of the project returns, or one of two picked by a condition.
    const result = compile('libraryFillsUnfollowed.ts');
    expect(
      failures(result.diagnostics).map(
        (diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code} ${diagnostic.recipe}`,
      ),
    ).toEqual(['8:11', '15:17', '23:11', '28:11'].map((at) => `${at} TACTIQL1007 keep-the-id`));
    expect(failures(result.diagnostics)[1]!.message).toContain(
      'Cannot see what reads the Todo data put into "props.box" here',
    );
  });

  it('says where a generic helper spreads the list it is given into a list declared outside it, and follows one it makes and returns', () => {
    // Was: `kept.push(...xs)` selected nothing and said nothing, where `kept.push(x)` for each item was TACTIQL1007.
    const result = compile('genericSpreadInto.ts');
    expect(
      failures(result.diagnostics).map((diagnostic) => `${diagnostic.line} ${diagnostic.code} ${diagnostic.recipe}`),
    ).toEqual(['9 TACTIQL1007 keep-in-caller']);
    expect(failures(result.diagnostics)[0]!.message).toContain('"keepAll" stores the data it is given in "kept"');
    const all = Object.fromEntries(result.operations.map((operation) => [operation.name, operation.document]));
    expect(rootFields(all.genericSpreadInto_CopiedHereQuery!, 'todos')).toEqual(['done']);
  });

  it("selects what the typed function a memoizing wrapper is given reads where its callback only keys the wrapper's own map with the item, and says any other use", () => {
    const result = compile('genericMemo.ts');
    expect(
      failures(result.diagnostics).map((diagnostic) => `${diagnostic.line} ${diagnostic.code} ${diagnostic.recipe}`),
    ).toEqual([
      '41 TACTIQL1007 type-with-fields',
      '52 TACTIQL1007 type-with-fields',
      '65 TACTIQL1007 type-with-fields',
      '72 TACTIQL1007 type-with-fields',
    ]);
    expect(failures(result.diagnostics)[3]!.message).toContain(
      'to "memo(textOf)", whose parameter "arg" is typed by a type parameter',
    );
    const all = Object.fromEntries(result.operations.map((operation) => [operation.name, operation.document]));
    expect(rootFields(all.genericMemo_MemoTextQuery!, 'todos')).toEqual(['text']);
    expect(rootFields(all.genericMemo_WeakMemoDoneQuery!, 'todos')).toEqual(['done']);
  });

  it('follows the data through a chain of generic helpers six deep and says it past the depth followed, the same whichever call comes first', () => {
    const deep = compile('genericDepth.ts');
    const shallow = compile('genericDepthShallow.ts');
    expect(
      failures(deep.diagnostics).map((diagnostic) => `${diagnostic.line} ${diagnostic.code} ${diagnostic.recipe}`),
    ).toEqual(['64 TACTIQL1007 type-with-fields', '148 TACTIQL1351 read-fields-by-name']);
    expect(
      failures(shallow.diagnostics).map((diagnostic) => `${diagnostic.line} ${diagnostic.code} ${diagnostic.recipe}`),
    ).toEqual(['7 TACTIQL1007 type-with-fields']);
    for (const diagnostic of [failures(deep.diagnostics)[0]!, failures(shallow.diagnostics)[0]!]) {
      expect(diagnostic.message).toContain(
        '"deep0" hands the data on through more functions than the compiler follows',
      );
      // The function past the depth: the same whichever call came first and whatever summaries were kept.
      expect(diagnostic.message).toContain('("export function deep17<T, K extends keyof T>(xs: readonly...", ');
    }
    const byName = (result: typeof deep) =>
      Object.fromEntries(result.operations.map((operation) => [operation.name, operation.document]));
    const deepDocs = byName(deep);
    const shallowDocs = byName(shallow);
    expect(rootFields(deepDocs.genericDepth_DeepFirstQuery!, 'todos')).toEqual([]);
    expect(rootFields(deepDocs.genericDepth_DeepFirstQuery2!, 'todos')).toEqual(['text']);
    expect(rootFields(shallowDocs.genericDepthShallow_ShallowFirstQuery!, 'todos')).toEqual(['text']);
    expect(rootFields(shallowDocs.genericDepthShallow_ShallowFirstQuery2!, 'todos')).toEqual([]);
    // (Many uses of the data after the read by the call's key: still selected, and the uses that list every field said.)
    expect(rootFields(deepDocs.genericDepth_ManyUsesQuery!, 'todos')).toEqual(['text']);
    expect(rootFields(deepDocs.genericDepth_ManyWholeUsesQuery!, 'todos')).toEqual(['text']);
  });
}
