/** Tables, grids and charts of packages: rows, columns, cell functions and the names beside the rows. Run by `soundness.test.ts`. */
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { file } from './projects.ts';
import type { Suite } from './suite.ts';

export function tablesAndCharts(suite: Suite): void {
  const { compile, documents, errors, exported, failures, flat, reportedDocuments } = suite;

  it("selects what a generic class component's columns name and read of its rows, as a generic function component's (AG Grid)", () => {
    // Was: nothing selected and nothing said for the class (`class Grid<TData> extends Component<GridProps<TData>>`): its
    // element resolves to `Component`'s constructor, whose type parameters are not the row's, and a const handed to a
    // prop of a component without a body was taken for a list the component may write. A `field` typed by a path type
    // selects the path; a renderer typed `any` is followed through its parameter's annotation.
    const docs = documents('classGrid.tsx');
    const fields = (name: string) =>
      docs[`classGrid_${name}Query`]!.replace(/^query \w+|__typename|todos_\w+:|todos\([^)]*\)/g, '')
        .replace(/\s+/g, ' ')
        .trim();
    expect(errors('classGrid.tsx')).toEqual([]);
    expect(Object.fromEntries(exported('classGrid.tsx').map((name) => [name, fields(name)]))).toEqual({
      Field: '{ { text } }',
      FieldFn: '{ { text } }',
      Path: '{ { author { name todos { } } } }',
      Inferred: '{ { done } }',
      Rendered: '{ { done } }',
      RenderedFn: '{ { done } }',
      ComponentRendered: '{ { text } }',
      Held: '{ { author { name } text } }',
      HeldFn: '{ { author { name } text } }',
      Imported: '{ { done text } }',
      RowId: '{ { id } }',
      ArrowRendered: '{ { text } }',
    });
    // A renderer whose parameter does not carry the row (TACTIQL1352, where it is given), columns handed in as a prop
    // (TACTIQL1352 at the value, its functions named), and a renderer of another module (TACTIQL1055 at its name; was silent, also for TanStack's
    // `cell`).
    // A renderer typed any in another module's list is said at the name that hands the list (was: silent).
    expect(errors('classGridErrors.tsx')).toEqual([
      '12:92 TACTIQL1352',
      '16:100 TACTIQL1352',
      '25:93 TACTIQL1352',
      '30:55 TACTIQL1352',
      '37:63 TACTIQL1352',
      '48:93 TACTIQL1352',
      '55:92 TACTIQL1055',
      '59:92 TACTIQL1055',
      '63:88 TACTIQL1055',
      '70:55 TACTIQL1055',
    ]);
    const said = (line: number) =>
      compile('classGridErrors.tsx').diagnostics.find((diagnostic) => diagnostic.line === line)!.message;
    expect(said(25)).toContain(
      '"PlainCell" is given as "cellRenderer", which "Grid" types any, beside the rows "[...todos]"',
    );
    // (cellRenderer, which AG Grid types any, too.)
    expect(said(30)).toContain(
      'Cannot tell which fields "Grid" reads on "[...todos]": "columns" may hold functions it calls with the data (valueGetter, cellRenderer)',
    );
    expect(said(55)).toContain('"OtherCell" is a function of another module, given as "cellRenderer" to "Grid"');
    expect(said(55)).toContain('Write it in this module (cellRenderer: (...) => ...)');
    expect(said(70)).toContain(
      '"untypedColumns" is a list of another module handed to "Grid" with the rows of "[...todos]", and its function',
    );
  });

  it('selects what a cell function given `{ row }` reads, where the library types its columns with NoInfer (react-data-grid, Shopify trial F2b)', () => {
    // Was: the const form selected nothing and said nothing, and the inline forms were TACTIQL1001 ("receive the data as a
    // parameter"): a function written in the element gets `NoInfer<Todo>`, which was not taken for a Todo, and a const
    // handed to a prop of a package's component was taken for a list the component may write.
    const docs = documents('dataGrid.tsx');
    const fields = (name: string) =>
      docs[`dataGrid_${name}Query`]!.replace(/^query \w+|__typename|todos_\w+:|todos\([^)]*\)/g, '')
        .replace(/\s+/g, ' ')
        .trim();
    expect(Object.fromEntries(exported('dataGrid.tsx').map((name) => [name, fields(name)]))).toEqual({
      Held: '{ { done text } }',
      Inline: '{ { text } }',
      InlineProps: '{ { author { name } } }',
    });
    // A row returned whole: TACTIQL1001 names the library and plain rows. Another module's columns are followed, and
    // TACTIQL1055 says what of their functions is not (`registryHandedOut`); one whose function hands a row on is that one
    // TACTIQL1055 at its name here (was: also a TACTIQL1001 placed in this module's text at the other module's position).
    expect(errors('dataGridErrors.tsx')).toEqual(['9:84 TACTIQL1001', '15:29 TACTIQL1055', '22:29 TACTIQL1055']);
    expect(
      compile('dataGridErrors.tsx').operations.find((operation) => operation.name === 'dataGridErrors_ImportedQuery')!
        .document,
    ).toMatch(/\btext\b/);
    expect(compile('dataGridErrors.tsx').diagnostics[0]!.message).toContain(
      '"row" is an item of "todos" that "DataGrid" calls "({ row }) => row" with, handed on here where the compiler does not follow it',
    );
    // Not "receive the data as a parameter" (Shopify trial F4): the function has it as one; the fix is plain rows.
    expect(compile('dataGridErrors.tsx').diagnostics[0]!.message).toContain(
      'or give the library plain rows made from the query\'s data (the guide\'s "Tables" section).',
    );
    expect(compile('dataGridErrors.tsx').diagnostics[0]!.recipe).toBe('plain-rows');
  });

  it("says a list is changed where a component or function of another module adds to it, from that module's text", () => {
    // The props parameter of ColumnAdder (propUse) and the parameter of addColumn (unreadUse's `through`) are another
    // module's: their references are asked in that file, and what is done there decides what is said here. With no push
    // there, both pages select text.
    expect(errors('columnsChangedElsewhere.tsx')).toEqual([
      '10:34 TACTIQL1055',
      '10:64 TACTIQL1352',
      '15:13 TACTIQL1055',
      '16:29 TACTIQL1352',
    ]);
    // Each message says what the other module does (it adds to the list), not that it calls the list's functions: it
    // does not, and the compiler only knows that their type lets it.
    const failure = (line: number) =>
      failures(compile('columnsChangedElsewhere.tsx').diagnostics).find((diagnostic) => diagnostic.line === line)!;
    expect(failure(10).message).toMatch(
      /^Cannot see which functions "changed" holds: "ColumnAdder" may call the "renderCell" of its items with schema data, .* but "changed" is changed at columnsChangedElsewhereParts\.tsx:7:3 \(`props\.columns\.push\(/,
    );
    expect(failure(15).message).toMatch(
      /^Cannot see which functions "added" holds: "addColumn" may call the "renderCell" of its items with schema data, .* but "added" is changed at columnsChangedElsewhereParts\.tsx:11:3 \(`columns\.push\(/,
    );
    expect([failure(10).recipe, failure(15).recipe]).toEqual(['write-holder-out', 'write-holder-out']);
  });

  it('walks rows and columns handed to a library in a spread as if written as props or arguments, and says a spread it cannot read', () => {
    // Was: nothing selected and nothing said for each, the function component's and the class component's alike.
    const fields = (file: string, operation: string) =>
      [
        ...new Set(
          documents(file)
            [operation]!.replace(
              /^query \w+|__typename|todos?\([^)]*\)|todos?_\w+|fragment \w+ on \w+|\.\.\.\s*\w+/g,
              '',
            )
            .match(/\b[a-z]\w*\b/g) ?? [],
        ),
      ]
        .filter((field) => field !== 'on')
        .sort();
    expect(errors('gridSpreads.tsx')).toEqual([]);
    expect(
      Object.fromEntries(
        exported('gridSpreads.tsx').map((name) => [name, fields('gridSpreads.tsx', `gridSpreads_${name}Query`)]),
      ),
    ).toEqual({
      Held: ['text'],
      HeldFn: ['text'],
      Literal: ['done'],
      LiteralFn: ['done'],
      Columns: ['text'],
      ColumnsFn: ['text'],
      LaterProp: ['text'],
      LaterPropFn: ['text'],
      LaterSpread: ['done'],
      LaterSpreadFn: ['done'],
      RestUser: ['text'],
      RestFnUser: ['text'],
      Options: ['text'],
      OptionsUser: ['text'],
      Args: ['done'],
    });
    // The rows a later prop or spread takes the place of select nothing of the columns.
    for (const name of ['LaterProp', 'LaterPropFn', 'LaterSpread', 'LaterSpreadFn'])
      expect(fields('gridSpreads.tsx', `gridSpreads_${name}Query2`), name).toEqual([]);
    // A parameter of the whole props: TACTIQL1007 at the spread. Columns from a parameter: TACTIQL1352 at them, the rows in
    // the rest followed. A parameter spread as a library's arguments: TACTIQL1007 at it, with the arguments one by one.
    expect(errors('gridSpreadsErrors.tsx')).toEqual([
      '8:26 TACTIQL1007',
      '15:34 TACTIQL1007',
      '24:34 TACTIQL1352',
      '31:42 TACTIQL1352',
      '40:20 TACTIQL1007',
    ]);
    // Said once for the spread, by the name of the rows, not of the first member that holds data.
    expect(compile('gridSpreadsErrors.tsx').diagnostics[0]!.message).toContain(
      'Cannot see what "props" passes as "rowData" here',
    );
    const args = compile('gridSpreadsErrors.tsx').diagnostics.find((diagnostic) => diagnostic.line === 40)!;
    expect(args.recipe).toBe('arguments-one-by-one');
    expect(args.message).toContain('Cannot see which arguments "args" hands to "sortBy": it holds Todo data');
    expect(args.message).toContain('Pass the arguments one by one (sortBy(args[0], args[1])).');
  });

  it('says schema data a function handed to code out of sight returns where its type lets that code read anything (react-virtualized rowGetter)', () => {
    // Was: silent, nothing selected for what the columns read of the rows (dataKey, a cellRenderer typed any). One TACTIQL1352
    // at each return (a block's two, both sides of a conditional, a module helper's result, a const of the component, a
    // return typed unknown); a cell function annotating the library's any with the row is TACTIQL1001 where it reads it.
    expect(errors('getterTable.tsx')).toEqual([
      '29:80 TACTIQL1001',
      '11:67 TACTIQL1352',
      '15:91 TACTIQL1352',
      '15:108 TACTIQL1352',
      '19:76 TACTIQL1352',
      '19:91 TACTIQL1352',
      '23:67 TACTIQL1352',
      '28:62 TACTIQL1352',
      '35:52 TACTIQL1352',
      '40:14 TACTIQL1352',
    ]);
    const indexed = compile('getterTable.tsx').diagnostics.find((diagnostic) => diagnostic.line === 11)!;
    expect(indexed.recipe).toBe('return-the-fields');
    expect(indexed.message).toContain(
      '"todos[index]" is Todo data that "rowGetter" returns to "Table", whose type for it (any) lets it read any field',
    );
    // (Which fields the table reads is not seen: the fix holds <field>, not fields of Todo that would pass for the answer.)
    expect(indexed.message).toContain(
      'Return the fields it needs as a plain object: ({ <field>: todos[index]?.<field> }). Write each field "Table" reads in place of <field>',
    );
    // The fix: a plain object of the fields, which selects them.
    expect(reportedDocuments('getterTable.tsx').getterTable_PlainQuery).toMatch(/\btext\b/);
  });
  it('selects what a function of the module given by name to a package element reads of the rows beside it (react-select getOptionLabel, Option)', () => {
    // Was: silent, nothing selected, for a function declaration at a prop (a const of a function literal was followed).
    expect(errors('optionByName.tsx')).toEqual(['22:53 TACTIQL1018']);
    const docs = reportedDocuments('optionByName.tsx');
    expect(docs.optionByName_LabelQuery).toMatch(/author\s*\{[^}]*\bname\b/);
    expect(docs.optionByName_ComponentQuery).toMatch(/\bdone\b/);
  });
  it('says nothing of props a package hands a function, spread back into an element of the same package (react-select components.Option)', () => {
    // Was: TACTIQL1007 at each spread. Still said into another package's element, which may read anything of the data, and
    // for a function the module renders itself or exports, whose props may be the project's.
    expect(errors('optionBack.tsx')).toEqual(['22:100 TACTIQL1007', '27:33 TACTIQL1007', '34:33 TACTIQL1007']);
    const docs = reportedDocuments('optionBack.tsx');
    expect(docs.optionBack_NamedQuery).toMatch(/author\s*\{[^}]*\bname\b/);
    expect(docs.optionBack_InlineQuery).toMatch(/\bdone\b/);
  });
  it('follows rows a package is given inside objects the code makes around them (react-select grouped options)', () => {
    // Was: TACTIQL1001 at the function's parameter and nothing selected; with nothing beside the groups, silent.
    expect(errors('optionGroups.tsx')).toEqual(['13:33 TACTIQL1352']);
    const bare = compile('optionGroups.tsx').diagnostics.find((diagnostic) => diagnostic.line === 13)!;
    expect(bare.message).toContain('Cannot tell which fields "Select" reads on "todos"');
    expect(bare.message).toContain('todos.map((todo) => ({');
    expect(reportedDocuments('optionGroups.tsx').optionGroups_LabelledQuery).toMatch(/\btext\b/);
  });
  it('says rows a package call consumes at its own type parameter, where nothing names a field and the result does not hold them (papaparse, useForm values)', () => {
    // Was: silent for Csv, Editor, ConstrainedOpen and Handled. Kept (a result that holds the data), Compared (an item beside
    // the rows, a function given them) and Columned (columns that take a row, beside the rows in the same object) stay as they
    // were. Constrained (`T extends { done: boolean }`) is not this rule's: the fields its constraint names are what it reads.
    expect(errors('consumedWhole.tsx').sort()).toEqual([
      '13:44 TACTIQL1352',
      '37:26 TACTIQL1352',
      '44:45 TACTIQL1001',
      '49:31 TACTIQL1352',
      '8:27 TACTIQL1352',
    ]);
    const csv = compile('consumedWhole.tsx').diagnostics.find((diagnostic) => diagnostic.line === 8)!;
    expect(csv.message).toContain('Cannot tell which fields "unparse" reads on "todos"');
    expect(csv.message).toContain('todos.map((todo) => ({');
    const docs = reportedDocuments('consumedWhole.tsx');
    expect(docs.consumedWhole_KeptQuery).toMatch(/\bdone\b[^}]*\btext\b/);
    expect(flat(docs.consumedWhole_ComparedQuery!)).toMatch(/author \{ __typename name \}/);
  });
  it('says rows a package class takes when nothing it gives back holds them, and stays quiet where a member, a method or a callback gives them back', () => {
    // Was: silent for Exported, Renamed, Returned and Printed, with nothing selected: the class's type names the rows'
    // type, which was taken for holding them. Picked (a method returns a row), Held (a public member holds the rows) and
    // Fed (an interface calls back with them) stay as they were.
    expect(errors('classCarries.tsx').sort()).toEqual([
      '13:30 TACTIQL1352',
      '17:30 TACTIQL1352',
      '22:26 TACTIQL1352',
      '7:32 TACTIQL1352',
    ]);
    const said = compile('classCarries.tsx').diagnostics.filter((diagnostic) => diagnostic.severity === 'error');
    expect(said.map((diagnostic) => diagnostic.recipe)).toEqual([
      'map-to-fields',
      'map-to-fields',
      'map-to-fields',
      'hand-the-fields',
    ]);
    expect(said[1]!.message).toContain('Cannot tell which fields "Export" reads on "todos"');
    const docs = reportedDocuments('classCarries.tsx');
    expect(flat(docs.classCarries_PickedQuery!)).toMatch(/todos \{ __typename text \}/);
    expect(flat(docs.classCarries_HeldQuery!)).toMatch(/todos \{ __typename done \}/);
    expect(flat(docs.classCarries_FedQuery!)).toMatch(/todos \{ __typename text \}/);
    // An optional method, an optional member and a getter give the rows back as a required one does (OptionalPicked was
    // said: TypeFacts.heldTypes asked an optional method, typed with undefined beside it, for no signatures).
    expect(flat(docs.classCarries_OptionalPickedQuery!)).toMatch(/todos \{ __typename text \}/);
    expect(flat(docs.classCarries_OptionalHeldQuery!)).toMatch(/todos \{ __typename done \}/);
    expect(flat(docs.classCarries_GetterPickedQuery!)).toMatch(/todos \{ __typename text \}/);
  });
  it("stays quiet where a test asserts on rows (vitest, Jest, chai, node's assert), and says the same shapes from another package", () => {
    // An assertion compares what is there and asks for nothing more: one that compares the whole value cannot hide a
    // missing field, as a field the expected value has and the fetched one lacks fails it out loud, in the test. That holds
    // at a type parameter (`expect<T>(actual: T)`) and at a parameter typed any or unknown (chai's `expect(val: any)`,
    // node's `deepEqual(actual: unknown)`). Another package's `record(todo)` and `keepAny(todo)` are said.
    expect(errors('assertionsQuiet.tsx').sort()).toEqual(['43:10 TACTIQL1352', '49:11 TACTIQL1352']);
    const said = compile('assertionsQuiet.tsx').diagnostics.filter((diagnostic) => diagnostic.severity === 'error');
    expect(said.find((diagnostic) => diagnostic.line === 43)!.message).toContain(
      'Cannot tell which fields "record" reads on "todo"',
    );
    expect(said.find((diagnostic) => diagnostic.line === 49)!.message).toContain(
      'handed to "keepAny" as its parameter "value", typed any',
    );
  });
  it('selects what a row component reads of what a list hands it through its own type parameter (react-window 2 rowComponent and rowProps)', () => {
    // Was: TACTIQL1352 at the list for Declared, FromConst, Renamed, TwoLists, Mixed, Height, Remote and Blank, and
    // nothing selected: the members of `rowProps` reach the row component only through the list's type parameter, which
    // its declared props do not name. Packaged (the package's own row component) is still said. Inline and the height
    // function read the members of `rowProps` too, as an object the code made (see madeLists.tsx).
    expect(errors('rowWindow.tsx').sort()).toEqual(['74:30 TACTIQL1352']);
    const docs = reportedDocuments('rowWindow.tsx');
    const reads = (query: string, fragment: string, fields: string) =>
      expect(flat(docs[`rowWindow_${query}Query`]!)).toContain(`fragment ${fragment} on Todo { __typename ${fields} }`);
    reads('Declared', 'rowWindow_TextRow_todos', 'text');
    reads('FromConst', 'rowWindow_TextRow_todos', 'text');
    reads('Renamed', 'rowWindow_ItemRow_items', 'text');
    // Two lists of one type: each member's own reads (`open` text, `closed` done).
    reads('TwoLists', 'rowWindow_PairRow_open', 'text');
    expect(flat(docs.rowWindow_TwoListsQuery2!)).toContain(
      'fragment rowWindow_PairRow_closed on Todo { __typename done }',
    );
    reads('Mixed', 'rowWindow_LabelRow_todos', 'note');
    reads('Height', 'rowWindow_TextRow_todos', 'text');
    expect(flat(docs.rowWindow_HeightQuery!)).toMatch(/todos \{ __typename tags \.\.\.rowWindow_TextRow_todos \}/);
    expect(flat(docs.rowWindow_InlineQuery!)).toMatch(/todos \{ __typename author \{ __typename name \} \}/);
    reads('Remote', 'rowWindowParts_RemoteRow_todos', 'author { __typename id }');
    // A const of a function literal was followed already, by its value.
    expect(flat(docs.rowWindow_ArrowQuery!)).toMatch(/todos \{ __typename done \}/);
    // A row component that reads nothing of the rows: nothing to fetch, nothing said.
    expect(flat(docs.rowWindow_BlankQuery!)).toMatch(/todos \{ __typename \}/);
  });
  it('follows a list in an object the code made into a function given it: a const only placed in a list, a package callback given the object beside it', () => {
    // Was: TACTIQL1001 at each read in ConstObject, ConstRenamed, ConstMember, ConstLooped, TwoConsts, Mixed, the four Row
    // forms and Groups, with nothing selected: an element of a list counted as an object the code made only where written
    // there, and a package's callback given such an object beside it matched its members by type against data of its own,
    // of which it has none. Written to, handed on or assigned through an alias (Assigned, Assign, Handed, Aliased,
    // RowAssigned), the object counts as one from elsewhere and the reads stay said, never selected for the literal's
    // value alone; so are a list from a parameter, a member from a spread, one under a computed key and a `let`.
    expect(errors('madeLists.tsx').sort()).toEqual([
      '100:69 TACTIQL1001',
      '104:62 TACTIQL1001',
      '108:61 TACTIQL1001',
      '112:15 TACTIQL1001',
      '113:59 TACTIQL1001',
      '119:59 TACTIQL1001',
      '71:15 TACTIQL1007',
      // (78:31: Object.assign onto it, as the assignment of its property at 71:15.)
      '72:59 TACTIQL1001',
      '78:31 TACTIQL1007',
      '79:59 TACTIQL1001',
      '84:8 TACTIQL1352',
      '85:59 TACTIQL1001',
      '92:17 TACTIQL1007',
      '93:59 TACTIQL1001',
      '99:20 TACTIQL1007',
    ]);
    const docs = reportedDocuments('madeLists.tsx');
    const selects = (query: string, fields: string) => expect(flat(docs[`madeLists_${query}`]!)).toContain(fields);
    selects('ConstObjectQuery', 'todos { __typename text }');
    selects('ConstRenamedQuery', 'todos { __typename done }');
    selects('ConstMemberQuery', 'todos { __typename author { __typename name } }');
    selects('ConstLoopedQuery', 'todos { __typename text }');
    // Two consts at one name: each value written there gets the reads.
    selects('TwoConstsQuery', '__typename text }');
    selects('TwoConstsQuery2', '__typename text }');
    selects('MixedQuery', '__typename done }');
    selects('MixedQuery2', '__typename done }');
    selects('RowDestructuredQuery', 'todos { __typename done }');
    selects('RowMappedQuery', 'todos { __typename text }');
    selects('RowPropsQuery', 'todos { __typename author { __typename name } }');
    selects('RowConstQuery', 'todos { __typename text }');
    selects('GroupsQuery', 'todos { __typename text }');
    // Written to: nothing selected for either value; the reads are said.
    for (const query of [
      'AssignedQuery',
      'AssignedQuery2',
      'AssignQuery',
      'AssignQuery2',
      'HandedQuery',
      'AliasedQuery',
      'AliasedQuery2',
      'RowAssignedQuery',
      'RowAssignedQuery2',
    ]) {
      expect(flat(docs[`madeLists_${query}`]!), query).toMatch(/\{ __typename \} \}/);
    }
  });
  it('follows lists in objects written in place (sections mapped, looped, spread, Object.entries and Object.values, a tuple)', () => {
    const docs = documents('sectionsInPlace.tsx');
    expect(flat(docs.sectionsInPlace_MappedQuery!)).toMatch(/\{ __typename id text \}/);
    expect(flat(docs.sectionsInPlace_MappedQuery2!)).toMatch(/\{ __typename id text \}/);
    expect(flat(docs.sectionsInPlace_MemberQuery!)).toMatch(/\{ __typename done \}/);
    expect(flat(docs.sectionsInPlace_SingleQuery!)).toMatch(/\{ __typename text \}/);
    expect(flat(docs.sectionsInPlace_LoopedQuery!)).toMatch(/\{ __typename text \}/);
    expect(flat(docs.sectionsInPlace_SpreadQuery!)).toContain(
      'fragment sectionsInPlace_Listed_items on Todo { __typename author { __typename name } id }',
    );
    expect(flat(docs.sectionsInPlace_EntriesQuery2!)).toMatch(/\{ __typename text \}/);
    expect(flat(docs.sectionsInPlace_ValuesQuery!)).toMatch(/\{ __typename done \}/);
    expect(flat(docs.sectionsInPlace_TupleQuery!)).toMatch(/\{ __typename text \}/);
    expect(flat(docs.sectionsInPlace_ConstedQuery!)).toMatch(/\{ __typename text \}/);
  });
  it('selects the fields a map of names to keys beside the rows names (chart.js parsing), and says a field a default key may read', () => {
    // Was: TACTIQL1352 at the chart for every one, and nothing selected: the rows sit in objects the code made, and the walk
    // stopped at them, so `parsing` beside them was never read. Unparsed, Plain and ChartWide are said as before (no map
    // beside the rows); Classes too (a map of other strings, no key place). Defaulted: Sample has a field `x` the map leaves
    // out, which the chart may read by its default key.
    expect(errors('chartParsing.tsx')).toEqual([
      '24:70 TACTIQL1019',
      '28:70 TACTIQL1013',
      '34:21 TACTIQL1352',
      '38:21 TACTIQL1352',
      '42:63 TACTIQL1352',
      '48:21 TACTIQL1352',
      '54:60 TACTIQL1352',
    ]);
    const said = compile('chartParsing.tsx').diagnostics.filter((diagnostic) => diagnostic.severity === 'error');
    expect(said.find((diagnostic) => diagnostic.line === 54)!.message).toContain(
      'Cannot tell whether "Bar" reads "x" on "samples"',
    );
    const docs = reportedDocuments('chartParsing.tsx');
    expect(flat(docs.chartParsing_ParsedQuery!)).toMatch(/todos \{ __typename done text \}/);
    expect(flat(docs.chartParsing_PathQuery!)).toMatch(/todos \{ __typename author \{ __typename name \} done \}/);
    expect(flat(docs.chartParsing_CalledQuery!)).toMatch(/todos \{ __typename text \}/);
    expect(flat(docs.chartParsing_MisspeltQuery!)).toMatch(/todos \{ __typename done \}/);
    expect(flat(docs.chartParsing_ClassesQuery!)).toMatch(/todos \{ __typename \}/);
    expect(flat(docs.chartParsing_DefaultedQuery!)).toMatch(/samples \{ __typename y \}/);
    expect(flat(docs.chartParsing_CoveredQuery!)).toMatch(/samples \{ __typename x y \}/);
  });
  it('selects the fields a list of names beside the rows names, a key object names, and a path written as a list (papaparse fields, Fuse keys)', () => {
    // Was: Columns TACTIQL1352 (nothing beside the rows named a field) and Weighted silent, nothing selected for either.
    // NamedLater and PathLater (a key object's name known only when the program runs): was silent; said once each, by the
    // rule for strings a package reads the rows by (see `childColumns`).
    expect(errors('keysBeside.tsx')).toEqual(['18:49 TACTIQL1352', '22:49 TACTIQL1352']);
    const said = compile('keysBeside.tsx').diagnostics.filter((diagnostic) => diagnostic.severity === 'error');
    expect(said.map((diagnostic) => diagnostic.recipe)).toEqual([
      'plain-rows-that-name-the-fields',
      'plain-rows-that-name-the-fields',
    ]);
    expect(said[1]!.message).toContain(`"['author', field]" is not known until the program runs`);
    const docs = reportedDocuments('keysBeside.tsx');
    expect(docs.keysBeside_ColumnsQuery).toMatch(/\bdone\b[^}]*\btext\b/);
    expect(flat(docs.keysBeside_WeightedQuery!)).toMatch(/author \{ __typename name \}[^}]*\btext\b/);
    // A package's class under another name (`const Search = Finder`): its keys select as by its own name.
    expect(flat(docs.keysBeside_RenamedQuery!)).toMatch(/todos \{ __typename done \}/);
  });
  it('does not take a handler beside the rows for how a package reads them (Formik onSubmit), and does take a function that returns what it shows', () => {
    // Was: Handler silent, with only what onSubmit reads selected. Fields selects what its child names (see `childColumns`).
    expect(errors('handlerBeside.tsx')).toEqual(['8:31 TACTIQL1352']);
    const handler = compile('handlerBeside.tsx').diagnostics.find((diagnostic) => diagnostic.line === 8)!;
    expect(handler.message).toContain('Cannot tell which fields "Form" reads on "todo"');
    expect(handler.message).toContain('{ <field>: todo.<field> }');
    const docs = reportedDocuments('handlerBeside.tsx');
    expect(docs.handlerBeside_FieldsQuery).toMatch(/\bdone\b[^}]*\btext\b/);
    expect(docs.handlerBeside_RenderedQuery).toMatch(/\btext\b/);
  });

  it('walks a grid declared as a const typed by its call signatures as a package component, and says a whole-props spread once (MUI X)', () => {
    const docs = documents('wideGrid.tsx');
    const fields = (name: string) =>
      docs[`wideGrid_${name}Query`]!.replace(/^query \w+|__typename|todos_\w+:|todos\([^)]*\)/g, '')
        .replace(/\s+/g, ' ')
        .trim();
    expect(errors('wideGrid.tsx')).toEqual([]);
    expect(Object.fromEntries(exported('wideGrid.tsx').map((name) => [name, fields(name)]))).toEqual({
      Held: '{ { done text } }',
      Inline: '{ { done } }',
    });
    expect(errors('wideGridErrors.tsx')).toEqual(['7:30 TACTIQL1007']);
  });

  it('selects what a cell function reads of a row the library types with a type over it (Readonly, Partial, R & {}, Simplify)', () => {
    // Was: nothing, and nothing said, for each mapped one: a mapped type over the row was not taken for the row.
    const docs = documents('libraryMarkers.tsx');
    const fields = (name: string) =>
      docs[`libraryMarkers_${name}Query`]!.replace(/^query \w+|__typename|todos_\w+:|todos\([^)]*\)/g, '')
        .replace(/\s+/g, ' ')
        .trim();
    expect(errors('libraryMarkers.tsx')).toEqual([]);
    expect(Object.fromEntries(exported('libraryMarkers.tsx').map((name) => [name, fields(name)]))).toEqual({
      Readonly: '{ { text } }',
      Partial: '{ { done } }',
      Empty: '{ { text } }',
      Simplify: '{ { done } }',
      Picked: '{ { text } }',
      Masked: '{ { text } }',
    });
  });

  it('selects the fields a package element given rows and its children name, once everything handed to them is accounted for (children as columns)', () => {
    // Was TACTIQL1352 for each (recharts' `<XAxis dataKey="text">` in a `<BarChart data>`, PrimeReact's `<Column field>` in a
    // `<DataTable value>`). Each prop is told by its type and value, never by its name (children-columns.ts, rules 1-8).
    const fields = (file: string, prefix: string) => {
      const docs = documents(file);
      return Object.fromEntries(
        exported(file).map((name) => [
          name,
          [
            ...new Set(
              docs[`${prefix}_${name}Query`]!.replace(/^query \w+|__typename|todos?\([^)]*\)|todos?_\w+/g, '').match(
                /\b[a-z]\w*\b/g,
              ),
            ),
          ]
            .filter((field) => field !== 'id')
            .sort(),
        ]),
      );
    };
    expect(errors('childColumns.tsx')).toEqual([]);
    expect(fields('childColumns.tsx', 'childColumns')).toEqual({
      ChartOfTodos: ['done', 'text'],
      TableOfTodos: ['author', 'name', 'text'],
      TableProps: ['author', 'done', 'name', 'text'],
      SortByUnion: ['done', 'text'],
      Filtered: ['author', 'done', 'name', 'text'],
      Inert: ['text'],
      Functions: ['text'],
      DomProps: ['text'],
      MappedColumns: ['done', 'text'],
      MappedSeries: ['done', 'tags'],
    });
    // A key known only when the program runs: TACTIQL1013 at it. Anything else not accounted for keeps the table's
    // TACTIQL1352, which names it: a string known only at run time at a prop that is no key, a list or object handed in,
    // a function that reads a row, a spread it cannot read, a component of this project among the columns.
    expect(errors('childColumnsErrors.tsx')).toEqual([
      '10:22 TACTIQL1013',
      '16:86 TACTIQL1013',
      '23:23 TACTIQL1352',
      '32:23 TACTIQL1352',
      '41:23 TACTIQL1352',
      '50:23 TACTIQL1352',
      '59:23 TACTIQL1352',
      '68:23 TACTIQL1352',
      '76:28 TACTIQL1352',
      '85:23 TACTIQL1352',
    ]);
    const said = (line: number) =>
      compile('childColumnsErrors.tsx').diagnostics.find((diagnostic) => diagnostic.line === line)!.message;
    expect(said(10)).toContain('<Column field={name}> names one by a value not known until the program runs');
    expect(said(23)).toContain(
      'and <DataTable sortField={by}> may name a field by a value known only when the program runs',
    );
    expect(said(50)).toContain('and <Column body={(row) => row.tags.length}> is a function it calls with a row');
    // Its parameter left untyped, typed any by the library: said in one line (the event of line 59 is typed).
    expect(said(50)).toContain(
      'Its parameter "row" has no type, so the library types it any and nothing ties it to these rows.',
    );
    expect(said(59)).not.toContain('has no type');
    expect(said(59)).toContain(
      'and <DataTable onRowClick={(event) => console.log(event.data.text)}> is a function it calls with a row',
    );
    expect(said(76)).toContain('and <Column {...column}> hands it props the compiler cannot read');
    expect(said(85)).toContain('and <DoneColumn> is a component of this project the library may hand rows to');
  });

  it('takes a string or an element at a prop that also takes a function of the rows for what is shown, no key', () => {
    // Was TACTIQL1013 at PrimeReact's `footer={`In total there are ${n} issues.`}` (and nothing selected), and a field
    // selected for `footer="done"`: `ReactNode | ((options: Options<TValue>) => ReactNode)` holds a string beside a function
    // the table calls with the rows' type in it, which was taken for a name of a field (as lodash's `iteratee?: string`).
    expect(errors('renderedSlot.tsx')).toEqual([]);
    const docs = documents('renderedSlot.tsx');
    expect(
      Object.fromEntries(
        exported('renderedSlot.tsx').map((name) => [
          name,
          /\{ __typename ([^{}]*?) \}/.exec(docs[`renderedSlot_${name}Query`]!.replace(/\s+/g, ' '))?.[1],
        ]),
      ),
    ).toEqual({
      FooterTemplate: 'text',
      FooterConst: 'text',
      HeaderElement: 'text',
      HeaderConst: 'text',
      FooterEither: 'text',
    });
  });

  it('follows a function handed to a package element or its children as called with a row where the app types its parameter as one', () => {
    // Was TACTIQL1352 at the table, with TACTIQL1001 at each read of the parameter: PrimeReact types `body`'s row any, so
    // nothing but the app's annotation ties it to the rows.
    expect(errors('annotatedRows.tsx')).toEqual([]);
    const docs = documents('annotatedRows.tsx');
    expect(
      Object.fromEntries(
        exported('annotatedRows.tsx').map((name) => [
          name,
          docs[`annotatedRows_${name}Query`]!.replace(/\s+/g, ' ')
            .trim()
            .replace(/^.*?\{ __typename /, '')
            .replace(/ \} \}$/, ''),
        ]),
      ),
    ).toEqual({
      Body: 'tags text',
      BodyConst: 'done text',
      BodyPicked: 'done text',
      RowEvent: 'author { __typename name } text',
      ChartKey: 'tags',
    });
    // Left untyped, typed so no row fits, typed unknown: the table's TACTIQL1352 names it; untyped and reading a field of
    // the rows, it says to type it as a row (`type-the-row`).
    const result = compile('annotatedRowsErrors.tsx');
    expect(
      failures(result.diagnostics).map((diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code}`),
    ).toEqual(['20:54 TACTIQL1001', '9:23 TACTIQL1352', '18:23 TACTIQL1352', '27:23 TACTIQL1352']);
    const untyped = result.diagnostics.find((diagnostic) => diagnostic.line === 9)!;
    expect(untyped.recipe).toBe('type-the-row');
    expect(untyped.message).toContain(
      'Type it as a row, (todo: Todo) => todo.tags.length, and what it reads is selected; or hand it plain rows',
    );
    expect(result.diagnostics.find((diagnostic) => diagnostic.line === 18)!.message).toContain(
      'and <Column body={(board: Board) => board.name}> is a function it calls with a row',
    );
    // Beside a label known only at run time (libraryKeysLabels.tsx), each rule says what it says alone: the label at a
    // member typed plain string is TACTIQL1352, and what the typed function reads is selected.
    expect(errors('annotatedRowsLabels.tsx')).toEqual(['10:100 TACTIQL1352', '13:77 TACTIQL1352']);
    const labelled = reportedDocuments('annotatedRowsLabels.tsx');
    expect(
      Object.fromEntries(
        exported('annotatedRowsLabels.tsx').map((name) => [
          name,
          [
            ...new Set(
              labelled[`annotatedRowsLabels_${name}Query`]!.replace(
                /^query \w+|__typename|todos?\([^)]*\)|todos?_\w+/g,
                '',
              ).match(/\b[a-z]\w*\b/g),
            ),
          ].sort(),
        ]),
      ),
    ).toEqual({
      GridTyped: ['done', 'text'],
      SortTyped: ['done', 'id', 'text'],
      GridWritten: ['tags', 'text'],
      TableTyped: ['tags', 'text'],
    });
  });

  it('takes what a library hands a function as a value where it is only formatted or handed to a built-in that converts it', () => {
    // Was TACTIQL1352 at the chart for each: recharts types a tick formatter's value any, and `v.toFixed(1)` or
    // `new Date(v)` was taken to read into a row. On a row, a member no field is named by is undefined: no field is missed.
    expect(errors('tickValues.tsx')).toEqual([]);
    const docs = documents('tickValues.tsx');
    expect(
      Object.fromEntries(
        exported('tickValues.tsx').map((name) => [
          name,
          docs[`tickValues_${name}Query`]!.replace(/\s+/g, ' ')
            .trim()
            .replace(/^.*?\{ __typename /, '')
            .replace(/ \} \}$/, ''),
        ]),
      ),
    ).toEqual({ ToFixed: 'done text', DateString: 'done text', Formatted: 'done text', RowDate: 'done text' });
    // A field named on the value (`new Date(todo.text)`, untyped: type it as a row), a member that hands it or its keys
    // back, a key in brackets, a function handed to a member, a function that is no built-in: read, and said.
    const result = compile('tickValuesErrors.tsx');
    expect(
      failures(result.diagnostics).map((diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code}`),
    ).toEqual([
      '11:21 TACTIQL1352',
      '18:21 TACTIQL1352',
      '25:21 TACTIQL1352',
      '32:21 TACTIQL1352',
      '39:21 TACTIQL1352',
    ]);
    expect(result.diagnostics.find((diagnostic) => diagnostic.line === 11)!.recipe).toBe('type-the-row');
  });

  it('looks for a row a component of the project handed to a chart may be given only in the props it destructures where it is declared', () => {
    // Was TACTIQL1352 for each: every prop of the tooltip's type looked into, `content` (an element of unknown props) among them.
    expect(errors('childColumnsTooltip.tsx')).toEqual([]);
    const docs = documents('childColumnsTooltip.tsx');
    expect(
      exported('childColumnsTooltip.tsx').filter(
        (fn) => !/\btext\b/.test(docs[`childColumnsTooltip_${fn}Query`] ?? ''),
      ),
    ).toEqual([]);
    expect(exported('childColumnsTooltip.tsx')).toEqual(['NamesActive', 'NamesActiveDefault', 'MemoNamesActive']);
    // A prop it names that can hold a row (`payload`, defaulted, handed on), or props looked into whole: by name, with a
    // rest element or `arguments`, a class, `forwardRef(...)`, a wrapper of this project. Each named in the chart's 1352.
    const result = compile('childColumnsTooltipErrors.tsx');
    expect(failures(result.diagnostics).map((diagnostic) => `${diagnostic.line} ${diagnostic.code}`)).toEqual([
      '17 TACTIQL1352',
      '23 TACTIQL1352',
      '34 TACTIQL1352',
      '41 TACTIQL1352',
      '50 TACTIQL1352',
      '58 TACTIQL1352',
      '67 TACTIQL1352',
      '77 TACTIQL1352',
      '85 TACTIQL1352',
      '91 TACTIQL1352',
      '100 TACTIQL1352',
    ]);
    const tags = [
      'Payload',
      'PayloadDefault',
      'HandsOn',
      'Tracks',
      'ByName',
      'Rest',
      'Args',
      'Classed',
      'MemoPayload',
      'Forwarded',
      'Wrapped',
    ];
    for (const [index, diagnostic] of failures(result.diagnostics).entries()) {
      expect(diagnostic.message).toContain(
        `<Tooltip content={<${tags[index]} />}> is a component of this project the library may hand rows to`,
      );
    }
  });

  it('a grid or chart of a package given rows whole selects the fields its columns name written out, or says it cannot (antd, MUI X, recharts)', () => {
    // Was TACTIQL1055 at every such element on main; then, once a const declared without a value counted as the component
    // its type names (recharts 3's), MuiDynamic, ChartsMapped and ChartsAlone selected nothing and said nothing.
    const name = 'libraryGrids.tsx';
    const found = errors(name);
    // ChartsMapped (was TACTIQL1352): a chart's children mapped over a list written in this module name their keys by
    // its items' strings, and those select (children as columns).
    expect(found.filter((each) => /^(4[2-9]|5\d|6\d):/.test(each))).toEqual([
      '45:79 TACTIQL1352',
      '49:98 TACTIQL1013',
      '63:26 TACTIQL1352',
    ]);
    const docs = reportedDocuments(name);
    expect(docs.libraryGrids_ChartsMappedQuery).toMatch(/\btext\b/);
    expect(
      ['AntdInline', 'MuiInline', 'MuiMixed'].filter((fn) => !/\btext\b/.test(docs[`libraryGrids_${fn}Query`] ?? '')),
    ).toEqual([]);
    // A header that happens to name a field (`headerName: 'done'`) selects it: fetched and not read, at worst.
    expect(docs.libraryGrids_MuiHeaderQuery).toMatch(/\bdone\b/);
    // Columns written empty read nothing, and say nothing.
    expect(docs.libraryGrids_AntdEmptyQuery).not.toMatch(/\btext\b/);
    expect(found.filter((each) => each.startsWith('32:'))).toEqual([]);
  });

  it('a const of columns the walk does not open, or one a call makes, is said where it is handed (TACTIQL1352, its functions and strings in one)', () => {
    // A const of this module the grid may write (see the host's listWriter) or of another module, and a call's result:
    // their strings and functions are not seen. A const of columns written in this module or another (AntdConst,
    // MuiConst, AntdImported) is opened as written and selects the field it names (were TACTIQL1352, and TACTIQL1001 for
    // AntdImported); another module's list is said once, TACTIQL1055, for the functions its items may hold.
    expect(errors('libraryGrids.tsx').filter((each) => /^(1\d|2\d|41):/.test(each))).toEqual([
      '24:72 TACTIQL1352',
      '24:72 TACTIQL1001',
      '28:72 TACTIQL1055',
    ]);
    const selected = reportedDocuments('libraryGrids.tsx');
    for (const name of ['AntdConst', 'MuiConst', 'AntdImported'])
      expect(selected[`libraryGrids_${name}Query`]).toMatch(/\btext\b/);
    // The functions antd calls with the rows (render) and the strings that name fields (dataIndex), said once.
    const message = compile('libraryGrids.tsx').diagnostics.find((diagnostic) => diagnostic.line === 24)!.message;
    expect(message).toMatch(/\brender\b/);
    expect(message).toMatch(/\bdataIndex\b/);
    // Columns made out of sight (24, `columns={makeColumns()}`): not schema data, so the advice and the recipe say to write
    // the function where its code is seen first (was the fallback, "Receive the data as a parameter").
    const made = failures(compile('libraryGrids.tsx').diagnostics).find(
      (diagnostic) => diagnostic.line === 24 && diagnostic.code === 'TACTIQL1001',
    )!;
    expect(made.message).toContain(
      'so it may return data from anywhere. Write the function where the compiler sees its code (inline, or declared with its body in the project), or read the data',
    );
    expect(made.recipe).toBe('write-the-function-inline');
  });

  it('a table drawn by a call follows a column function written in the call, and says columns another call makes (TACTIQL1352)', () => {
    // Was: `renderTable({ rows, columns: columnsOf<Todo>() })` selected nothing and said nothing: a function typed in place
    // (`cell?: (row: T) => unknown`) was not seen to take the rows.
    expect(errors('libraryCall.ts')).toEqual(['11:73 TACTIQL1352']);
    expect(reportedDocuments('libraryCall.ts').libraryCall_CallInlineQuery).toMatch(/\btext\b/);
  });

  it('selects a key a library names through a type parameter constrained to an item of the data (ramda pluck, library sweep R3)', () => {
    // Was: `pluck('text', todos)` selected no text and said nothing.
    expect(errors('libraryTied.ts')).toEqual([]);
    expect(documents('libraryTied.ts').libraryTied_PluckQuery).toMatch(/\btext\b/);
  });

  it('selects what columns the code makes name or read of the rows, and says where a column hands a row on (merge-21 #2)', () => {
    // Was (9787e5e3, on TanStack Table and lodash in an app on GitHub's schema): an `accessorFn` in a const or written in
    // the call, and `map(todos, 'author.name')`, selected nothing and said nothing; columns made in `useMemo` or by a
    // helper's calls were TACTIQL1001 at `columns`.
    const docs = documents('libraryColumnsMade.tsx');
    const fields = (name: string) =>
      new Set(
        docs[`libraryColumnsMade_${name}Query`]!.replace(/^query \w+|__typename|todos?\([^)]*\)|todos?_\w+/g, '').match(
          /\b[a-z]\w*\b/g,
        ),
      );
    expect(errors('libraryColumnsMade.tsx')).toEqual([]);
    expect(
      Object.fromEntries(
        exported('libraryColumnsMade.tsx').map((name) => [
          name,
          [...fields(name)].filter((field) => field !== 'id').sort(),
        ]),
      ),
    ).toEqual({
      FnColumn: ['done'],
      ModuleColumnsRowId: ['author', 'done', 'name'],
      InlineFnColumn: ['author', 'name'],
      MemoColumns: ['done', 'text'],
      HelperKeys: ['done', 'text'],
      MappedPath: ['author', 'name'],
    });
    // A column's function that hands the row on whole: TACTIQL1001 at the row, with plain rows.
    expect(errors('libraryColumnsMadeErrors.tsx')).toEqual(['8:85 TACTIQL1001']);
    const handedOn = compile('libraryColumnsMadeErrors.tsx').diagnostics[0]!;
    expect(handedOn.message).toContain('"todo" is an item of "[...todos]" that "useReactTable" calls');
    expect(handedOn.recipe).toBe('plain-rows');
  });

  it('selects what callbacks of a library read of a row they reach through its types, or says where it goes (TanStack cell, Dec 12)', () => {
    // Was (stack/twentyeight40, on TanStack Table 8 and 9): `cell: (info) => info.row.original.text`, a row taken apart in
    // the parameter, a comparator's rows and the rows of a list in the context selected nothing and said nothing: a read
    // was a path from the parameter (`row.original.text`), whose first name is no field. A second table of the same
    // columns selected nothing either: a function was read for the first call it was handed to; a function declaration
    // named in a column was not opened; and a column helper of the library, handed no data, was taken for a list that
    // keeps data (TACTIQL1001, and TACTIQL1013 for the column it made).
    const docs = documents('libraryCallbackReach.tsx');
    const fields = (name: string) =>
      new Set(
        docs[`libraryCallbackReach_${name}Query`]!.replace(
          /^query \w+|__typename|todos?\([^)]*\)|todos?_\w+/g,
          '',
        ).match(/\b[a-z]\w*\b/g),
      );
    expect(
      Object.fromEntries(exported('libraryCallbackReach.tsx').map((name) => [name, [...fields(name)].sort()])),
    ).toEqual({
      Rendered: ['text'],
      Destructured: ['done'],
      RenderedAgain: ['text'],
      Compared: ['text'],
      Inline: ['author', 'name'],
      Helped: ['text'],
      Named: ['done'],
      Valued: ['done', 'text'],
    });
    // A row handed to a function without a body (TACTIQL1007, said once), the item kept and returned, and items given back
    // to the library as rows (TACTIQL1001).
    expect(errors('libraryCallbackReachErrors.tsx')).toEqual([
      '7:64 TACTIQL1007',
      '15:92 TACTIQL1001',
      '25:69 TACTIQL1001',
    ]);
    expect(
      compile('libraryCallbackReachErrors.tsx').diagnostics.find((diagnostic) => diagnostic.line === 25)!.message,
    ).toContain(
      '"todo.author?.todos" holds data of the items of "todos" that "useGrid" calls "(todo) => todo.author?.todos" with',
    );
  });

  it('takes no helper of a library that code may hand rows to for one that holds none: what is read of the rows it keeps is selected or said (sealedHelper)', () => {
    // Exported, a `let`, handed whole to the project, kept in an object or returned, given rows by a method (also by a
    // spread or a function naming rows outside it, also on what one of its methods returns), made by a project function
    // or with rows: each export selects what it reads, or its read is an error's location or one of its related ones.
    const name = 'sealedHelperKept.tsx';
    const lines = readFileSync(file(name), 'utf8').split('\n');
    const { operations, diagnostics } = compile(name);
    const said = failures(diagnostics).flatMap((diagnostic) => [
      diagnostic.line,
      ...(diagnostic.related ?? []).map((location) => location.line),
    ]);
    const unsaid = exported(name).filter((fn) => {
      const start = lines.findIndex((line) => line.startsWith(`export function ${fn}(`)) + 1;
      const end = lines.indexOf('}', start) + 1;
      const document = operations.find((operation) => operation.name === `sealedHelperKept_${fn}Query`)?.document ?? '';
      return !/\b(?:text|done)\b/.test(document) && !said.some((line) => line > start && line <= end);
    });
    expect(unsaid).toEqual([]);
    expect(exported(name)).toHaveLength(25);
  });
}
