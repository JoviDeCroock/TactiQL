/** Data handed to library functions: what they name by a string, a path or a callback, and what is refused. Run by `soundness.test.ts`. */
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { file } from './projects.ts';
import type { Suite } from './suite.ts';

export function libraries(suite: Suite): void {
  const { compile, documents, errors, exported, failures, flat, reportedDocuments } = suite;

  it('refuses schema data handed to a callee it cannot see into through .call(), .apply(), Reflect.apply() or as a copy (QA13 #9)', () => {
    // Was (72b29a08): silent for Reflected, Called, Applied, ReflectedAny, Spread and Rest (and Held reported only at `todo`):
    // the callee's reads were not fetched. One error per function; QA13's controls (Member to AnyCall) as before.
    const byLine = (a: string, b: string) => Number(a.split(':')[0]) - Number(b.split(':')[0]);
    expect(errors('opaqueHandoffErrors.ts').sort(byLine)).toEqual([
      '8:50 TACTIQL1007',
      '13:40 TACTIQL1007',
      '18:41 TACTIQL1007',
      '23:20 TACTIQL1160',
      '28:29 TACTIQL1007',
      '34:24 TACTIQL1007',
      '39:37 TACTIQL1007',
      '44:34 TACTIQL1007',
      '49:34 TACTIQL1007',
      '54:37 TACTIQL1007',
      '59:33 TACTIQL1007',
      '65:29 TACTIQL1160',
      '70:29 TACTIQL1007',
      '75:20 TACTIQL1160',
    ]);
    expect(exported('opaqueHandoffErrors.ts')).toHaveLength(14);
  });

  it('refuses schema data handed whole to a function that reads or lists every field (QA13 #10)', () => {
    // Was (66fe9fc7): each compiled, the query selecting `id` only, so the string, keys or response held whatever other code
    // happened to read. Now TACTIQL1351 asks for the fields by name, in the literal that holds the data where one does.
    const byLine = (a: string, b: string) => Number(a.split(':')[0]) - Number(b.split(':')[0]);
    expect(errors('wholeReadErrors.ts').sort(byLine)).toEqual(
      ['7:35', '12:32', '17:35', '23:21', '29:25', '35:34', '40:32', '45:35', '50:35', '56:35'].map(
        (at) => `${at} TACTIQL1351`,
      ),
    );
    expect(exported('wholeReadErrors.ts')).toHaveLength(10);
    // The global JSON is the global's under a project's augmentation (AugmentedGlobal), and a package's JSON is not it:
    // its stringify is a library typed to read any field, TACTIQL1352 (was nothing before the library rule).
    expect(errors('wholeReadImported.ts')).toEqual(['7:35 TACTIQL1352']);
    const said = (line: number) =>
      compile('wholeReadErrors.ts').diagnostics.find((diagnostic) => diagnostic.line === line)!.message;
    expect(said(29)).toContain(
      'Name the fields: Object.assign(target, { <field>: todo.<field> }). Write each field the code reads in place of <field>',
    );
    expect(said(45)).toContain('"{ item: todo }" holds Todo data handed whole to JSON.stringify()');
    expect(said(45)).toContain('JSON.stringify({ item: { <field>: todo.<field> } })');
    // A copy (structuredClone(), Object.assign() into an object made there) is followed where it is read, and so are the
    // values of a literal listed; console.log(), an interpolation, named fields and a local JSON stay quiet.
    expect(errors('wholeReadQuiet.ts')).toEqual([]);
    const document = (name: string) =>
      compile('wholeReadQuiet.ts').operations.find((operation) => operation.name === `wholeReadQuiet_${name}Query`)
        ?.document;
    expect([document('Assigned'), document('Cloned')]).toEqual([
      expect.stringContaining('text'),
      expect.stringContaining('text'),
    ]);
    expect(document('ValuesOfBox')).toContain('done');
    // A list's own keys are its indices: Object.values(), Object.entries() and for...in of a list hand out its items,
    // whose reads are followed (was TACTIQL1351, twice, in the review's fill4_C).
    expect(document('ValuesOfList')).toMatch(/\bdone\s+text\b/);
  });

  it('selects the fields a library names by a string of its type parameter, and refuses data where it may read any (owner #2)', () => {
    // Was (867fe39c): each compiled clean and selected `id` only: a declared parameter typed with a type parameter, `any`,
    // `unknown`, `object` or `{}` was taken to read nothing, so `sortBy(todos, 'text')`, an `accessorKey` and a chart's
    // `data: any[]` read fields that were never fetched.
    const docs = documents('libraryKeys.ts');
    const fields = (name: string) =>
      new Set(
        docs[`libraryKeys_${name}Query`]!.replace(/^query \w+|__typename|todos?\([^)]*\)|todos?_\w+/g, '').match(
          /\b[a-z]\w*\b/g,
        ),
      );
    expect(
      Object.fromEntries(
        exported('libraryKeys.ts').map((name) => [name, [...fields(name)].filter((field) => field !== 'id').sort()]),
      ),
    ).toEqual({
      Sorted: ['text'],
      SortedByCallback: ['done'],
      Ordered: ['done', 'text'],
      Matched: ['done', 'text'],
      Grouped: ['done'],
      Got: ['author', 'done', 'name'],
      SortedByUnion: ['done', 'text'],
      Table: ['text'],
    });
    // A key known only at run time (a parameter, columns handed in), and data handed where a library's type lets it
    // read any field. Columns of another module are followed (TableImported selects done); TACTIQL1055 there is
    // `registryHandedOut`'s, for the functions an item of another module's list may hold.
    expect(errors('libraryKeysErrors.ts')).toEqual(
      // Columns handed in, and columns some code adds to, are read by type: their accessorKey and the functions TanStack
      // calls with the rows (cell, ...) are not seen, said in one TACTIQL1352 (was TACTIQL1013, for the keys alone); TACTIQL1001
      // says the list is filled where it is handed on.
      [
        '11:24 TACTIQL1013',
        '16:9 TACTIQL1352',
        '21:17 TACTIQL1352',
        '27:11 TACTIQL1352',
        '34:51 TACTIQL1352',
        '42:60 TACTIQL1055',
        '50:9 TACTIQL1352',
        '62:60 TACTIQL1352',
        '62:60 TACTIQL1001',
      ],
    );
    expect(exported('libraryKeysErrors.ts')).toHaveLength(9);
    expect(
      compile('libraryKeysErrors.ts').operations.find(
        (operation) => operation.name === 'libraryKeysErrors_TableImportedQuery',
      )!.document,
    ).toMatch(/\bdone\b/);
    expect(errors('libraryAnyErrors.tsx')).toEqual(['8:26 TACTIQL1352']);
    const chart = compile('libraryAnyErrors.tsx');
    expect(chart.diagnostics[0]!.message).toContain(
      'Hand it the fields it needs as plain rows: [...todos].map((todo) => ({ text: todo.text })).',
    );
    expect(
      chart.operations.find((operation) => operation.name === 'libraryAnyErrors_ChartAdvisedQuery')!.document,
    ).toContain('text');
    // The language's built-ins that only compare, keep or convert a reference, console.log and React's hooks: quiet.
    expect(compile('libraryQuiet.ts').diagnostics).toEqual([]);
  });

  it('says that an entry imported from a module that does not resolve compiles nothing (TACTIQL1353)', () => {
    // Was nothing: the call is not the generated startQuery(), so the module had no query and no diagnostic.
    expect(errors('unresolvedGenerated.ts')).toEqual(['4:28 TACTIQL1353']);
    expect(compile('unresolvedGenerated.ts').diagnostics[0]!.message).toContain(
      'Import it from the generated schema module, "../graphql" from here',
    );
  });

  it('says of union or interface data handed to code out of sight which types it can be, and follows the two ways out it gives', () => {
    // Was: "the Todo data" (the union's first type) and "the Comment data" (the interface's), each with a Pick of that one
    // type as the fix, which the data is not.
    expect(
      compile('unionMembers.tsx').diagnostics.map((d) => `${d.line}:${d.column} ${d.code}[${d.recipe}] ${d.message}`),
    ).toEqual([
      '9:38 TACTIQL1007[type-each-type] Cannot see what reads the SearchResult data passed as "result": "keep" is declared without a body the compiler can see. ' +
        'SearchResult can be any of Todo, User: pass it to a component or function defined in this project, or type the parameter with the fields it reads ' +
        "of each, like Pick<Todo, '<field>'> | Pick<User, '<field>'> with each field it reads in place of <field>, or narrow it by __typename where it is " +
        'passed and type the parameter with the ' +
        'fields it reads of that type.',
      expect.stringMatching(
        /^15:44 TACTIQL1007\[type-each-type\] Cannot see what reads the Node data passed as "node": .*Node can be any of Comment, Todo, User: .*like Pick<Comment, '<field>'> \| Pick<Todo, '<field>'> \| Pick<User, '<field>'> with each field it reads in place of <field>,/,
      ),
    ]);
    const documents = reportedDocuments('unionMembers.tsx');
    expect(flat(documents.unionMembers_PickedQuery!)).toMatch(
      /search\(text: "b"\) \{ __typename \.\.\. on Todo \{ __typename text \} \.\.\. on User \{ __typename name \} \}/,
    );
    expect(flat(documents.unionMembers_NarrowedQuery!)).toMatch(
      /search\(text: "c"\) \{ __typename \.\.\. on Todo \{ __typename text \} \}/,
    );
  });
  it('follows a key function in a list in an options object, says a deep copy of the values once, and offers only fixes that apply', () => {
    // Was: TACTIQL1001 at the key function's parameter; TACTIQL1016 and TACTIQL1017 beside the TACTIQL1352 for the defaults.
    expect(errors('packageTexts.tsx')).toEqual(['14:53 TACTIQL1352']);
    expect(flat(reportedDocuments('packageTexts.tsx').packageTexts_MatchesQuery!)).toMatch(
      /author \{ __typename name \}/,
    );
    // A package element with no place that names a field: the fix is plain rows, not fields written out.
    const bare = compile('optionGroups.tsx').diagnostics.find((diagnostic) => diagnostic.line === 13)!;
    expect(bare.message).not.toContain('Name the fields written out');
    expect(bare.message).toContain('Hand it plain rows of the fields it shows: todos.map((todo) => ({');
  });

  it('selects what lodash names of schema data on its published types, by the shape of its declarations, and a record of it is not data (Vendure trial, Dec 12)', () => {
    // Was (the trial on @types/lodash 4.17 and @types/lodash-es 4.17): `sumBy`, `maxBy`, `uniqBy`, `_(xs).sortBy(...)` and
    // `chain(xs)` selected nothing for the key they name, `filter(xs, shape)` with a shape not written in place neither,
    // `iteratee('text')` was taken to read nothing, and `Object.keys(keyBy(xs, 'text'))` and the entries of a `groupBy` were
    // TACTIQL1351 (a record whose values are the data was taken for the data).
    const fields = (file: string, prefix: string) => {
      const docs = documents(file);
      return Object.fromEntries(
        exported(file).map((name) => [
          name,
          [
            ...new Set(
              docs[`${prefix}_${name}Query`]!.replace(
                /^query \w+|__typename|todos?\([^)]*\)|todos?_\w+|fragment \w+ on \w+|\.\.\.\s*\w+/g,
                '',
              ).match(/\b[a-z]\w*\b/g),
            ),
          ]
            .filter((field) => field !== 'id' && field !== 'on')
            .sort(),
        ]),
      );
    };
    expect(errors('lodashForms.ts')).toEqual([]);
    expect(fields('lodashForms.ts', 'lodashForms')).toEqual({
      SortBy: ['text'],
      OrderBy: ['done'],
      UniqBy: ['text'],
      MapKey: ['text'],
      GetPath: ['author', 'name'],
      PickStringified: ['done'],
      SumBy: ['done'],
      MaxBy: ['text'],
      FilterShape: ['done'],
      FindPair: ['text'],
      KeyByKeys: ['text'],
      Predicates: ['done', 'text'],
      ByKey: ['done', 'text'],
      Paths: ['author', 'done', 'name', 'text'],
      Wrapped: ['text'],
      Chained: ['done'],
      GroupedEntries: ['done', 'text'],
      PickChecked: ['done'],
    });
    expect(errors('lodashEsForms.tsx')).toEqual([]);
    expect(fields('lodashEsForms.tsx', 'lodashEsForms')).toEqual({
      SortBy: ['text'],
      OrderBy: ['done'],
      KeyByKeys: ['text'],
      Grouped: ['author', 'name', 'text'],
      Counted: ['done'],
      Parted: ['done', 'text'],
      KeyedValues: ['tags', 'text'],
      ObjectGroupBy: ['done', 'text'],
      MapGroupBy: ['done', 'text'],
      Reduced: ['done', 'text'],
    });
    // A key not known until run time (TACTIQL1013), an iteratee another call makes (TACTIQL1055), a parameter that admits any
    // key (TACTIQL1352), and what `omit` leaves, or a `pick` of data that may be null (typed as an omit's result), handed to
    // JSON.stringify (TACTIQL1351).
    expect(errors('lodashFormsErrors.ts')).toEqual([
      '6:51 TACTIQL1013',
      '11:51 TACTIQL1055',
      '15:48 TACTIQL1055',
      '19:51 TACTIQL1055',
      '24:18 TACTIQL1352',
      '28:20 TACTIQL1352',
      '32:24 TACTIQL1352',
      '38:25 TACTIQL1351',
      '42:25 TACTIQL1351',
      '48:25 TACTIQL1351',
    ]);
    expect(exported('lodashFormsErrors.ts')).toHaveLength(10);
    // A pick of data that may be null held in a name: the help says to check it first (as PickChecked does).
    expect(compile('lodashFormsErrors.ts').diagnostics.find((diagnostic) => diagnostic.line === 48)!.message).toContain(
      '"todo" may be null, and pick() of data that may be null is typed with every field of it. Check it first, and what it gives has only the fields it names: todo && JSON.stringify(pick(todo, [\'done\'])).',
    );
    // What omit leaves: the fix names fields it has (not `text`).
    expect(
      compile('lodashFormsErrors.ts').diagnostics.find((diagnostic) => diagnostic.line === 38)!.message,
    ).not.toMatch(/\.text\b/);
    // lodash/fp's curried forms: the call that makes the function names the keys, and the alias it returns passes its
    // type parameter on to the data's (`LodashSortBy1x1<T>`). Made where the data is not (another module) or composed
    // (`flow`, `compose`): TACTIQL1013, naming the function or the keys and the forms that hand keys and data to one call.
    expect(errors('lodashFp.ts')).toEqual([]);
    expect(fields('lodashFp.ts', 'lodashFp')).toEqual({
      Curried: ['text'],
      BothAtOnce: ['done'],
      Held: ['text'],
      Filtered: ['done'],
      Mapped: ['text'],
    });
    expect(errors('lodashFpErrors.ts')).toEqual([
      '7:74 TACTIQL1001',
      '7:84 TACTIQL1013',
      '12:17 TACTIQL1013',
      '16:58 TACTIQL1013',
    ]);
    const fpMessages = compile('lodashFpErrors.ts').diagnostics.map((diagnostic) => diagnostic.message);
    expect(fpMessages[1]).toContain(
      "the keys its steps name ('text') meet the data only when the composed function runs",
    );
    expect(fpMessages[1]).toContain(
      "fp.sortBy('text', startQuery().todos({ limit: 2 })), or use lodash's own form, sortBy(startQuery().todos({ limit: 2 }), 'text')",
    );
    expect(fpMessages[2]).toContain(
      '"byDone" reads on "startQuery().todos({ limit: 2 })": it is a function made in "./lodashFpSorter"',
    );
    expect(fpMessages[3]).toContain("fp.sortBy('done', startQuery().todos({ limit: 2 }))");
    // recharts 3 (a copy of its declarations, held to the package by rechartsTypes.test.ts): an element's keys typed by
    // its own `DataPointType` name fields of the data handed to it; children's keys are typed apart from the chart's
    // data, so TACTIQL1352 names each (was TACTIQL1055, "Cannot see which components <BarChart> may render", naming none).
    expect(errors('rechartsCharts.tsx')).toEqual([]);
    expect(fields('rechartsCharts.tsx', 'rechartsCharts')).toEqual({
      PieOfTodos: ['done', 'text'],
      BarOfTodos: ['tags'],
      Rows: ['done', 'text'],
    });
    // Children's keys written as strings select (childColumns.tsx, below), and so does a key that is a function the chart
    // calls with each row, its parameter typed as one (annotatedRows.tsx; was TACTIQL1352 with a TACTIQL1001 at the read).
    expect(errors('rechartsChartsErrors.tsx')).toEqual(['17:21 TACTIQL1352']);
    const keyFunction = reportedDocuments('rechartsChartsErrors.tsx').rechartsChartsErrors_KeyFunctionQuery!;
    expect(
      [
        ...new Set(keyFunction.replace(/^query \w+|__typename|todos?\([^)]*\)|todos?_\w+/g, '').match(/\b[a-z]\w*\b/g)),
      ].filter((field) => field !== 'id'),
    ).toEqual(['tags']);
  });

  it("says a column helper's function that reads the row by lodash's get with a path, naming the path, with plain rows that keep it (QA20a)", () => {
    // Was: nothing said, `todos { __typename }`, for a string path (a list of keys was said, at 23:47). One cause, the
    // helper's functions: one diagnostic, the others related.
    expect(errors('columnHelperGets.tsx')).toEqual(['11:47 TACTIQL1001']);
    const said = compile('columnHelperGets.tsx').diagnostics.find((diagnostic) => diagnostic.line === 11)!;
    expect((said.related ?? []).map((related) => related.line)).toEqual([17, 23]);
    expect(said.message).toContain('The function handed to "v8.accessor" reads "author.name" of a Todo');
    // The plain row keeps the path where get reads it: `get(row, 'author.name')` finds it there.
    expect(said.message).toContain(
      'const rows = todos.map((row) => ({ id: row.id, author: row.author && { name: row.author.name } }))',
    );
  });

  it('says data handed to a lodash wrapper whose methods it does not all follow: a path, a wrapper of other data, one kept in a name (QA20a)', () => {
    // Was (from the first lodash following, Dec 11): no diagnostic, and the query left out what the methods read.
    // One TACTIQL1352 at the data of each export; lodashForms.ts's Wrapped and Chained, whose methods are all followed, stay
    // quiet (the lodash forms test above).
    expect(errors('lodashWrappers.ts')).toEqual([
      '13:19 TACTIQL1352',
      '18:25 TACTIQL1352',
      '23:23 TACTIQL1352',
      '29:25 TACTIQL1352',
      '35:25 TACTIQL1352',
      '40:27 TACTIQL1352',
      '45:34 TACTIQL1352',
    ]);
    expect(exported('lodashWrappers.ts')).toHaveLength(7);
    const said = compile('lodashWrappers.ts').diagnostics;
    const at = (line: number) => said.find((diagnostic) => diagnostic.line === line)!;
    // The fix reads what the program read: the same path, on the data, as the module reaches the function.
    expect(at(18).message).toContain(
      'Call "_.get" on "todo" itself, which the compiler follows: _.get(todo, \'author.name\')',
    );
    expect(at(23).message).toContain("get(todo, 'author.name')");
    expect(at(29).message).toContain('"get" is called on what "get" gave back');
    // Kept: said for the method that names fields there. One kept whose methods name none (`todos.head()`, the 1001 recipe
    // return-what-is-read) and a package's object filled and read through its methods (libraryFills.ts) stay as they were.
    expect(at(40).message).toContain(
      'it is kept where the compiler does not follow what its methods name ("wrapped.map(\'text\')")',
    );
    expect(at(18).recipe).toBe('call-on-the-data');
  });

  it('gives a fix for data handed to a library that keeps the paths the code names around the call, and null where the data has null (QA20a, C)', () => {
    // Was two of the type's fields (`{ text: todo.text, done: todo.done }`), with which the program read undefined. The paths
    // are the keys in the call, in the call that made its function, and what is read of what it gives back.
    expect(errors('lodashFixTexts.ts')).toEqual([
      '10:23 TACTIQL1352',
      '15:36 TACTIQL1352',
      '19:20 TACTIQL1352',
      '23:32 TACTIQL1352',
      '34:39 TACTIQL1352',
      '40:22 TACTIQL1352',
      '28:32 TACTIQL1352',
      '28:32 TACTIQL1351',
    ]);
    const said = compile('lodashFixTexts.ts').diagnostics;
    const fix = (line: number, code = 'TACTIQL1352') =>
      said.find((diagnostic) => diagnostic.line === line && diagnostic.code === code)!.message;
    const author = 'author: todo.author && { name: todo.author.name }';
    for (const line of [10, 15, 40]) expect(fix(line)).toContain(`as a plain object: { ${author} }.`);
    for (const line of [19, 23])
      expect(fix(line)).toContain(`as plain rows: startQuery().todos({ limit: 2 }).map((todo) => ({ ${author} })).`);
    expect(fix(28)).toContain(`read of the copy as a plain object: { ${author} }.`);
    // The other reading of the same data keeps the call as written: what it is handed besides stays.
    expect(fix(28, 'TACTIQL1351')).toContain(
      `Name the fields: _.omitBy({ ${author} }, (_value, key) => key === 'done').`,
    );
    // Made of the data by another call, whose result is typed by the fields' types: the plain object goes in where the data does.
    expect(fix(34)).toContain(`fp.omitBy((value) => typeof value === 'boolean', { ${author} })`);
  });

  it('gives a fix that fits the program for rows typed with part of a type, a replacer, a box and a list typed by the project (QA20a, C)', () => {
    expect(errors('fixTexts.tsx')).toEqual([
      '10:49 TACTIQL1001',
      '30:17 TACTIQL1001',
      '41:37 TACTIQL1001',
      '17:38 TACTIQL1007',
      '34:47 TACTIQL1007',
      '45:39 TACTIQL1007',
      '23:25 TACTIQL1351',
    ]);
    const said = compile('fixTexts.tsx').diagnostics;
    const at = (line: number) => said.find((diagnostic) => diagnostic.line === line)!;
    // Rows typed `Pick<Todo, ...>` through an alias, read in a column helper's function: plain rows of Todo that keep the path
    // and its null (was "read it from a parameter", which `row` is).
    expect(at(10).recipe).toBe('plain-rows');
    expect(at(10).message).toContain('reads "author.name" of a Todo');
    expect(at(10).message).toContain('author: row.author && { name: row.author.name }');
    // The call as written, the data a plain object of what the replacer names (was `{ id: row.author.id, ... }`, a type error).
    expect(at(23).message).toContain(
      "Name the fields: JSON.stringify(row.author && { name: row.author.name }, ['name']).",
    );
    // A property named `value` of the project's own type is no ref (was "keeps its value across renders"), and an item of a
    // list typed by the project names the list's parameter (was "read it from a parameter", which `item` is).
    expect(at(30).recipe).toBe('type-the-parameter');
    expect(at(30).message).not.toContain('across renders');
    expect(at(41).recipe).toBe('type-the-parameter');
    expect(at(41).message).toContain('"items" is a parameter of "FixListItems"');
  });

  it('follows schema data handed to the project at a place typed loosely into the body, and says where it leaves for code out of sight', () => {
    // Was: nothing selected and a warning (TACTIQL1096) that fell quiet once anything else was read, or nothing at all.
    // Now what the body reads after narrowing is selected (`'text' in x`, `Array.isArray`, a cast inside, a predicate of
    // its own), what only prints or counts it needs nothing, and every reader out of sight is an error at the hand-off.
    // Handed alone where a package is generic (`expect(rows)`), it is taken as the data typed would be.
    expect(errors('looseHandoff.tsx')).toEqual([]);
    const docs = documents('looseHandoff.tsx');
    const selects = exported('looseHandoff.tsx').filter((fn) => /\btext\b/.test(docs[`looseHandoff_${fn}Query`] ?? ''));
    expect(selects).toEqual(exported('looseHandoff.tsx').filter((fn) => fn !== 'Counted'));
    expect(exported('looseHandoff.tsx')).toHaveLength(14);
    // To a package's function or element that takes any value: TACTIQL1352 (also through `object`, `{}`, a tuple, a
    // member with null beside it, a component handed on, React's own type of a chart's props, a cast at the call). To
    // a reader of every field: TACTIQL1351. A predicate to a schema type keeps TACTIQL1215. Beside a key where the package
    // is generic (`sortRows(rows as unknown[], 'text')`), nothing ties the key to its fields: TACTIQL1352.
    expect(errors('looseHandoffErrors.tsx')).toEqual([
      '190:22 TACTIQL1215',
      '17:22 TACTIQL1352',
      '23:23 TACTIQL1352',
      '27:47 TACTIQL1352',
      '31:47 TACTIQL1352',
      '40:22 TACTIQL1352',
      '49:22 TACTIQL1352',
      '58:28 TACTIQL1352',
      '67:27 TACTIQL1352',
      '76:27 TACTIQL1352',
      '84:27 TACTIQL1352',
      '92:23 TACTIQL1352',
      '100:23 TACTIQL1352',
      '109:23 TACTIQL1352',
      '117:24 TACTIQL1352',
      '125:22 TACTIQL1352',
      '129:26 TACTIQL1352',
      '138:22 TACTIQL1351',
      '147:22 TACTIQL1351',
      '156:24 TACTIQL1351',
      '165:25 TACTIQL1351',
      '176:23 TACTIQL1351',
      '180:47 TACTIQL1351',
      '200:19 TACTIQL1352',
    ]);
    const said = (line: number) =>
      compile('looseHandoffErrors.tsx').diagnostics.find((diagnostic) => diagnostic.line === line)!.message;
    expect(said(17)).toContain(
      '"one" is Todo data handed to "send" as its parameter "x", typed unknown, and "send" hands it to "track" ("x", line 12), which lets it read any field',
    );
    expect(said(76)).toContain(
      '"[one, 1]" holds Todo data handed to "sendFirst" as its parameter "x", typed readonly [unknown, number]',
    );
    expect(said(92)).toContain(
      'is Todo data handed to <Chart> as <Chart rows>, typed readonly unknown[], and <Chart> hands it to <BarChart> ("props.rows", line 88)',
    );
    expect(said(129)).toContain('as plain rows: startQuery().todos({ limit: 5 }).map((todo) => ({');
    expect(said(138)).toContain(
      'and "json" hands it whole to JSON.stringify() ("x", line 133), which reads every field the object has',
    );
    expect(said(180)).toContain(
      'calls the function it is given with Todo data at its parameter "row", typed unknown, and the function hands it whole to JSON.stringify()',
    );
  });

  it.each([
    'byReferenceStructural',
    'byReferenceGeneric',
    'byReferencePicked',
    'byReferenceSchema',
    'byReferenceSignature',
    'byReferenceHandedOn',
    'byReferenceUnknown',
  ])(
    'follows a function of the project handed by name where rows go as if called with the row: %s (library sweep G)',
    (module) => {
      // Was: `todos.map(byText)`, `.toSorted(compare)`, `Array.from(todos, label)`, `sortBy(todos, key)`, `helpers.byText`, an
      // import, a project function generic in the data: nothing selected and nothing said, unless the parameter was typed Todo
      // (typed unknown and cast inside, a call written out was a warning, TACTIQL1096, and only when nothing else was read).
      const name = `${module}.tsx`;
      expect(errors(name)).toEqual([]);
      const docs = documents(name);
      const missing = exported(name).filter((fn) => !/\btext\b/.test(docs[`${module}_${fn}Query`] ?? ''));
      expect(missing).toEqual([]);
      expect(exported(name)).toHaveLength(22);
    },
  );

  it.each([
    // Said where it cannot be followed: reduce hands `{ todo: Todo }` its accumulator first (TACTIQL1001 in the function),
    // renderAll fixed to the rows' type hands them on out of sight (TACTIQL1018, in renderAll), also to a function typed any.
    [
      'byReferenceRowsBox',
      'text',
      { TACTIQL1001: 1, TACTIQL1018: 2, TACTIQL1160: 24 },
      [
        'ProjectFixedStructural',
        'ProjectFixedGeneric',
        'ProjectFixedPicked',
        'ReduceSchema',
        'ProjectGenericSchema',
        'ProjectFixedSchema',
        'ProjectFixedSignature',
        'ProjectFixedAny',
        'ProjectFixedUnknown',
        'ProjectFixedHandedOn',
      ],
    ],
    ['byReferenceRowsList', 'text', { TACTIQL1160: 25 }, []],
    ['byReferenceRowsTuple', 'text', { TACTIQL1160: 25 }, []],
    // A spread copy is the data copied (`TypeFacts.copyOf`): followed as the rows themselves are. (Was: every field one
    // level deep, which missed what a function reads further down, `t.author.name`, and said nothing.)
    ['byReferenceRowsSpread', 'body', { TACTIQL1160: 25 }, []],
  ] as const)(
    'follows a function of the project handed by name where rows that hold the data go: %s',
    (module, field, codes, unselected) => {
      // Was: `todos.map((todo) => ({ todo })).map(key)`, the tuple `[todo, at]` and the list `[todo]` selected nothing and said
      // nothing at 140, 139 and 139 of the 176 places (main 0a88e29a), where the call written out selects what `key` reads; and
      // written out, `(pair[0] as { text: string })` with `pair: readonly [unknown, number]` selected nothing, and `pair: readonly
      // [any, number]` said nothing.
      const name = `${module}.tsx`;
      const found = errors(name);
      const counts: Record<string, number> = {};
      for (const each of found) counts[each.split(' ')[1]!] = (counts[each.split(' ')[1]!] ?? 0) + 1;
      expect(counts).toEqual(codes);
      const docs = reportedDocuments(name);
      const selects = (fn: string) => new RegExp(`\\b${field}\\b`).test(docs[`${module}_${fn}Query`] ?? '');
      // Typed any, or with any below it: TACTIQL1160 in the function itself, once, unless it is listed as said elsewhere.
      const starts = readFileSync(file(name), 'utf8')
        .split('\n')
        .flatMap((line, at) =>
          /^export function (\w+)/.test(line) ? [{ at: at + 1, fn: /^export function (\w+)/.exec(line)![1]! }] : [],
        );
      const said = new Set(
        found
          .filter((each) => each.endsWith('TACTIQL1160'))
          .map((each) => starts.filter(({ at }) => at <= Number(each.split(':')[0])).at(-1)?.fn),
      );
      expect(exported(name).filter((fn) => !selects(fn) && !(fn.endsWith('Any') && said.has(fn)))).toEqual(unselected);
      expect(exported(name)).toHaveLength(176);
    },
  );

  it('judges a function handed to a generic helper of the project where it is passed, as a library list method does', () => {
    // Was: a helper calling `show(item)` with `show: (item: T) => unknown` counted whatever it was given as followed at the
    // call, so a declared function, one picked from a list or record, JSON.stringify, `.bind()`, `arguments`, a rest list
    // typed any or a parameter typed unknown selected nothing and said nothing; and given the list, `show(items)`, every
    // function was TACTIQL1007, also those followed. `todos.map(...)` missed Object.keys, `arguments` and a rest any.
    const name = 'handedToHelper.tsx';
    const expected: Record<string, string> = {
      HhDeclared: 'TACTIQL1055',
      HhDeclaredConst: 'TACTIQL1055',
      HhHeld: 'text',
      HhKeyed: 'TACTIQL1055',
      HhJson: 'TACTIQL1351',
      HhUnknown: 'text',
      HhStructural: 'text',
      HhArguments: 'TACTIQL1160',
      HhRestAny: 'TACTIQL1160',
      HhBound: 'TACTIQL1055',
      HhNamed: 'text',
      hhListDeclared: 'TACTIQL1055',
      hhListHeld: 'text',
      hhListJson: 'TACTIQL1351',
      hhListWritten: 'text',
      hhListRest: 'text',
      hhListRestAny: 'TACTIQL1160',
      hhListBound: 'TACTIQL1055',
      hhListStructural: 'text',
      hhListNamed: 'text',
      hhMapKeys: 'TACTIQL1351',
      hhMapArguments: 'TACTIQL1160',
      hhMapRestAny: 'TACTIQL1160',
    };
    const lines = readFileSync(file(name), 'utf8').split('\n');
    const lineOf = (fn: string) => lines.findIndex((line) => line.startsWith(`export function ${fn}(`)) + 1;
    const found = errors(name);
    expect(
      found.filter((each) => !Object.keys(expected).some((fn) => lineOf(fn) === Number(each.split(':')[0]))),
    ).toEqual([]);
    const docs = reportedDocuments(name);
    const outcome = (fn: string) => {
      const said = found.filter((each) => Number(each.split(':')[0]) === lineOf(fn)).map((each) => each.split(' ')[1]);
      if (said.length) return [...new Set(said)].join(',');
      const doc =
        Object.entries(docs).find(([op]) => op.toLowerCase() === `handedtohelper_${fn.toLowerCase()}query`)?.[1] ?? '';
      return /\btext\b/.test(doc) ? 'text' : 'silent';
    };
    expect(Object.fromEntries(Object.keys(expected).map((fn) => [fn, outcome(fn)]))).toEqual(expected);
  });

  it('walks a parameter typed by plain values whose body lets the data out of that type, as one typed unknown', () => {
    // Was: `(t as any).text`, `'text' in t`, `(t as Record<string, unknown>)[key]`, a cast to a wider type and a binding
    // typed any, of `t: { id: string }` as a parameter or a prop, type-checked and selected `id` alone, and said nothing.
    const name = 'structuralLetsOut.tsx';
    expect(errors(name)).toEqual([]);
    const docs = reportedDocuments(name);
    expect(exported(name).filter((fn) => !/\btext\b/.test(docs[`structuralLetsOut_${fn}Query`] ?? ''))).toEqual([]);
    expect(exported(name)).toHaveLength(8);
  });

  it('says of a list, a map or a merge typed any only by what it is made with that it forgets the data', () => {
    const name = 'filledAnyErrors.tsx';
    expect(errors(name)).toEqual(['11:52 TACTIQL1007', '12:52 TACTIQL1007', '13:52 TACTIQL1007']);
    expect(exported(name)).toHaveLength(4);
  });

  it('selects what a function another call makes says by its type it reads, where rows go (ramda and remeda prop, library sweep G)', () => {
    // Was: `sortBy(prop('text'), todos)` and `indexBy(prop('text'), todos)` selected no text and said nothing (then TACTIQL1055).
    const name = 'byReferenceMade.ts';
    expect(errors(name)).toEqual(['21:17 TACTIQL1055']);
    const docs = reportedDocuments(name);
    expect(
      ['SortByProp', 'IndexByProp', 'SortRowsByProp'].filter(
        (fn) => !/\btext\b/.test(docs[`byReferenceMade_${fn}Query`] ?? ''),
      ),
    ).toEqual([]);
  });

  it('says a library function that lists every key of schema data reads it whole, by its declaration (library sweep B8)', () => {
    // Was: ramda's keys, values and toPairs, lodash's mapValues and forOwn selected nothing and said nothing.
    const name = 'libraryEnumerators.ts';
    expect(errors(name)).toEqual([
      '7:15 TACTIQL1351',
      '11:17 TACTIQL1351',
      '15:18 TACTIQL1351',
      '19:22 TACTIQL1351',
      '24:12 TACTIQL1351',
    ]);
    const docs = reportedDocuments(name);
    expect(['Clone', 'Pick'].filter((fn) => !/\btext\b/.test(docs[`libraryEnumerators_${fn}Query`] ?? ''))).toEqual([]);
    expect(docs.libraryEnumerators_GetQuery).toMatch(/author \{[^}]*\bname\b/);
  });

  it('follows a library copy of schema data typed by a type the library computes from it (merge, mergeRight, set)', () => {
    // Was: ramda's mergeRight, remeda's merge and set, es-toolkit's merge selected nothing of what was read of the copy and said nothing.
    const name = 'libraryCopies.ts';
    expect(errors(name)).toEqual(['25:22 TACTIQL1351', '35:19 TACTIQL1352']);
    const docs = reportedDocuments(name);
    expect(
      ['MergeRight', 'Merge', 'MergeLater', 'SetField', 'PickValues'].filter(
        (fn) => !/\btext\b/.test(docs[`libraryCopies_${fn}Query`] ?? ''),
      ),
    ).toEqual([]);
  });

  it('says that data is written into an object that is there already by lodash or a helper, and follows a copy (assign, defaults, merge)', () => {
    // Was: only Object.assign onto a const was said; the author of the object written into was selected on the data it was a copy of.
    const name = 'mergedIntoErrors.ts';
    expect(errors(name)).toEqual(['10:26 TACTIQL1007', '17:41 TACTIQL1007', '22:33 TACTIQL1007']);
    const docs = reportedDocuments(name);
    for (const fn of ['MergedIntoNew', 'MergedCopy'])
      expect(docs[`mergedIntoErrors_${fn}Query`]).toMatch(/viewer \{[^}]*\bname\b/);
  });

  it('follows the data a library hands back in a list intersected with more (TanStack Table 9 types its columns so)', () => {
    // Was: the check of what a library enumerates asked the checker for the type arguments of `T[] & { total: number }`,
    // which is no type reference, and the checker process panicked: the compile stopped with a Go stack.
    expect(documents('intersectedList.tsx').intersectedList_TotalledTodosQuery).toMatch(/\btext\b/);
  });

  it('says schema data spread into an object handed to a library typed any reads any field, as the data itself does (library sweep B5)', () => {
    // Was: `isEqual({ ...todo }, {})` said nothing, where `isEqual(todo, {})` was TACTIQL1352.
    expect(errors('librarySpread.ts')).toEqual(['6:25 TACTIQL1352', '10:20 TACTIQL1352']);
  });

  it('selects the key the call that made a curried function names, where the data is handed to it later (ramda and remeda prop, library sweep R1/M9)', () => {
    // Was: `prop('text')(todo)` selected no text, and `sortBy(prop('text'))(todos)` said nothing.
    const name = 'libraryCurried.ts';
    expect(errors(name)).toEqual(['17:37 TACTIQL1013']);
    const docs = reportedDocuments(name);
    expect(
      ['RamdaProp', 'RemedaProp'].filter((fn) => !/\btext\b/.test(docs[`libraryCurried_${fn}Query`] ?? '')),
    ).toEqual([]);
  });

  it('follows a function written in a list handed to a library call as called with the data beside it (remeda sortBy, library sweep M2)', () => {
    // Was: the reads were selected, and each also gave TACTIQL1001 ("where todo comes from").
    const name = 'libraryCallbackList.ts';
    expect(errors(name)).toEqual(['15:59 TACTIQL1160']);
    const docs = reportedDocuments(name);
    expect(docs.libraryCallbackList_PairQuery).toMatch(/\btext\b/);
    expect(
      ['text', 'done'].filter(
        (field) => !new RegExp(`\\b${field}\\b`).test(docs.libraryCallbackList_TwoPairsQuery ?? ''),
      ),
    ).toEqual([]);
  });

  it('says a function handed by name where a call gives it schema data cannot be followed when any stands below its parameter type', () => {
    // Was: `[todo.comments].map(bodies)` and `apply(bodies, todo.comments)` with `bodies(comments: readonly any[])` selected
    // no body and said nothing, where `bodies(todo.comments)` written out is TACTIQL1160.
    // `{ items: any[] }` holding the list is the same; `{ todo: Todo; extra?: any }` given only the todo says nothing.
    expect(new Set(errors('byReferenceAnyBelow.ts'))).toEqual(
      new Set(['6:27 TACTIQL1160', '10:31 TACTIQL1160', '14:32 TACTIQL1160', '40:25 TACTIQL1160']),
    );
    expect(reportedDocuments('byReferenceAnyBelow.ts').byReferenceAnyBelow_ExtraQuery).toMatch(/\btext\b/);
  });

  it('follows a function a component was given and hands its rows to by name: by its name as called with the row, written in place in the component', () => {
    // Was (stack/next41): the render prop written in place got a fragment of its own, spread from the component's, where
    // `todos.map((todo) => props.renderItem(todo))` reads into the component's fragment.
    expect(errors('byReferenceProp.tsx')).toEqual(['10:22 TACTIQL1160']);
    const docs = compile('byReferenceProp.tsx').operations.map((operation) => operation.document);
    expect(docs).toHaveLength(3);
    for (const doc of docs)
      expect(doc).toMatch(/fragment byReferenceProp_Items_todos on Todo \{\s*__typename\s*tags\s*text\s*\}/);
    expect(docs.filter((doc) => /renderItem/.test(doc))).toEqual([]);
  });

  it('says a function of the project handed by name where rows go cannot be followed when its parameter is typed any', () => {
    // Was: silent at every place but a call written out (`(t) => key(t)`), where it was TACTIQL1160.
    const name = 'byReferenceAny.tsx';
    const code = 'TACTIQL1160';
    const lines = readFileSync(file(name), 'utf8').split('\n');
    const starts = lines.flatMap((line, index) => (/^export function (\w+)/.test(line) ? [index + 1] : []));
    // One for each function, at each parameter that gets a row (both of a comparator's).
    const reported = failures(compile(name).diagnostics).map(
      (diagnostic) => [starts.filter((start) => start <= diagnostic.line).length, diagnostic.code] as const,
    );
    expect([...new Set(reported.map(([at, found]) => `${at} ${found}`))].sort()).toEqual(
      starts.map((_, index) => `${index + 1} ${code}`).sort(),
    );
  });

  it('compiles a variable assigned a call of itself, and selects what the functions it may be read (AV, Dec 12)', () => {
    // Was (stack/twentyfive37): RangeError, `calleeBodies` and `functionsOf` asking each other about `given(1)` without end.
    expect(errors('selfCallingVariable.ts')).toEqual([]);
    const docs = documents('selfCallingVariable.ts');
    expect(docs.selfCallingVariable_PickedQuery).toMatch(/\bdone\b[^}]*\btext\b/);
    expect(docs.selfCallingVariable_HandedOnlyQuery).toMatch(/\bdone\b[^}]*\btext\b/);
    expect(docs.selfCallingVariable_TwiceQuery).toMatch(/\btext\b/);
    expect(docs.selfCallingVariable_EachShapeQuery).toMatch(/\bdone\b[^}]*\btext\b/);
  });
}
