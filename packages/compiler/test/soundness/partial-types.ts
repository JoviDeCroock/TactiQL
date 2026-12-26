/** Parameters and props typed with some of a schema type's fields. Run by `soundness.test.ts`. */
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { Compiler, resolveConfig } from '../../src/index.ts';
import { compileLimit } from '../../../../vitest.shared.ts';
import { file, own } from './projects.ts';
import type { Suite } from './suite.ts';

export function partialTypes(suite: Suite): void {
  const { backend, compile, compilerOf, documents, errors, exported, failures, flat, reportedDocuments, runProgram } =
    suite;

  it('reads through a deep mapped type of the data as reads of the data (immer drafts), not through one that makes a stream of each field, and says a snapshot hook keeps it across renders (valtio)', () => {
    // Was: the draft's reads selected nothing (text, author.name), and the snapshot's read said nothing.
    const docs = reportedDocuments('draftReads.tsx');
    expect(flat(docs.draftReads_TrimmedQuery!)).toMatch(/author \{ __typename name \}[^}]*\bdone\b[^}]*\btext\b/);
    expect(errors('draftReads.tsx')).toContain('26:28 TACTIQL1001');
    // A type that makes a stream of each field (a subscription's fixture) is not the data: no fragment for a prop of it.
    expect(
      [...compilerOf('draftReads.tsx').analyze(file('draftReads.tsx'))!.fragments.values()].map(
        (fragment) => fragment.name,
      ),
    ).not.toContain('draftReads_Streamed_streams');
  });
  it("follows what is read of a package function's result where it gives back its argument's type, and says the data handed to one that does not", () => {
    // One row per function: its errors, or the fields its query selects when it has none.
    const result = compile('passThrough.ts');
    const lines = readFileSync(file('passThrough.ts'), 'utf8').split('\n');
    const starts = exported('passThrough.ts').map(
      (name) => [name, lines.findIndex((line) => line.startsWith(`export function ${name}(`)) + 1] as const,
    );
    const rows = Object.fromEntries(
      starts.map(([name, start], index) => {
        const end = starts[index + 1]?.[1] ?? lines.length + 1;
        const codes = failures(result.diagnostics)
          .filter((diagnostic) => diagnostic.line >= start && diagnostic.line < end)
          .map((diagnostic) => diagnostic.code);
        const document =
          result.operations.find((operation) => operation.name === `passThrough_${name}Query`)?.document ?? '';
        return [name, codes.length > 0 ? codes.join(' ') : flat(document).match(/todos\([^)]*\) \{ ([^}]*) \}/)?.[1]];
      }),
    );
    expect(rows).toEqual({
      KeptObject: '__typename text',
      KeptRecordAny: '__typename text',
      // The row the generated types' aliases changed: TACTIQL1352 when they were interfaces.
      KeptRecordUnknown: '__typename text',
      SavedObject: 'TACTIQL1352',
      HashedObject: 'TACTIQL1352',
    });
  });
  it("follows what a function reads of a schema object inside a prop typed with some of a schema type's fields, and says what to type where the type is all there is", async () => {
    // Was: each component (as written, memo, forwardRef, Omit, Partial, Readonly, an interface extending a Pick, the object
    // field a list, read two deep, handed on to a child or a package) and the parameter's object TACTIQL1001 at
    // `todo.author` and TACTIQL1007 at the element, `author` selected empty. The parameter and the hook were followed.
    expect(errors('pickedProps.tsx')).toEqual([]);
    // (Text between two expressions in JSX that is only a space is dropped, as the run renders it.)
    const rendered: Record<string, string> = {
      Prop: 'todo 1user 1',
      Param: 'todo 1user 1',
      Hook: 'todo 1user 1',
      Memoized: 'todo 1user 1',
      Forwarded: 'todo 1user 1',
      Omitted: 'todo 1user 1',
      Partly: 'todo 1user 1',
      Frozen: 'todo 1user 1',
      Extended: 'todo 1user 1',
      Listed: 'user 1todo 1',
      Deep: 'user 1',
      Child: 'todo 1user 1',
      Packaged: 'todo 1user 1',
      RestPassed: 'todo 1user 1',
      Boxed: 'user 1',
    };
    expect(exported('pickedProps.tsx')).toEqual(Object.keys(rendered));
    // The oracle: each renders with what its query fetched, and a read the query does not fetch throws.
    for (const [fn, value] of Object.entries(rendered))
      expect([fn, (await runProgram('pickedProps.tsx', 'pickedProps.tsx', fn)).value]).toEqual([fn, value]);
    // The type states the selection of its other fields: those of the Omit, read or not.
    expect(flat(documents('pickedProps.tsx').pickedProps_RestPassedQuery!)).toMatch(
      /todos\(limit: 14\) \{ __typename author \{ __typename \.\.\.pickedProps_ShowRest_todo_author \} done id text \}/,
    );
    expect(
      compile('pickedPropsErrors.tsx').diagnostics.map(
        (d) => `${d.line}:${d.column} ${d.code}[${d.recipe}] ${d.message}`,
      ),
    ).toEqual([
      expect.stringMatching(
        /^16:27 TACTIQL1001\[type-the-parameter\] Cannot tell where "todo\.author" comes from: "todo" is a parameter of "Row", but it holds the data inside a type of the project's own, .*Type "todo" by the schema type, or by the fields it reads\./,
      ),
      '10:38 TACTIQL1007[type-with-fields] Cannot see what reads the User data passed as "todo": "save" is declared without a body the compiler can see. ' +
        '"todo.author" is the whole User there: type it with only the fields read of it, like author: Pick<User, \'<field>\'> with each field it reads ' +
        'in place of <field>, or pass the data to a component or function defined in this project.',
      expect.stringMatching(
        /^20:21 TACTIQL1007\[type-with-fields\] Cannot see what reads the User data passed as "todo": "Row" does not get a fragment for it: it takes the data inside a type of the project's own, .*"todo\.author" is the whole User there/,
      ),
      '29:26 TACTIQL1016[pick-what-is-read] "rest" is passed as "todo", typed Omit<Todo, \'id\'>, which includes "note": note takes arguments, so the query cannot fetch it as a plain field. ' +
        'Type "todo" by the fields "ShowRest" reads, Pick<Todo, ...>, or leave note out as well: Omit<Todo, \'id\' | \'note\'>.',
      // (Of a union's member: no Pick of one of its types, see unionMembers.tsx.)
      expect.stringMatching(
        /^35:46 TACTIQL1007\[type-each-type\] Cannot see what reads the SearchResult data passed as "result": "keepResult" is declared without a body the compiler can see\. SearchResult can be any of Todo, User/,
      ),
      "43:26 TACTIQL1016[pick-what-is-read] \"rest\" is passed where Omit<Todo, 'author' | 'comments' | 'id'> is expected, which includes \"note\": note takes arguments, so the query cannot fetch it as a plain field. " +
        "Type it by the fields read of it, Pick<Todo, ...>, or leave note out as well: Omit<Todo, 'author' | 'comments' | 'id' | 'note'>.",
    ]);
  });
  it("follows what is read of a prop typed with some of a schema type's fields where the component that gets it hands it on", async () => {
    // Found by the oracle's generated programs. Was, with the prop's object field given a fragment: each compiled with
    // `author { __typename }` and nothing said, so `author.name` was not fetched (Spread: TACTIQL1007 saying "ShowSpread" gets
    // no fragment, though it does); before that, TACTIQL1001 and TACTIQL1007. WholeSpreadAliased (the whole Todo, props spread
    // on to a const naming a wrapped component) selected nothing of what it reads, and said nothing.
    expect(errors('pickedPropsPassedOn.tsx')).toEqual([]);
    const rendered = ['Aliased', 'Labelled', 'Called', 'SpreadAliased', 'Spread', 'WholeSpreadAliased'];
    expect(exported('pickedPropsPassedOn.tsx')).toEqual(rendered);
    // The oracle: each renders with what its query fetched, and a read the query does not fetch throws.
    for (const fn of rendered)
      expect([fn, (await runProgram('pickedPropsPassedOn.tsx', 'pickedPropsPassedOn.tsx', fn)).value]).toEqual([
        fn,
        'todo 1user 1',
      ]);
  });
  it("refuses a prop typed with some of a schema type's fields where its object field is reached by code the compiler does not follow", () => {
    // Found by QA20a. Was, since such a prop's object field got a fragment: each compiled with `author { __typename }` and
    // nothing said, author.name not fetched (the comparator's author.id neither). Before that, refused as now. A library
    // given the prop and a path (a string, an array, after omit, under memo, through a chain after the props are spread),
    // a table's column (a key that is a path, a cell reading the row through a library, an accessor that does): the
    // prop gets no fragment, said where the data is passed (TACTIQL1007). Memo's comparator: its reads (TACTIQL1001); the
    // row it compares keeps its fragment. A class component's field spreading this.props: TACTIQL1001 there. A class
    // component handing the prop from this.props to a component that reads it out of sight: TACTIQL1001 in the class (was
    // nothing, `author { __typename }`, once the prop had no fragment there). A class component handing this.props' data to
    // a library with a path, or to a table whose column key is one: TACTIQL1001 where it is handed (was nothing since such a
    // prop got a fragment, and never refused before: this.props' data typed with some of Todo's fields held no schema data).
    expect(errors('pickedPropsUnfollowed.tsx')).toEqual([
      '81:10 TACTIQL1001',
      '81:39 TACTIQL1001',
      '17:29 TACTIQL1007',
      '23:28 TACTIQL1007',
      '29:30 TACTIQL1007',
      '35:30 TACTIQL1007',
      '40:26 TACTIQL1007',
      '55:25 TACTIQL1007',
      '65:30 TACTIQL1007',
      '76:30 TACTIQL1007',
      '93:40 TACTIQL1001',
      '109:30 TACTIQL1001',
      '124:34 TACTIQL1001',
      '138:32 TACTIQL1001',
      '151:42 TACTIQL1001',
    ]);
    expect(flat(reportedDocuments('pickedPropsUnfollowed.tsx').pickedPropsUnfollowed_PickedComparatorQuery!)).toMatch(
      /fragment pickedPropsUnfollowed_ComparedRow_todo_author on User \{ __typename name \}/,
    );
  });
  it('follows what a function handed to a generic function of the project returns where the body calls it, as data handed at its type parameter', () => {
    // Found by AN's probes (main 0af00860): each compiled clean, the field missing (text of MadeByKey) or nothing said of a
    // read of every field: what `make()` returns inside the function was no data at all where its type is `T`.
    expect(flat(documents('genericMade.tsx').genericMade_MadeByKeyQuery!)).toMatch(
      /todos\(limit: 111\) \{ __typename text \}/,
    );
    expect(errors('genericMadeSaid.tsx')).toEqual([
      '47:29 TACTIQL1351',
      '51:32 TACTIQL1351',
      '55:30 TACTIQL1351',
      '59:29 TACTIQL1351',
      '63:29 TACTIQL1351',
      '67:18 TACTIQL1352',
      '72:32 TACTIQL1351',
      '77:41 TACTIQL1351',
      '81:30 TACTIQL1351',
      '85:29 TACTIQL1351',
      '92:30 TACTIQL1351',
      '97:24 TACTIQL1351',
    ]);
  });
  it('follows schema data handed to a function of the project at a type parameter that names no schema type by what the data is, not by the declared type', () => {
    // Found by AN's probes (main 0af00860): each compiled clean without author.name (without text and done for the pick):
    // the path get reads, the pick, the spread and the awaited value were resolved on T, which has no fields, or on the
    // fields of its bound (`{ id: string }`), also in a class method, a hook, a list or record of T and a component's props.
    const name = 'genericUnbound.tsx';
    const docs = documents(name);
    const fetched = (fn: string) => flat(docs[`genericUnbound_${fn}Query`] ?? '');
    const selects = (fn: string) =>
      fn === 'UnboundPick'
        ? /\btext\b/.test(fetched(fn)) && /\bdone\b/.test(fetched(fn))
        : /author \{ __typename name \}/.test(fetched(fn));
    expect(exported(name).filter((fn) => !selects(fn))).toEqual([]);
    expect(exported(name)).toHaveLength(12);
    // Handed on where every field may be read: said, as where the parameter is typed Todo. Taken in a tuple, a Map or a Set
    // of T, which the compiler does not follow into the body: said (was: clean without author.name).
    expect(
      errors('genericUnboundSent.tsx')
        .map((each) => each.split(' ')[1])
        .sort(),
    ).toEqual(['TACTIQL1007', 'TACTIQL1007', 'TACTIQL1007', 'TACTIQL1351', 'TACTIQL1352', 'TACTIQL1352']);
  });
  it('refuses data whose schema objects a function reads as fragments of their own, handed whole to a package that reads it by a path or a key', () => {
    // Found by AN's probes (main 0af00860): each compiled clean without author.name (without todo.text for the props object):
    // a parameter typed with some of a schema type's fields, or an object holding schema data, gets its members' fragments,
    // and what get, pick or a table's column read below a member was in none. Also where a generic function of the project
    // hands a prop so typed on, said at the prop, and a class component's props so typed (TACTIQL1001). A key that names no
    // such member (`get(row, 'text')`) reads what the type names.
    const name = 'memberPathsHanded.tsx';
    expect(
      compile(name)
        .diagnostics.filter((d) => d.severity === 'error')
        .map((d) => `${d.line}:${d.column} ${d.code}[${d.recipe}]`),
    ).toEqual([
      '13:21 TACTIQL1007[read-by-member]',
      '16:30 TACTIQL1007[read-by-member]',
      '19:21 TACTIQL1007[read-by-member]',
      '22:40 TACTIQL1007[read-by-member]',
      '25:21 TACTIQL1007[read-by-member]',
      '35:40 TACTIQL1007[read-by-member]',
      '43:27 TACTIQL1007[read-by-member]',
      '85:29 TACTIQL1001[function-component]',
    ]);
    // (Reading only fields the type names, the class's twin and `get(row, 'text')` are followed.)
    const docs = reportedDocuments(name);
    expect(flat(docs.memberPathsHanded_MemberPathQuietQuery!)).toMatch(/\btext\b/);
    expect(flat(docs.memberPathsHanded_MemberPathClassTextQuery!)).toMatch(/\bdone\b.*\btext\b/);
  });
  it("refuses a class component's props handed to a function of the project generic in them, given or made by a function it is given", () => {
    // Found by the oracle's generated programs (seed 50, the first). Was: each compiled clean with `todos { __typename }`:
    // the class's props are not followed, and the function's `T` names no field, so nothing read them and nothing was said.
    expect(errors('genericClassProps.tsx')).toEqual(['26:41 TACTIQL1001', '35:35 TACTIQL1001', '40:35 TACTIQL1001']);
  });
  it('refuses such a prop taken out of the props object below a function written above it that hands it on out of sight', () => {
    // Found by AN's probes of group C. Was: each compiled clean with `author { __typename }`, author.name not fetched: the
    // gate looked at a use of the name only once the walk had reached the props taken apart below it.
    expect(errors('pickedPropsAhead.tsx')).toEqual([
      '16:37 TACTIQL1007',
      '28:38 TACTIQL1007',
      '38:38 TACTIQL1007',
      '48:41 TACTIQL1007',
    ]);
  });
  it("refuses memo's comparator reading schema data, and a memo component renamed by a const given a prop it reads out of sight", () => {
    // The comparator, inline, with typed parameters or named, also of memo called by another name: each read (TACTIQL1001),
    // with what to compare instead; one that compares by identity reads nothing. The renamed component: said where the data is passed (TACTIQL1007), naming
    // the call that takes the prop, as for the component by its own name; also where a component hands its own such prop on
    // to it, spread or by name. A class component handing this.props on to a renamed component: TACTIQL1001 in the class.
    // (The last four compiled with nothing said, the renamed component's fragment without author's fields.)
    const diagnostics = compile('memoComparedAliased.tsx').diagnostics.filter((d) => d.severity === 'error');
    expect(diagnostics.map((d) => `${d.line}:${d.column} ${d.code}[${d.recipe}]`)).toEqual([
      '12:23 TACTIQL1001[compare-a-prop]',
      '12:50 TACTIQL1001[compare-a-prop]',
      '20:37 TACTIQL1001[compare-a-prop]',
      '20:58 TACTIQL1001[compare-a-prop]',
      '27:10 TACTIQL1001[compare-a-prop]',
      '27:37 TACTIQL1001[compare-a-prop]',
      '104:23 TACTIQL1001[compare-a-prop]',
      '104:50 TACTIQL1001[compare-a-prop]',
      '52:28 TACTIQL1007[read-in-component]',
      '60:35 TACTIQL1007[read-in-component]',
      '68:26 TACTIQL1007[read-in-component]',
      '71:28 TACTIQL1007[read-in-component]',
      '83:31 TACTIQL1001[function-component]',
      '91:30 TACTIQL1001[function-component]',
    ]);
    expect(diagnostics[4]!.message).toMatch(
      /"sameAuthorId" is memo's comparator, which React calls with the props of "ComparedNamedRow"/,
    );
    expect(diagnostics[8]!.message).toMatch(
      /"AliasedGet" hands "todo" to get\(\) \(memoComparedAliased\.tsx:48:74\), which the compiler does not follow/,
    );
    expect(flat(reportedDocuments('memoComparedAliased.tsx').memoComparedAliased_ComparatorByIdentityQuery!)).toMatch(
      /fragment memoComparedAliased_ComparedSameRow_todo on Todo \{ __typename text \}/,
    );
  });
  it(
    'checks where an imported component reads the result of a getter passed by this screen',
    () => {
      const screen = 'getterScreen.tsx';
      const reader = file('getterReader.tsx');
      const compiler = compilerOf(screen);
      const source = readFileSync(reader, 'utf8');
      const problems = () => failures(compiler.check([file(screen)]).diagnostics);
      // Other reads an untraceable field in this module too, but this screen never renders it.
      expect(problems()).toEqual([]);
      expect(failures(compile(screen).diagnostics)).toEqual([]);
      try {
        compiler.update({
          overlay: { [reader]: source.replace("get() === get() ? 'same' : 'different'", 'get().author?.name') },
        });
        expect(problems()).toMatchObject([{ file: reader, line: 8, code: 'TACTIQL1001', recipe: 'pass-as-parameter' }]);
        expect(failures(compile(screen).diagnostics)).toEqual(problems());
        // Now the component forwards the getter to Other. Only its read matters.
        compiler.update({
          overlay: { [reader]: source.replace("get() === get() ? 'same' : 'different'", 'Other({ get })') },
        });
        expect(problems()).toMatchObject([{ file: reader, line: 4, code: 'TACTIQL1001', recipe: 'pass-as-parameter' }]);
        expect(failures(compile(screen).diagnostics)).toEqual(problems());
      } finally {
        compiler.update({ overlay: { [reader]: source } });
      }
      expect(problems()).toEqual([]);
      expect(failures(compile(screen).diagnostics)).toEqual([]);
    },
    compileLimit(1),
  );

  it('checks indirect memo comparators at the call, also after editing only the imported comparator', () => {
    const name = 'memoIndirect.tsx';
    const helper = file('memoCompare.ts');
    const original = readFileSync(helper, 'utf8');
    const compiler = compilerOf(name);
    const diagnosticLines = () => failures(compile(name).diagnostics).map((d) => [d.line, d.code, d.recipe]);
    // Import, member, conditional, local alias, unknown function and passing the props whole to a library.
    const expected = (edited = false) => [
      ...[12, 14, 15, 20, 22, 23, ...(edited ? [26] : []), 33, 34].map((line) => [
        line,
        'TACTIQL1001',
        'compare-a-prop',
      ]),
      [39, 'TACTIQL1055', 'call-directly'],
      [43, 'TACTIQL1055', 'call-directly'],
      [47, 'TACTIQL1001', 'compare-a-prop'],
      [48, 'TACTIQL1001', 'compare-a-prop'],
    ];
    expect(diagnosticLines()).toEqual(expected());
    const imported = failures(compile(name).diagnostics)[0]!;
    expect(imported.related?.[0]).toMatchObject({ file: helper, line: 6 });
    expect(imported.message).toMatch(/byAuthor.*Text.*identity/);
    // A check of the screen sees the comparator of the component it uses, but
    // none of the other (broken) wrappers in the same module.
    const screen = 'memoScreen.tsx';
    const screenErrors = () => failures(compiler.check([file(screen)]).diagnostics);
    expect(screenErrors()).toEqual([]);
    const first = compile(screen);
    expect(failures(first.diagnostics)).toEqual([]);
    expect(first.depends.files).toContain(helper);
    try {
      compiler.update({
        overlay: { [helper]: original.replace('before.todo === after.todo', 'before.todo.done === after.todo.done') },
      });
      expect(screenErrors()).toMatchObject([{ file: file(name), line: 26, recipe: 'compare-a-prop' }]);
      expect(failures(compile(screen).diagnostics)).toEqual(screenErrors());
      expect(diagnosticLines()).toEqual(expected(true));
      compiler.update({
        overlay: { [helper]: original.replace('return before === after', 'return before.done === after.done') },
      });
      expect(screenErrors()).toMatchObject([{ file: file(name), line: 49, recipe: 'compare-a-prop' }]);
      expect(failures(compile(screen).diagnostics)).toEqual(screenErrors());
    } finally {
      compiler.update({ overlay: { [helper]: original } });
    }
    expect(diagnosticLines()).toEqual(expected());
    expect(screenErrors()).toEqual([]);
    expect(errors(screen)).toEqual([]);
  });
  it("follows or refuses a prop typed with some of a schema type's fields inside a package's type, a declaration file's, a container's or a library's", async () => {
    // Fixtures for a check that skips the types of libraries, which cannot hold the app's data: each of these holds it,
    // and a check that took one of them for a library's would leave author.name out of the query and say nothing.
    // Followed: a props type of a workspace package linked into node_modules and read through its declarations, an
    // installed package's generic given the app's type, the app's own declaration file, props with a library's
    // HTMLAttributes (an interface that extends them, an intersection with them).
    expect(errors('pickedPropsInTypes.tsx')).toEqual([]);
    const followed = ['Workspace', 'Installed', 'Declared', 'Extending', 'Intersected'];
    expect(exported('pickedPropsInTypes.tsx')).toEqual(followed);
    for (const fn of followed)
      expect([fn, (await runProgram('pickedPropsInTypes.tsx', 'pickedPropsInTypes.tsx', fn)).value]).toEqual([
        fn,
        'todo 1user 1',
      ]);
    // Refused, at the read and where the data is passed (a class component's, at the read): a list, a tuple, a map or a
    // promise of it, a class component's props.
    expect(errors('pickedPropsInTypesRefused.tsx')).toEqual([
      '10:67 TACTIQL1001',
      '18:29 TACTIQL1001',
      '27:27 TACTIQL1001',
      '36:30 TACTIQL1001',
      '46:28 TACTIQL1001',
      '14:29 TACTIQL1007',
      '22:25 TACTIQL1007',
      '31:29 TACTIQL1007',
      '40:29 TACTIQL1007',
    ]);
    // The workspace package with symlinks kept, so that its declarations' path is under node_modules (tsconfig.symlinks.json).
    const kept = await Compiler.create(
      resolveConfig({
        root: own,
        schema: 'schema.graphql',
        tsconfig: 'tsconfig.symlinks.json',
        backend,
        keyFields: false,
      }),
    );
    try {
      const result = kept.transform(file('pickedPropsInTypes.tsx'))!;
      expect(failures(result.diagnostics)).toEqual([]);
      const workspace = flat(
        result.operations.find((operation) => operation.name === 'pickedPropsInTypes_WorkspaceQuery')!.document,
      );
      expect(workspace).toMatch(
        /author \{ __typename \.\.\.pickedPropsInTypes_WorkspaceCard_todo_author \}.*fragment pickedPropsInTypes_WorkspaceCard_todo_author on User \{ __typename name \}/,
      );
    } finally {
      kept.close();
    }
  });
}
