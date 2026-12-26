/** Data put into containers and read back: boxes, groupings, paths into objects made around it. Run by `soundness.test.ts`. */
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { compileLimit } from '../../../../vitest.shared.ts';
import { file } from './projects.ts';
import type { Suite } from './suite.ts';

export function containers(suite: Suite): void {
  const { compile, compilerOf, documents, exported, failures, flat, reportedDocuments, run, runProgram } = suite;

  it('selects what a container built of the data is read as where its type comes from the place it is written', async () => {
    // Was: only the key fields, the text and done read from the container never selected.
    expect(compile('typedContainers.ts').diagnostics).toEqual([]);
    for (const fn of ['AnnotatedMap', 'FromEntries', 'GroupBy']) {
      expect((await run('typedContainers.ts', fn)).value).toEqual([expect.any(String), expect.any(String)]);
    }
    expect((await run('typedContainers.ts', 'TypedMap')).value).toEqual([expect.any(Boolean), expect.any(Boolean)]);
  });

  it('reports data cast to never on its way into Object.groupBy, at the cast, with a fix that runs', async () => {
    // Was: no diagnostic, and the query selected only todos { __typename }; run() threw at todo.text.
    expect(
      compile('gapCastGroupBy.ts').diagnostics.map((d) => `${d.line}:${d.column} ${d.code}[${d.recipe}] ${d.message}`),
    ).toEqual([
      expect.stringMatching(
        /^8:78 TACTIQL1160\[remove-never-cast\] "todos" is schema data \(readonly Todo\[\]\) cast to never on its way into Object\.groupBy\(\) here/,
      ),
    ]);
    // What it advises: the call without the cast (castIntoLibrary.ts, Plain).
    expect((await run('castIntoLibrary.ts', 'Plain')).value).toEqual(['todo 1', 'todo 2']);
  });

  it.each(['Plain', 'NonNull', 'Satisfies', 'CastCallback', 'CastResult', 'MapGroupBy'])(
    'follows data into Object.groupBy through what keeps its type: %s',
    async (name) => {
      expect(compile('castIntoLibrary.ts').diagnostics).toEqual([]);
      expect(documents('castIntoLibrary.ts')[`castIntoLibrary_${name}Query`]).toMatch(/\btext\b/);
      expect((await run('castIntoLibrary.ts', name)).value).toEqual(['todo 1', 'todo 2']);
    },
  );

  it.each([
    ['AngleNever', /TACTIQL1160\[remove-never-cast\] .*cast to never on its way into Object\.groupBy\(\)/],
    ['MapNever', /TACTIQL1160\[remove-never-cast\] .*cast to never on its way into Map\.groupBy\(\)/],
    ['NeverThenCast', /TACTIQL1160\[remove-never-cast\] .*cast to never on its way into Object\.groupBy\(\)/],
    ['AsAny', /TACTIQL1160\[remove-any\] .*cast to any here/],
    ['UnknownAndBack', /TACTIQL1001\[.*\] .*passes through unknown here and comes back typed/],
  ])('reports data cast on its way into Object.groupBy: %s', (name, message) => {
    const { diagnostics } = compile('castIntoLibraryErrors.ts');
    const line =
      readFileSync(file('castIntoLibraryErrors.ts'), 'utf8')
        .split('\n')
        .findIndex((text) => text.includes(`function ${name}(`)) + 1;
    const own = diagnostics
      .filter((d) => d.line > line && d.line <= line + 3)
      .map((d) => `${d.code}[${d.recipe}] ${d.message}`);
    expect(own).toEqual([expect.stringMatching(message)]);
    // The fix (remove the cast) applied gives castIntoLibrary.ts's Plain, which runs.
  });

  it.each([
    ['CastList', 'remove-any'],
    ['CastArrayOf', 'remove-any'],
    ['CastReadonly', 'remove-any'],
    ['CastReadonlyArray', 'remove-any'],
    ['CastTuple', 'remove-any'],
    ['CastPartial', 'remove-any'],
    ['AngleList', 'remove-any'],
    ['Annotated', 'remove-any'],
    ['Destructured', 'remove-any'],
    ['Parameter', 'type-parameter'],
    ['Returned', 'remove-any'],
    ['ReturnedAny', 'remove-any'],
    ['StateOf', 'remove-any'],
    ['TypeArgument', 'remove-any'],
    ['PromiseOf', 'remove-any'],
    ['MapOf', 'remove-any'],
    ['Alias', 'remove-any'],
    ['AliasCast', 'remove-any'],
    ['Member', 'remove-any'],
    ['Predicate', 'narrowed-any'],
    ['PredicateObject', 'narrowed-any'],
    ['Asserted', 'narrowed-any'],
    ['AssertedAnswer', 'narrowed-any'],
    ['IsArray', 'narrowed-any'],
    ['IsArrayUnknown', 'narrowed-any'],
    ['BoxItems', 'remove-any'],
    ['BoxArgument', 'remove-any'],
    ['NestedArgument', 'remove-any'],
    ['TreeArgument', 'remove-any'],
  ])(
    'reports schema data given a type with any at or below its place, where it takes that type: %s',
    (name, recipe) => {
      const lines = readFileSync(file('anyInsideErrors.ts'), 'utf8').split('\n');
      const start = lines.findIndex((text) => text.includes(`function ${name}(`)) + 1;
      const end = lines.findIndex((text, index) => index >= start && text.startsWith('}')) + 1;
      const own = compile('anyInsideErrors.ts')
        .diagnostics.filter((d) => d.line > start && d.line <= end)
        .map((d) => `${d.code}[${d.recipe}]`);
      expect(own).toEqual([`TACTIQL1160[${recipe}]`]);
    },
  );

  // Each was silent (AnyStatePickRow said TACTIQL1352 with a fix that left it so): only the fields the component names were
  // fetched, and a read through the state (author.name) not.
  it.each([
    ['AnyStatePicked', 'useState<Todo | null>(null)'],
    ['AnyStateCast', 'useState<Todo | null>(null)'],
    ['AnyStateList', 'useState<Todo[]>([])'],
    ['AnyStateRecord', 'useState<Todo | null>(null)'],
    ['AnyStateUpdater', 'useState<Todo | null>(null)'],
    ['AnyStateFound', 'useState<Todo | undefined>()'],
    ['AnyStateIndexed', 'useState<Record<string, Todo>>({})'],
    ['AnyStateReducer', '(_: Todo | null, next: Todo)'],
    ['AnyStateForEach', 'useState<Todo | null>(null)'],
    ['AnyStatePickRow', 'Type "picked" as Todo'],
    ['AnyStateScalar', undefined],
    ['AnyStatePlain', undefined],
  ])('reports schema data given to a state typed any, with the type to write: %s', (name, advice) => {
    const lines = readFileSync(file('anyStateErrors.tsx'), 'utf8').split('\n');
    const start = lines.findIndex((text) => text.includes(`function ${name}(`)) + 1;
    const end = lines.findIndex((text, index) => index >= start && text.startsWith('}')) + 1;
    const own = compile('anyStateErrors.tsx').diagnostics.filter((d) => d.line >= start && d.line <= end);
    expect(own.map((d) => `${d.code}[${d.recipe}]`)).toEqual(
      advice ? [`TACTIQL1160[${name === 'AnyStatePickRow' ? 'type-parameter' : 'remove-any'}]`] : [],
    );
    if (advice) expect(own[0]!.message).toContain(advice);
  });

  // Each was silent: the field read by the key was not fetched.
  it.each([
    ['CastKeyHelper', 'castKeyCell', 'type-key'],
    ['CastKeyInline', 'CastKeyInline', 'read-by-name'],
    ['CastKeyConst', 'CastKeyConst', 'read-by-name'],
    ['CastKeyTyped', 'CastKeyTyped', undefined],
    ['CastKeyItems', 'CastKeyItems', undefined],
  ])(
    'reports a field of schema data cast through another type and read by a key it cannot tell: %s',
    (name, at, recipe) => {
      const lines = readFileSync(file('castKeyErrors.tsx'), 'utf8').split('\n');
      const start = lines.findIndex((text) => text.includes(`function ${at}(`)) + 1;
      const end = lines.findIndex((text, index) => index >= start && text.startsWith('}')) + 1;
      const own = compile('castKeyErrors.tsx')
        .diagnostics.filter((d) => d.line >= start && d.line <= end)
        .map((d) => `${d.code}[${d.recipe}]`);
      expect(own).toEqual(recipe ? [`TACTIQL1013[${recipe}]`] : []);
      if (name === 'CastKeyTyped')
        expect(reportedDocuments('castKeyErrors.tsx').castKeyErrors_CastKeyTypedQuery).toMatch(
          /\btext\b[\s\S]*\bdone\b|\bdone\b[\s\S]*\btext\b/,
        );
      if (name === 'CastKeyItems')
        expect(reportedDocuments('castKeyErrors.tsx').castKeyErrors_CastKeyItemsQuery).toMatch(/\bname\b/);
    },
  );

  // Each was silent: the component's reads through the undeclared prop were not fetched.
  it.each([
    ['SpreadPropLiteral', true],
    ['SpreadPropAny', true],
    ['SpreadPropHelper', true],
    ['SpreadPropElement', true],
    ['SpreadPropPassed', false],
    ['SpreadPropFields', false],
    ['SpreadPropHeld', false],
  ])('reports schema data spread into a component whose props do not declare it: %s', (name, reported) => {
    const lines = readFileSync(file('spreadPropErrors.tsx'), 'utf8').split('\n');
    const start = lines.findIndex((text) => text.includes(`function ${name}(`)) + 1;
    const end = lines.findIndex((text, index) => index >= start && text.startsWith('}')) + 1;
    const own = compile('spreadPropErrors.tsx').diagnostics.filter((d) => d.line >= start && d.line <= end);
    expect(own.map((d) => `${d.code}[${d.recipe}]`)).toEqual(reported ? ['TACTIQL1160[declare-prop]'] : []);
    if (reported)
      expect(own[0]!.message).toMatch(
        /^"todo" is schema data spread from .* into <SpreadProp\w+Badge>, whose props have no "todo"/,
      );
    if (name === 'SpreadPropHeld')
      expect(reportedDocuments('spreadPropErrors.tsx').spreadPropErrors_SpreadPropHeldQuery).toMatch(/\bname\b/);
  });

  // Each was silent: author.name, read back out of the container, was not fetched.
  it.each([
    ['LooseHeldKeySet', true],
    ['LooseHeldGet', true],
    ['LooseHeldKeysSpread', true],
    ['LooseHeldForEachKey', true],
    ['LooseHeldSetValues', true],
    ['LooseHeldListFind', true],
    ['LooseHeldWeak', false],
    ['LooseHeldCache', false],
    ['LooseHeldIterated', false],
    ['LooseHeldTyped', false],
  ])('reports schema data put into a container typed loosely and read back by a field: %s', (name, reported) => {
    const lines = readFileSync(file('looseHeldErrors.tsx'), 'utf8').split('\n');
    const start = lines.findIndex((text) => text.includes(`function ${name}(`)) + 1;
    const end = lines.findIndex((text, index) => index >= start && text.startsWith('}')) + 1;
    const own = compile('looseHeldErrors.tsx').diagnostics.filter((d) => d.line >= start && d.line <= end);
    expect(own.map((d) => d.code)).toEqual(reported ? ['TACTIQL1001'] : []);
    if (reported)
      expect(own[0]!.message).toMatch(
        /(gives back|hands "\w+") the Todo data put into "\w+" typed .*type what it holds as Todo/,
      );
    if (name === 'LooseHeldIterated' || name === 'LooseHeldTyped') {
      expect(reportedDocuments('looseHeldErrors.tsx')[`looseHeldErrors_${name}Query`]).toMatch(/author[\s\S]*\bname\b/);
    }
  });

  // Each was silent: a generic call inferred any for the data from a parameter typed any beside it (a reducer's state, a
  // callback's), or kept it in a ref typed so, and the query selected only the todo's key.
  it.each([
    ['InferredReducer', 'type-inferred-any', 'Type "state" as Todo'],
    ['InferredReducerInit', 'type-inferred-any', 'Type "current" as Todo, and compute the first state in place'],
    ['InferredActionState', 'type-inferred-any', 'Keep its id instead (todo.id, in what useActionState keeps)'],
    ['InferredHelper', 'type-inferred-any', 'Type "value" as Todo'],
    ['InferredReduce', 'type-inferred-any', 'Type "found" as Todo | null'],
    [
      'InferredRestReducer',
      'type-inferred-any',
      'Declare its first parameter on its own, typed Todo, before "...args"',
    ],
    [
      'InferredHandle',
      'return-read-fields',
      'Return the fields its readers need as a plain object: ({ id: todo.id, <field>: todo.<field> }). Write each field its readers read in place of <field>',
    ],
    [
      'InferredHandleObject',
      'return-read-fields',
      'Put the fields its readers need in place of "todo": { id: todo.id, <field>: todo.<field> }',
    ],
    ['InferredPreactReducer', 'type-inferred-any', 'Type "state" as Todo'],
    ['InferredPreactHandle', 'return-read-fields', 'Return the fields its readers need as a plain object'],
    [
      'InferredReducerImported',
      'type-inferred-any',
      'which types it any because "state" of "reduceImported" is typed any, so the fields read from what comes back cannot be followed back to the query and are not fetched. Type "state" as Todo where "reduceImported" is declared (import type { Todo } from \'../graphql\')',
    ],
  ])(
    'reports schema data a generic call infers any for, or keeps where it is typed any: %s',
    (name, recipe, advice) => {
      const lines = readFileSync(file('inferredAnyErrors.tsx'), 'utf8').split('\n');
      const start = lines.findIndex((text) => text.includes(`function ${name}(`)) + 1;
      const end = lines.findIndex((text, index) => index >= start && text.startsWith('}')) + 1;
      const own = compile('inferredAnyErrors.tsx').diagnostics.filter((d) => d.line >= start && d.line <= end);
      expect(own.map((d) => `${d.code}[${d.recipe}]`)).toEqual([`TACTIQL1160[${recipe}]`]);
      expect(own[0]!.message).toContain(advice);
    },
  );

  it("selects what is read where a generic call infers the data's type, or infers any and gives back none of it", () => {
    const docs = documents('inferredAny.tsx');
    expect(flat(docs.inferredAny_InferredReducerFixedQuery!)).toMatch(/author \{ [^}]*\bname\b/);
    expect(flat(docs.inferredAny_InferredHelperFixedQuery!)).toMatch(/author \{ [^}]*\bname\b/);
    expect(docs.inferredAny_InferredComparedQuery).toMatch(/\btext\b/);
    expect(docs.inferredAny_InferredHandleFieldsQuery).toMatch(/\btext\b[\s\S]*\bdone\b|\bdone\b[\s\S]*\btext\b/);
  });

  it('selects what a function of the project reads of arguments spread into it from a list written out, or a const of one', () => {
    // Each was silent: the spread was not followed, and the query selected only the todo's key.
    expect(compile('spreadIntoProject.tsx').diagnostics.map((d) => `${d.line}:${d.column} ${d.code}`)).toEqual([]);
    const docs = documents('spreadIntoProject.tsx');
    const selects = (name: string) => flat(docs[`spreadIntoProject_${name}Query`]!);
    for (const name of [
      'SpreadNamedList',
      'SpreadInPlace',
      'SpreadTyped',
      'SpreadHook',
      'SpreadMethod',
      'SpreadOptional',
    ])
      expect(selects(name), name).toMatch(/\btext\b/);
    for (const name of ['SpreadTwo', 'SpreadInMap', 'SpreadComponent'])
      expect(selects(name), name).toMatch(/author \{ [^}]*\bname\b/);
    expect(selects('SpreadKey')).toMatch(/\btext\b/);
    expect(selects('SpreadAfterPlain')).toMatch(/\bdone\b/);
  });

  it('reports arguments spread into a function of the project from a list it cannot read as TACTIQL1007, with the call written out', () => {
    const diagnostics = compile('spreadIntoProjectErrors.tsx').diagnostics;
    // (14:17: what a class keeps of its constructor's arguments, said with or without a spread.)
    expect(diagnostics.map((d) => `${d.line}:${d.column} ${d.code}[${d.recipe}]`)).toEqual([
      '14:17 TACTIQL1001[pass-as-parameter]',
      '22:30 TACTIQL1007[arguments-one-by-one]',
      '28:73 TACTIQL1007[arguments-one-by-one]',
      '33:53 TACTIQL1007[name-the-parameters]',
      '38:30 TACTIQL1007[arguments-one-by-one]',
      '50:32 TACTIQL1007[arguments-one-by-one]',
    ]);
    const said = diagnostics.map((d) => d.message).join('\n');
    expect(said).toContain('Pass the arguments one by one: spreadUnread(args[0]) in place of spreadUnread(...args)');
    expect(said).toContain(
      'Declare the parameters one by one in place of "...rest", and hand them on: (todo: Todo) in place of (...rest: [Todo]), and spreadUnread(todo) in place of spreadUnread(...rest)',
    );
    expect(said).toContain(
      'Pass the arguments one by one: new SpreadView(args[0]) in place of new SpreadView(...args)',
    );
  });

  it('says that a field with arguments is called where it was taken out of its object', () => {
    // Was silent where the call gives no schema data (`.length`, a scalar), and TACTIQL1001 about "a function passed in" where it does.
    const at = [...compile('fieldsApart.tsx').diagnostics].sort((a, b) => a.line - b.line);
    expect(at.map((d) => `${d.line}:${d.column} ${d.code}[${d.recipe}]`)).toEqual(
      ['9:14', '15:14', '21:14', '25:23', '30:14', '40:11', '59:14', '59:61', '63:16'].map(
        (at) => `${at} TACTIQL1002[call-on-data]`,
      ),
    );
    const said = (line: number) => compile('fieldsApart.tsx').diagnostics.find((d) => d.line === line)!;
    expect(said(9).message).toContain(
      'Call it on its object: query.todos({ limit: 1 }) (after const query = startQuery()).',
    );
    expect(said(15).message).toContain('Call it on its object: query.todos({ limit: 1 }).');
    expect(said(40).message).toContain('write query.search({ text: <String!> }) where it is read');
    expect(said(40).fix).toBeUndefined();
    expect(said(59).message).toContain('Call the field itself, with its arguments: todo.comments({ first: 2 })');
    expect(said(63).message).toContain('"todo.comments" is data, not a function, so it has no "bind"');
    const docs = Object.fromEntries(
      compile('fieldsApart.tsx').operations.map((operation) => [operation.name, operation.document]),
    );
    expect(flat(docs.fieldsApart_ApartValueQuery!)).toMatch(/todos \{[^}]* text /);
    expect(flat(docs.fieldsApart_ApartOnCopyQuery!)).toMatch(/comments_\w+: comments\(first: 2\)/);
  });

  it('selects what a path names past the members and indexes of an object or list the code made around the data', () => {
    // Each was silent: `get({ row: todo }, 'row.text')` and the rest named no field of the data, so none was selected.
    expect(compile('heldPaths.tsx').diagnostics.map((d) => `${d.line}:${d.column} ${d.code}`)).toEqual([]);
    const docs = documents('heldPaths.tsx');
    const reads: Record<string, RegExp> = {
      PathInBox: /author \{ [^}]*\bname\b/,
      PathInBoxList: /\btext\b/,
      PathInBoxHas: /\btags\b/,
      PathInConstBox: /author \{ [^}]*\bname\b/,
      PathInCastBox: /\btext\b/,
      PathInNestedBox: /\bdone\b/,
      PathAtIndex: /author \{ [^}]*\bname\b/,
      PathAtIndexInBox: /\btext\b/,
      PathInWrapped: /\bdone\b/,
      PathInMethodImport: /author \{ [^}]*\bname\b/,
      PathInEs: /\btext\b/,
      PathAt: /\bdone\b/,
      PathPicked: /\btext\b/,
      PathSortedBoxes: /\btext\b/,
      PathOrderedRows: /author \{ [^}]*\bname\b/,
      PathMappedRows: /\btext\b/,
      PathGroupedRows: /\bdone\b/,
      PathUniqueRows: /\btags\b/,
      PathFoundRow: /\btext\b/,
      PathFilteredRows: /\bdone\b/,
      PathKeyedRows: /author \{ [^}]*\bname\b/,
      PathConstRows: /\btext\b/,
      PathSearchedRows: /author \{ [^}]*\bname\b/,
      PathTableRows: /\btext\b/,
      PathChartRows: /author \{ [^}]*\bname\b/,
      PathChartConstRows: /\bdone\b/,
      PathBracketsInBox: /author \{ [^}]*\bname\b/,
      PathTwoDeepRows: /\btext\b/,
      PathKeyedValues: /author \{ [^}]*\bname\b/,
      PathSearchedNameList: /author \{ [^}]*\bname\b/,
      PathSearchedKeyList: /\btext\b/,
      PathEndsAtData: /author \{ [^}]*\bname\b/,
      PathPickedToData: /\btext\b/,
      PathToAdded: /viewer \{ [^}]*\bname\b/,
      PathToAddedList: /viewer \{ [^}]*\bname\b/,
      PathToAddedSorted: /viewer \{ [^}]*\bname\b/,
      PathToAddedFound: /viewer \{ [^}]*\bname\b/,
    };
    expect(Object.keys(reads).sort()).toEqual([...exported('heldPaths.tsx')].sort());
    for (const [name, read] of Object.entries(reads)) expect(flat(docs[`heldPaths_${name}Query`]!), name).toMatch(read);
  });

  it('selects a path written in a key object where the library takes a path or a function of the item, and says one known only at run time', () => {
    const result = compile('keyObjects.tsx');
    expect(failures(result.diagnostics).map((d) => `${d.line}:${d.column} ${d.code}`)).toEqual([
      '21:54 TACTIQL1013',
      '26:54 TACTIQL1013',
    ]);
    const doc = (name: string) =>
      flat(result.operations.find((operation) => operation.name === `keyObjects_${name}Query`)!.document);
    expect(doc('KeyObjectPath')).toMatch(/author \{ [^}]*\bname\b[^}]*\} [^}]*\btags\b/);
    expect(doc('KeyObjectConst')).toMatch(/\btext\b/);
  });

  it('selects or says each path into each holder the code makes around the data, by every way of writing the path', () => {
    // Rows are holders (an object, one nested, a list of objects, a list with a spread, Object.fromEntries, a Map's
    // values, a tuple, Object.groupBy, Map.groupBy, Object.entries, a const two and three deep, what a function returns, a
    // state, an instance's field, a list of lists, a Map's get, structuredClone, a spread copy, a reducer's result, useMemo, a `let`, a member of a const), columns the paths (a literal, one through an index, brackets, a list of keys, a template, a
    // string known when the program runs). A cell that neither selects the field nor says so is a hole.
    const name = 'heldPathsMatrix.tsx';
    const lines = readFileSync(file(name), 'utf8').split('\n');
    const result = compile(name);
    const documents = Object.fromEntries(
      result.operations.map((operation) => [operation.name, flat(operation.document)]),
    );
    const said = failures(result.diagnostics);
    const outcome = (cell: string) => {
      const start = lines.findIndex((text) => text.startsWith(`export function ${cell}(`)) + 1;
      const end = lines.findIndex((text, index) => index >= start && text.startsWith('}')) + 1;
      if (said.some((diagnostic) => diagnostic.line > start && diagnostic.line <= end)) return 'said';
      const read = /Digits|Brackets/.test(cell) ? /author \{ [^}]*todos \{ [^}]*\btext\b/ : /author \{ [^}]*\bname\b/;
      return read.test(documents[`heldPathsMatrix_${cell}Query`] ?? '') ? 'selects' : 'SILENT';
    };
    const forms = ['Literal', 'Digits', 'Brackets', 'Array', 'Template', 'Runtime', 'Iteratee'];
    const table = (rows: Record<string, string>) =>
      Object.fromEntries(
        Object.entries(rows).flatMap(([holder, cells]) =>
          cells.split(' ').map((cell, index) => [`Held${holder}${forms[index]}`, cell === 's' ? 'selects' : 'said']),
        ),
      );
    // s: selects, d: said; in the order of `forms`.
    const expected = table({
      Box: 's s s s s d s',
      Nested: 's s s s s d s',
      Tuple: 's s s s s d s',
      Rows: 's s s s s d s',
      Spread: 's s s s s d s',
      Entries: 's s s s s d s',
      MapValues: 's s s s s d s',
      GroupBy: 's s s s s d s',
      MapGroupBy: 's s s s s d s',
      ObjectEntries: 's s s s s d s',
      Lists: 's s s s s d s',
      MapGet: 's s s s s d s',
      Clone: 's s s s s d s',
      Copied: 's s s s s d s',
      Reduced: 's s s s s d s',
      Member: 's s s s s d s',
      // (A `let` the code sets again: what it holds where the call reads it is not followed, said with the path read in place.)
      Let: 'd d d d d d d',
      // (Five keys or more in a list: lodash's get takes them as any, said so.)
      TwoDeep: 's s s d s d s',
      ThreeDeep: 's s s d s d s',
      Returned: 's s s d s d s',
      Memo: 's s s d s d s',
      // (What useState and a class's constructor are given is said where it is given.)
      State: 'd d d d d d d',
      Instance: 'd d d d d d d',
    });
    expect(Object.keys(expected).sort()).toEqual([...exported(name)].sort());
    expect(Object.fromEntries(Object.keys(expected).map((cell) => [cell, outcome(cell)]))).toEqual(expected);
  });

  it('reports a function a library made from a path or a pattern, wherever it is held, where it is called with schema data', () => {
    // Each was silent (the query selected only `id`) but MadeAsProp, whose component calls it.
    const diagnostics = compile('madeIterateesErrors.tsx').diagnostics;
    expect(diagnostics.map((d) => `${d.line}:${d.column} ${d.code}[${d.recipe}]`)).toEqual([
      ...[
        '14:50',
        '19:50',
        '24:47',
        '28:50',
        '32:47',
        '37:47',
        '42:47',
        '47:50',
        '52:50',
        '57:50',
        '62:53',
        '67:51',
        '72:26',
        '76:48',
        '81:47',
        '86:50',
        '90:53',
        '94:15',
      ].map((at) => `${at} TACTIQL1055[write-the-function]`),
      '103:16 TACTIQL1055[pass-function-written]',
    ]);
    expect(diagnostics.find((d) => d.line === 19)!.message).toContain(
      'Write the function here, reading the fields it needs by name: `(item) => item.<field>`. Write each field it reads in place of <field>',
    );
    expect(diagnostics.find((d) => d.line === 72)!.message).toContain(
      'hand it the data in the same call: fp.filter((item: Todo) => item.<field>, startQuery().todos({ limit: 2 })).',
    );
  });

  it('selects what a function a library made says by its type that it reads, held in a const', () => {
    expect(compile('madeIteratees.tsx').diagnostics).toEqual([]);
    expect(flat(documents('madeIteratees.tsx').madeIteratees_MadeKeyHeldQuery!)).toMatch(/\btext\b/);
  });

  it('reports schema data read by name through an index signature of any as TACTIQL1013 alone, not TACTIQL1160 too', () => {
    const lines = readFileSync(file('anyInsideErrors.ts'), 'utf8').split('\n');
    const start = lines.findIndex((text) => text.includes('function IndexArgument(')) + 1;
    const end = lines.findIndex((text, index) => index >= start && text.startsWith('}')) + 1;
    expect(
      compile('anyInsideErrors.ts')
        .diagnostics.filter((d) => d.line > start && d.line <= end)
        .map((d) => d.code),
    ).toEqual(['TACTIQL1013']);
  });

  it('says of schema data handed to a JSX element what a call of its component says: a tag typed any it cannot see into, a prop its props do not have', () => {
    // Each was silent (the query selects only \`id\`), the call with the prop its parameter does not have a warning.
    expect(compile('untypedTags.tsx').diagnostics.map((d) => `${d.line}:${d.column} ${d.code}[${d.recipe}]`)).toEqual([
      '16:11 TACTIQL1160[type-component]',
      '21:11 TACTIQL1160[type-component]',
      '26:11 TACTIQL1160[type-component]',
      '31:11 TACTIQL1160[type-component]',
      '36:11 TACTIQL1160[type-component]',
      '83:11 TACTIQL1160[type-component]',
      '52:28 TACTIQL1160[declare-prop]',
      '58:31 TACTIQL1160[declare-prop]',
      '64:20 TACTIQL1160[declare-prop]',
    ]);
    const why = compile('untypedTags.tsx').diagnostics.map((d) => d.message);
    expect(why[0]).toMatch(
      /^"Nowhere" is typed any here \(the module '\.\/untypedTagsNowhere' it is imported from does not resolve\) and is given schema data, "todo"/,
    );
    expect(why[3]).toMatch(/\(the module 'qa-untyped-tags' is declared without types\)/);
    expect(why[4]).toMatch(/\(the module '\.\/untypedTagsRow' has no export "NoExport"\)/);
    expect(why[6]).toMatch(/^"todo" is handed to <Narrow>, whose props have no "todo"/);
    expect(why[7]).toMatch(/^"todo" is handed to narrow\(\), whose parameter has no "todo"/);
    // An export that is there, whose value the checker types any: not "has no export", which sends the reader elsewhere.
    expect(why[5]).toMatch(/\(what the module '\.\/untypedTagsRow' exports as "AnyRow" is typed any\)/);
    // A component followed though it is typed any, and one typed as it is used: their reads, and nothing said.
    const docs = reportedDocuments('untypedTags.tsx');
    expect(docs.untypedTags_FollowedAnyConstQuery).toMatch(/\btext\b/);
    expect(docs.untypedTags_TypedTagQuery).toMatch(/\bdone\b/);
  });

  it('links reads through the implementation of a getter with a written function type', async () => {
    expect(compile('typedGetters.ts').diagnostics).toEqual([]);
    expect((await run('typedGetters.ts', 'Typed')).value).toBe('todo 1');
    expect((await run('typedGetters.ts', 'Compared')).value).toBe(true);
    expect((await run('typedGetters.ts', 'Loose')).value).toBe('todo 1');
    expect((await run('typedGetters.ts', 'Alias')).value).toBe('todo 1');
  });

  it(
    'checks a getter handed to a callback after an edit changes what its imported body returns as unknown',
    () => {
      const name = 'importedGetters.ts';
      const owner = file('getterSource.ts');
      const readers = file('getterReaders.ts');
      const original = readFileSync(owner, 'utf8');
      const body = readFileSync(readers, 'utf8');
      const compiler = compilerOf(name);
      const problems = () => failures(compiler.check([file(name)]).diagnostics);
      expect(problems()).toEqual([]);
      try {
        compiler.update({ overlay: { [owner]: original.replace('{ text: todo.text }', 'todo') } });
        expect(problems()).toMatchObject([
          { file: file(name), code: 'TACTIQL1160', recipe: 'return-read-fields' },
          { file: file(name), code: 'TACTIQL1160', recipe: 'return-read-fields' },
          { file: file(name), code: 'TACTIQL1160', message: expect.stringContaining('"after"') },
          // The second instance holds a plain load and the imported query in reload.
          ...[42, 44, 45, 54].map((line) => ({
            file: file(name),
            line,
            code: 'TACTIQL1056',
            recipe: 'return-from-parameters',
          })),
          // The copies, cycle, defaults and built-ins carry the getter. The preview,
          // the array length and the promise handlers that ignore the row read no fields.
          // A getter forwarded into a property typed any (70, 78 and 98) is said there too, as one handed over as any is.
          ...(
            [
              ...[2, 7, 16, 20, 29, 34, 40, 50, 50].map((line) => [line, 'TACTIQL1056']),
              [70, 'TACTIQL1160', 'remove-any'],
              [78, 'TACTIQL1160', 'remove-any'],
              ...[79, 83, 84, 85, 86, 87, 88, 89, 90].map((line) => [line, 'TACTIQL1056']),
              [98, 'TACTIQL1160', 'remove-any'],
              ...[100, 101, 102, 103, 104, 105].map((line) => [line, 'TACTIQL1056']),
              [116, 'TACTIQL1160'],
            ] as [number, string, string?][]
          ).map(([line, code, recipe]) => ({
            file: readers,
            line,
            code,
            recipe: recipe ?? (code === 'TACTIQL1056' ? 'return-from-parameters' : 'return-read-fields'),
          })),
        ]);
        expect(failures(compile(name).diagnostics)).toEqual(problems());
        // Reassigning the field changes the source of the read without changing the class type.
        compiler.update({ overlay: { [readers]: body.replace('this.reload = reload;', 'this.reload = load;') } });
        expect(
          problems()
            .filter((d) => d.file === file(name) && d.code === 'TACTIQL1056')
            .map((d) => d.line),
        ).toEqual([42, 45, 54]);
        // Only the member read as any matters. Changing which one holds the
        // original object keeps the getter's type and all caller text the same.
        compiler.update({
          overlay: {
            [readers]: body,
            [owner]: original.replace(
              'shown: { text: todo.text }, other: todo',
              'shown: todo, other: { text: todo.text }',
            ),
          },
        });
        expect(problems()).toMatchObject([
          { code: 'TACTIQL1160', message: expect.stringContaining('load().shown') },
          { file: readers, line: 11, code: 'TACTIQL1056', recipe: 'return-from-parameters' },
        ]);
      } finally {
        compiler.update({ overlay: { [owner]: original, [readers]: body } });
      }
      expect(problems()).toEqual([]);
      expect(failures(compile(name).diagnostics)).toEqual([]);
    },
    compileLimit(1),
  );

  it('explains which use of an unknown getter result or stored value loses the fields', () => {
    const diagnostics = [...compile('opaqueGetters.ts').diagnostics].sort((a, b) => a.line - b.line);
    expect(diagnostics.map((d) => [d.line, d.code, d.recipe])).toEqual([
      [6, 'TACTIQL1351', 'name-the-fields'],
      [12, 'TACTIQL1007', 'type-with-fields'],
      [18, 'TACTIQL1007', 'type-with-fields'],
      [28, 'TACTIQL1001', 'drop-the-cast'],
      [29, 'TACTIQL1001', 'drop-the-cast'],
      [30, 'TACTIQL1001', 'drop-the-cast'],
    ]);
  });

  it('reports callback results that pass through unknown on their way to any', () => {
    const problems = compile('getterUnknown.ts').diagnostics;
    expect(problems.map((d) => [d.line, d.code, d.recipe])).toEqual([
      ...[14, 15, 16, 17, 18, 19, 38, 39].map((line) => [line, 'TACTIQL1160', 'return-read-fields']),
      ...[40, 41].map((line) => [line, 'TACTIQL1160', 'type-parameter']),
      [55, 'TACTIQL1160', 'remove-any'],
    ]);
    expect(reportedDocuments('getterUnknown.ts').getterUnknown_ScalarQuery).toMatch(/\btext\b/);
  });

  it('follows data one step deeper: nested boxes, generic helpers, concatenation, and containers filled through aliases, fields, indexes and hooks', async () => {
    const table: [string, unknown][] = [
      ['EntriesNested', ['atodo 1']],
      ['ValuesNested', ['todo 1']],
      ['FromEntriesNested', 'todo 1'],
      ['CloneNested', 'todo 1'],
      ['CloneOfHelper', ['user 1', 'todo 1']],
      [
        'MapOfBoxes',
        [
          ['todo 1', 'todo 2', 'todo 3', 'false', 'true', 'false', '1', '2', '3'],
          ['user 1', 'user 2', 'user 3'],
        ],
      ],
      [
        'GroupByBoxes',
        [
          [false, ['todo 1', 'todo 3']],
          [true, ['todo 2']],
        ],
      ],
      ['IndexHelper', 'todo 1'],
      ['UniqHelper', ['user 1', 'user 2', 'user 3']],
      ['GroupHelper', ['todo 2']],
      ['ReduceConcat', ['user 1', 'user 2', 'user 3']],
      ['ConcatAssigned', ['todo 1', 'todo 2', 'todo 3', 'todo 2']],
      ['FilledBoxes', ['todo 1', 'todo 2', 'todo 3']],
      ['FilledMapOfLists', ['todo 1', 'todo 3', 'todo 2']],
      ['FilledRest', ['todo 1', [true, false]]],
      ['FilledFields', ['todo 1', 'todo 3']],
      ['FilledByHook', [['todo 1', 'todo 3'], '2', 2]],
      ['FilledByIndex', ['todo 1', 'todo 2', 'todo 3']],
      ['FilledAlias', ['todo 1']],
      ['KeyedBySchemaData', ['user 1todo 1', 'user 2todo 2', 'user 3todo 3']],
      ['FilledRecord', [['todo 1', 'todo 2', 'todo 3'], true]],
      ['FilledWeakMap', 'user 1'],
    ];
    expect(table.map(([fn]) => fn).sort()).toEqual(exported('deeperFlows.ts').sort());
    for (const [fn, value] of table) expect([fn, (await run('deeperFlows.ts', fn)).value]).toEqual([fn, value]);
    // Handed to a project function, before or after it is filled, each container may hold other data: every read says where it went.
    const handed = failures(compile('deeperFlowErrors.ts').diagnostics);
    expect(handed.map((diagnostic) => diagnostic.code)).toEqual(Array(handed.length).fill('TACTIQL1001'));
    const source = readFileSync(file('deeperFlowErrors.ts'), 'utf8').split('\n');
    const caught = new Set(
      handed.map((diagnostic) =>
        source
          .slice(0, diagnostic.line)
          .reverse()
          .find((line) => line.startsWith('export function')),
      ),
    );
    expect(caught.size).toBe(exported('deeperFlowErrors.ts').length);
    for (const diagnostic of handed) {
      expect(diagnostic.message).toMatch(
        /is filled at line \d+, and handed on at line \d+ \("(fill|fillMap|fillRecord)\(|is filled by "(fill|fillMap|fillRecord)" at line \d+ with/,
      );
    }
  });

  it('follows the grouping idioms: a Map or record of lists filled in a loop, the lists of an object a hook fills, a reduce into a record', async () => {
    const table: [string, unknown][] = [
      ['MapSpreadForOf', ['todo 1', 'todo 2', 'todo 3']],
      ['MapSpreadKeyTwice', ['todo 1', 'todo 3', 'todo 2']],
      ['MapSpreadGet', [true]],
      [
        'MapSpreadArrayFrom',
        [
          ['u1', ['1']],
          ['u2', ['2']],
          ['u3', ['3']],
        ],
      ],
      ['RecordNullishAssign', ['todo 1', 'todo 2', 'todo 3']],
      [
        'RecordNullishAssignValues',
        [
          ['u1', [false]],
          ['u2', [true]],
          ['u3', [false]],
        ],
      ],
      ['RecordIfMissing', [['1', '3'], ['2']]],
      ['RecordSpread', [['todo 1', 'todo 3'], ['todo 2']]],
      ['RecordGetOrAssign', [['todo 1'], ['todo 2'], ['todo 3']]],
      [
        'MapGetOrSet',
        [
          ['u1', ['todo 1']],
          ['u2', ['todo 2']],
          ['u3', ['todo 3']],
        ],
      ],
      ['MapHasThenGet', [['todo 1', 'todo 3'], ['todo 2']]],
      ['ReduceIntoRecord', 'todo 2'],
      ['SplitByHook', [['todo 1', 'todo 3'], ['user 2']]],
      ['SplitByHookNamed', [['todo 1', 'todo 3'], ['user 2']]],
      ['SplitByHookTyped', [['todo 1', 'todo 3'], ['user 2']]],
    ];
    expect(table.map(([fn]) => fn).sort()).toEqual(exported('grouping.ts').sort());
    expect(compile('grouping.ts').diagnostics).toEqual([]);
    const results: [string, unknown][] = [];
    for (const [fn] of table) results.push([fn, (await run('grouping.ts', fn, 'u2')).value]);
    expect(results).toEqual(table);
  });

  it('follows lists taken out of a Map or record and filled: by iteration, values(), forEach, Object.values, entries, a helper of the module, a Map of Maps', async () => {
    const both = [
      ['todo 1', 'todo 3'],
      ['todo 2', 'todo 3'],
    ];
    const one = [['todo 1', 'todo 3'], ['todo 2']];
    const table: [string, unknown][] = [
      ['ValuesForOf', both],
      ['MapForEach', both],
      ['GetThenTest', one],
      ['RecordValuesForEach', both],
      ['EntriesForOf', both],
      ['RecordEntriesForOf', both],
      ['FilledByHelper', one],
      ['MapOfMaps', [['todo 1', 'todo 3', 'todo 3'], ['todo 2']]],
      ['MapOfMapsByGet', [['todo 3']]],
    ];
    expect(table.map(([fn]) => fn).sort()).toEqual(exported('takenOut.ts').sort());
    expect(compile('takenOut.ts').diagnostics).toEqual([]);
    const results: [string, unknown][] = [];
    for (const [fn] of table) results.push([fn, (await run('takenOut.ts', fn)).value]);
    expect(results).toEqual(table);
    // What is not followed (a function named where the lists are handed out, a helper that puts in what it is not given, a
    // helper of another module): the error names it and what to write, and each advice taken compiles and runs (groupingFine.ts).
    expect(
      compile('groupingErrors.ts').diagnostics.map((diagnostic) => [
        `${diagnostic.line}:${diagnostic.column} ${diagnostic.code}`,
        diagnostic.message,
      ]),
    ).toEqual([
      [
        '14:47 TACTIQL1001',
        expect.stringContaining(
          '"m" is handed on at line 13 ("m.forEach(fill);"), where code may put schema data into it that the compiler does not follow. ' +
            '"fill" is given its lists, and what it puts into them is not followed: write the function there, m.forEach((list) => list.push(todo)), ' +
            'or call it with each list and what to put in, fill(list, todo), when it is a function of this module that puts in only what it is given.',
        ),
      ],
      [
        '25:50 TACTIQL1001',
        expect.stringContaining(
          '"rec" is filled by "addOwn" at line 18 with "startQuery().todo({ id: \'3\' })!", which "addOwn" is not given as an argument, ' +
            'so the compiler cannot tell what it is. Give "addOwn" what it puts in (addOwn(rec, todo), putting in todo as it is), or fill "rec" where it is read.',
        ),
      ],
      [
        '32:47 TACTIQL1001',
        expect.stringContaining(
          `"m" is filled by "fillAll" at groupingHelpers.ts:4:44 with "startQuery().todo({ id: '3' })!", which "fillAll" is not given as an argument, ` +
            'so the compiler cannot tell what it is. Give "fillAll" what it puts in (fillAll(m, todo), putting in todo as it is), or fill "m" where it is read.',
        ),
      ],
      ['31:11 TACTIQL1001', expect.stringContaining('"m" is filled by "fillAll" at groupingHelpers.ts:4:44')],
    ]);
    const fine: [string, unknown][] = [
      ['CallbackWrittenThere', ['todo 3']],
      ['CallbackCallsFill', ['todo 3']],
      ['HelperGiven', [['todo 1'], ['todo 2'], ['todo 3']]],
      ['FilledWhereRead', one],
      ['FilledInThisModule', both],
    ];
    expect(fine.map(([fn]) => fn).sort()).toEqual(exported('groupingFine.ts').sort());
    expect(compile('groupingFine.ts').diagnostics).toEqual([]);
    const ran: [string, unknown][] = [];
    for (const [fn] of fine) ran.push([fn, (await run('groupingFine.ts', fn)).value]);
    expect(ran).toEqual(fine);
  });

  it('follows props typed by a union of objects that each hold the same schema field, and says where a member holds other data', async () => {
    // Was (Saleor): TACTIQL1007 at each element and TACTIQL1001 at each read. Each component reads in some members only, and
    // a field its fragment lacked would throw here.
    const values: Record<string, unknown> = {};
    for (const fn of exported('propUnions.tsx'))
      values[fn] = (await runProgram('propUnions.tsx', 'propUnions.tsx', fn)).value;
    expect(values).toEqual({
      PuPlain: ['todo 1', 'todo 2'],
      PuKind: ['1user 1', '1user 2'],
      PuRenamed: [
        ['false', 'todo 1'],
        ['true', 'todo 2'],
      ],
      PuOtherType: [['todo 1', 'user 1']],
      PuAbsent: ['todo 1false', 'todo 2true'],
      PuMixed: [
        ['todo 1', 'bopen', 'auser 1', 'falsetodo 1'],
        ['todo 2', 'bdone', 'auser 2', 'truetodo 2'],
      ],
      PuElsewhere: [
        'todo 1todo 2',
        [
          ['-todo 1', 'user 1'],
          ['-todo 2', 'user 2'],
        ],
      ],
    });
    // any, object, a type of the project's own, a record in one member; two types no GraphQL type covers.
    const said = failures(compile('propUnionsErrors.tsx').diagnostics);
    expect(
      said.map((diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code}[${diagnostic.recipe}]`),
    ).toEqual([
      '9:60 TACTIQL1001[type-each-member]',
      '18:35 TACTIQL1001[pass-as-parameter]',
      '22:60 TACTIQL1001[type-each-member]',
      '26:68 TACTIQL1001[type-each-member]',
      '38:26 TACTIQL1008[split-parameter]',
      '39:35 TACTIQL1001[type-each-member]',
      '7:28 TACTIQL1160[type-parameter]',
      '30:25 TACTIQL1007[type-each-member]',
      '42:83 TACTIQL1007[type-each-member]',
      '32:25 TACTIQL1013[read-by-name]',
    ]);
    expect(said.find((diagnostic) => diagnostic.line === 9)!.message).toContain(
      '"todo" is typed any in a member of the union PueAnyProps',
    );
    expect(said.find((diagnostic) => diagnostic.line === 38)!.message).toContain(
      'Give it a name of its own in each member',
    );
  });

  it('reads an object the code writes of plain values and annotates with a schema type as its own, and says where it may hold data', async () => {
    // Was (Saleor): TACTIQL1001 at each read of it, nothing to fetch.
    const values: Record<string, unknown> = {};
    for (const fn of exported('ownObjects.tsx'))
      values[fn] = (await runProgram('ownObjects.tsx', 'ownObjects.tsx', fn)).value;
    expect(values).toEqual({ OoInline: 'cfalseuser 0', OoMade: 'c3d1user 0' });
    const said = failures(compile('ownObjectsErrors.tsx').diagnostics);
    expect(
      said.map((diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code}[${diagnostic.recipe}]`),
    ).toEqual([
      '7:14 TACTIQL1001[drop-the-annotation]',
      '12:14 TACTIQL1001[drop-the-annotation]',
      '20:21 TACTIQL1001[drop-the-annotation]',
      '25:14 TACTIQL1001[drop-the-annotation]',
      '11:24 TACTIQL1007[copy-into-new]',
    ]);
    expect(said[2]!.message).toContain(
      '"start" is an object this code writes, annotated as PageInfo, but it is handed on at ownObjectsErrors.tsx:19:11',
    );
  });

  it('follows a reduce whose seed is Array<Todo>() or new Array<Todo>(), as [] as Todo[]', async () => {
    // Was (Saleor): TACTIQL1001 at the seed.
    expect((await run('emptyListSeeds.ts', 'SeedsCalled')).value).toEqual(['todo 1', 'todo 2']);
    expect((await run('emptyListSeeds.ts', 'SeedsMade')).value).toEqual(['user 2', 'user 1']);
  });
}
