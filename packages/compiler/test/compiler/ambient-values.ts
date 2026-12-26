/** Values every query can compute (signals, contexts, module consts), and contexts that hold data. Run by `compiler.test.ts`. */
import { readFileSync } from 'node:fs';
import { beforeAll, expect, it } from 'vitest';
import { why, type Compiler, type Diagnostic } from '../../src/index.ts';
import { file, type Suite } from './suite.ts';

export function ambientValues(suite: Suite): void {
  let compiler: Compiler;
  let native: Compiler;
  beforeAll(() => {
    compiler = suite.compiler;
    native = suite.native;
  });
  const { checkProject } = suite;

  it('treats signals as state: known when the query starts, and written in handlers and effects after rendering', () => {
    const result = compiler.transform(file('signals/signals.tsx'))!;
    expect(result.diagnostics).toEqual([]);
    const variables = Object.fromEntries(
      result.operations.map((operation) => [
        operation.name,
        operation.variables.map((variable) => `$${variable.name} = ${variable.expr}`),
      ]),
    );
    expect(variables).toEqual({
      // Named after the signal.
      signals_CursorQuery: ['$cursor = cursor.value'],
      signals_MoreCommentsQuery: ['$id = id', '$first = first.value'],
      signals_ReceivedQuery: ['$id = id.value', '$trimmed = trimmed.value', '$id_2 = id.peek()'],
      signals_DetailsQuery: ['$details = !!(details.value)'],
      signals_ModuleQuery: ['$limit = limit.value', '$doubled = doubled.peek()', '$shown = !!(shown.value)'],
    });
    // A signal guard is decided as the query starts.
    expect(result.operations.find((operation) => operation.name === 'signals_DetailsQuery')!.document).toContain(
      'text @include(if: $details)',
    );
    // A write while rendering (directly, or in a function called then or handed to code
    // out of sight) is still stale, and only signals re-render: a plain `value` is not one.
    const { diagnostics } = compiler.transform(file('signals/signalErrors.tsx'))!;
    // Reported at the write, with the argument it makes stale as related.
    expect(diagnostics.map((diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code}`)).toEqual([
      '10:3 TACTIQL1004',
      '18:5 TACTIQL1004',
      '29:5 TACTIQL1004',
      '41:30 TACTIQL1004',
      '56:3 TACTIQL1004',
      '62:3 TACTIQL1004',
      '70:3 TACTIQL1004',
    ]);
    expect(
      diagnostics.map((diagnostic) => diagnostic.related?.map((related) => `${related.line}:${related.column}`)),
    ).toEqual([['11:34'], ['22:31'], ['33:58'], ['42:29'], ['57:31'], ['63:31'], ['71:31']]);
    expect(diagnostics[0]!.message).toContain('`first.value = 2` at line 10 changes "first.value"');
    // A computed is what the signals it reads hold, through computeds of computeds too.
    expect(diagnostics[4]!.message).toContain(
      '`base.value = 6` at line 56 changes "base.value", which "total.value" is computed from, after that',
    );
    expect(diagnostics[5]!.message).toContain('changes "step.value", which "doubled.peek()" is computed from');
  });

  it('computes ambient values (module consts, signals, contexts) of fragments where each query starts', () => {
    const result = compiler.transform(file('ambient/List.tsx'))!;
    expect(result.diagnostics).toEqual([]);
    const [list] = result.operations;
    // No prop on the way: Row passes the todo and nothing else.
    expect(list!.variables.map((variable) => `$${variable.name}: ${variable.type} = ${variable.expr}`)).toEqual([
      '$locale: String = locale.value',
      '$avatar: Int! = sizes.avatar',
      "$first: Int = settings.locale === 'en' ? 2 : 3",
      '$detailed: Boolean! = !!(detailed)',
    ]);
    expect(list!.document).toMatch(/note_\w{8}: note\(locale: \$locale\)/);
    expect(list!.document).toContain('tags @include(if: $detailed)');
    // The owner computes them with its own names for what they read, importing those.
    expect(result.code).toContain(
      'import { locale as $tactiql_locale, sizes as $tactiql_sizes, LocaleContext as $tactiql_LocaleContext } from "./session";',
    );
    expect(result.code).toContain(
      'startQuery($tactiql_ambient_ListQuery, { locale: $tactiql_locale.value, avatar: $tactiql_sizes.avatar, ' +
        "first: (useContext($tactiql_LocaleContext)).locale === 'en' ? 2 : 3, detailed: !!((useContext($tactiql_LocaleContext)).detailed) })",
    );
    // In its own module, a binding needs no export and no import.
    const same = compiler.transform(file('ambient/Themed.tsx'))!;
    expect(same.diagnostics).toEqual([]);
    expect(same.code).toContain('startQuery($tactiql_Themed_SameModuleQuery, { theme: theme.value })');
    expect(same.code).not.toContain('import { theme');
    // The native document uses the operation's variables in the fragments, not arguments.
    const nativeList = native.transform(file('ambient/List.tsx'))!;
    expect(nativeList.diagnostics).toEqual([]);
    expect(nativeList.operations[0]!.persistedDocument).toContain(
      'query ambient_ListQuery($locale: String, $avatar: Int!, $first: Int, $detailed: Boolean!)',
    );
    // A hook's caller: merged into the hook's query, computed where it starts.
    const hooks = compiler.transform(file('ambient/hooks.tsx'))!;
    const useTodos = hooks.operations.find((operation) => operation.name === 'hooks_useTodosQuery')!;
    // Its condition on a context member too: an `@include` the hook's query computes where it starts.
    expect(useTodos.variables.map((variable) => `$${variable.name} = ${variable.expr}`)).toEqual([
      '$locale = locale.value',
      '$detailed = !!(detailed)',
    ]);
    expect(useTodos.document).toContain('tags @include(if: $detailed)');
    // A definition's reader: a signal is evaluated when the definition runs, a context cannot be.
    const page = hooks.operations.find((operation) => operation.name === 'hooks_pageQuery')!;
    expect(page.variables.map((variable) => `$${variable.name} = ${variable.expr}`)).toEqual([
      '$after = $tactiql_param',
      '$locale = locale.value',
    ]);
    expect(hooks.diagnostics.map((diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code}`)).toEqual(
      ['19:113 TACTIQL1138'],
    );
  });

  it('computes an ambient value next to a prop, through a render callback that forwards only the prop', () => {
    const result = compiler.transform(file('ambient/Shop.tsx'))!;
    expect(result.diagnostics).toEqual([]);
    expect(result.operations[0]!.variables.map((variable) => `$${variable.name} = ${variable.expr}`)).toEqual([
      '$first = first',
      '$locale = locale.value',
    ]);
    expect(result.code).toContain('startQuery($tactiql_ShopQuery, { first: first, locale: $tactiql_locale.value })');
    expect(result.code).toContain('renderItem={(todo) => <Card todo={todo} first={first} />}');
  });

  it('adds what readers of a context read to the query of every provider, through objects, render props and fragment props', () => {
    const app = compiler.transform(file('context/App.tsx'))!;
    expect(app.diagnostics).toEqual([]);
    const [session, page] = app.operations;
    // Three readers in two modules (useContext, use, a Consumer render prop), merged into the provider's query.
    expect(session!.document).toMatchInlineSnapshot(`
      "query AppQuery($size: Int!) {
        viewer {
          __typename
          avatar_6d967d89: avatar(size: $size)
          id
          name
          todos {
            __typename
          }
        }
      }
      "
    `);
    expect(session!.fragments.map((fragment) => fragment.name).sort()).toEqual([
      'Header_ViewerContext_viewer',
      'Menu_Badge_ViewerContext_viewer',
      'Menu_ViewerContext_viewer',
    ]);
    // A reader's ambient argument is computed where the provider's query starts.
    expect(session!.variables.map((variable) => `$${variable.name} = ${variable.expr}`)).toEqual([
      "$size = locale.value === 'en' ? 32 : 48",
    ]);
    // A provider whose value is a prop that is a fragment: the reader's fields go into that fragment.
    expect(page!.document).toContain('fragment App_Tabs_todo on Todo {\n  __typename\n  text\n}');
    // Readers compile on their own, and rewrite their reads like any other.
    const header = compiler.transform(file('context/Header.tsx'))!;
    expect(header.diagnostics).toEqual([]);
    expect(header.code).toContain('session?.viewer?.avatar_6d967d89');
    expect(compiler.transform(file('context/Menu.tsx'))!.diagnostics).toEqual([]);
    // Editing a reader recompiles the modules of the providers' queries.
    expect(compiler.dependentsOf(file('context/Header.tsx'))).toEqual([file('context/App.tsx')]);
    expect(app.dependencies).toEqual(expect.arrayContaining([file('context/Header.tsx'), file('context/Menu.tsx')]));
    // A reader with no provider anywhere compiles: it reads the default, and nothing is selected for it.
    expect(compiler.transform(file('state.tsx'))!.diagnostics.map((diagnostic) => diagnostic.column)).not.toContain(47);
  });

  it('follows the function a consumer is given to its code, or says it cannot', () => {
    const named = compiler.transform(file('context/consumers/Named.tsx'))!;
    expect(named.diagnostics).toEqual([]);
    const [app] = named.operations;
    // A declaration, a const, a local function, useCallback, useMemo, an import, both branches, the children attribute.
    expect(app!.fragments.map((fragment) => fragment.name).sort()).toEqual(
      expect.arrayContaining([
        'Named_large_user',
        'Named_renderId_user',
        'Named_renderName_user',
        'Named_sessionName_viewer',
        'Named_small_user',
        'render_renderAuthor_user',
      ]),
    );
    for (const size of [1, 2, 3, 4, 5, 6]) expect(app!.document).toContain(`avatar(size: ${size})`);
    expect(app!.document).toMatch(/todos \{/);
    // Preact's context and hooks, the same way.
    const preact = compiler.transform(file('context/consumers/preact.tsx'))!;
    expect(preact.diagnostics).toEqual([]);
    expect(preact.operations[0]!.document).toContain('avatar(size: 7)');
    expect(preact.operations[0]!.document).toMatch(/\bname\b[\s\S]*\.\.\.preact_named_viewer/);
    // A prop, a function picked at runtime, what a call returns: TACTIQL1139 at the child, with the fix.
    const { diagnostics } = compiler.transform(file('context/consumers/errors.tsx'))!;
    expect(diagnostics.map((diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code}`)).toEqual([
      '7:28 TACTIQL1139',
      '16:25 TACTIQL1139',
      '17:25 TACTIQL1139',
    ]);
    expect(diagnostics[0]!.message).toContain(
      'The child of <Author.Consumer> is "render", which the compiler cannot follow to the code of a function',
    );
    expect(diagnostics[0]!.message).toContain(
      'Write the function in place (<Author.Consumer>{(value) => ...}</Author.Consumer>)',
    );
    expect(diagnostics[0]!.message).toContain('useContext(Author)');
  });

  it('follows a named function wherever one written in place is followed, or says to write it in place', () => {
    const result = compiler.transform(file('named/elsewhere.tsx'))!;
    // startPages(), api.watch(), defineQuery(), api.query(): the function has to be written there.
    expect(result.diagnostics.map((diagnostic) => `${diagnostic.line} ${diagnostic.code}`).sort()).toEqual([
      '10 TACTIQL1060',
      '19 TACTIQL1098',
      '26 TACTIQL1090',
      '53 TACTIQL1097',
    ]);
    const document = (name: string) => result.operations.find((operation) => operation.name === name)!.document;
    // useAction(), an array method's callback, a render prop of a project component: followed.
    expect(document('elsewhere_add_addTodoMutation')).toContain('done');
    expect(document('elsewhere_ListQuery')).toContain('note(locale: "en")');
    expect(document('elsewhere_ListQuery')).toContain(
      'fragment elsewhere_renderTodo_t on Todo {\n  __typename\n  tags\n}',
    );
    expect(document('elsewhere_RowsQuery')).toContain('author {\n    __typename\n    name');
  });

  it("merges what readers of a context read under the type its provider's value was narrowed to", () => {
    const result = compiler.transform(file('context/narrowed/narrowed.tsx'))!;
    expect(result.diagnostics).toEqual([]);
    const document = (name: string) =>
      result.operations.find((operation) => operation.name === `narrowed_${name}Query`)!.document;
    // By __typename, a switch, a type predicate, in a map callback, a filtered list, a value picked under a guard.
    for (const name of ['Mapped', 'Interface', 'Switched', 'Predicate', 'Guarded']) {
      expect([name, document(name)]).toEqual([
        name,
        expect.stringContaining('... on User {\n      __typename\n      name\n    }'),
      ]);
    }
    expect(document('Filtered')).toContain(
      '... on User {\n      __typename\n      avatar_3f014b5a: avatar(size: 9)\n    }',
    );
    expect(document('Abstract')).toContain('... on User {\n      __typename\n      name\n    }');
  });

  it("judges a context's default by what it holds: an empty list or an object of empty members holds no schema data", () => {
    const result = compiler.transform(file('context/defaults/defaults.tsx'))!;
    expect(result.diagnostics).toEqual([]);
    expect(result.operations[0]!.document).toContain('done\n    text');
  });

  it('compiles a reader that provides its context again with something added', () => {
    const result = compiler.transform(file('context/again/again.tsx'))!;
    expect(result.diagnostics).toEqual([]);
    expect(result.operations[0]!.document).toContain('viewer {\n    __typename\n    id\n    name\n  }');
  });

  it('recompiles the providers of a context when a module starts reading it', () => {
    const later = file('context/later.tsx');
    const original = readFileSync(later, 'utf8');
    expect(compiler.dependentsOf(later)).toEqual([]);
    try {
      compiler.update({
        overlay: {
          [later]:
            "import { ViewerContext } from './viewer';\nexport function Later() {\n  return useContext(ViewerContext)?.viewer?.avatar({ size: 8 });\n}\n",
        },
      });
      // What a watcher asks when the reader changes: the provider's module has to be recompiled.
      expect(compiler.dependentsOf(later)).toEqual([file('context/App.tsx')]);
      const app = compiler.transform(file('context/App.tsx'))!;
      expect(app.dependencies).toContain(later);
      expect(app.operations[0]!.document).toContain('avatar(size: 8)');
    } finally {
      compiler.update({ overlay: { [later]: original } });
    }
    expect(compiler.transform(file('context/App.tsx'))!.operations[0]!.document).not.toContain('avatar(size: 8)');
  });

  it('reports a context provided or passed on through a namespace import, which its readers would not be found for', () => {
    const { diagnostics } = compiler.transform(file('context/namespace.tsx'))!;
    expect(diagnostics.map((diagnostic) => `${diagnostic.line} ${diagnostic.code}`).sort()).toEqual([
      '12 TACTIQL1139',
      '15 TACTIQL1139',
      '7 TACTIQL1139',
    ]);
    expect(diagnostics[0]!.message).toContain(
      '"Contexts.ViewerContext" reaches ViewerContext through a namespace import',
    );
    expect(diagnostics[0]!.message).toContain('import { ViewerContext } from');
  });

  it('reports contexts whose providers, defaults or readers the compiler cannot follow', () => {
    const { diagnostics } = compiler.transform(file('context/errors.tsx'))!;
    expect(
      diagnostics.map((diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code}`).sort(),
    ).toEqual([
      // Contexts passed on as values: they may be provided out of sight.
      '13:26 TACTIQL1139',
      '13:41 TACTIQL1139',
      // A default holding schema data.
      '17:71 TACTIQL1139',
      // A reader's argument that is not a constant.
      '21:58 TACTIQL1005',
      // A context made in a component is not followed.
      '28:14 TACTIQL1001',
      // A provider whose value comes from state.
      '9:37 TACTIQL1139',
    ]);
    const message = (line: number, code: string) =>
      diagnostics.find((diagnostic) => diagnostic.line === line && diagnostic.code === code)!.message;
    expect(message(9, 'TACTIQL1139')).toContain(
      'This provider of Session gives its readers schema data the compiler cannot follow: "useState" keeps its value',
    );
    expect(message(13, 'TACTIQL1139')).toContain(
      '"ViewerContext" is used here as a value, so ViewerContext may be provided where the compiler cannot see it',
    );
    expect(message(17, 'TACTIQL1139')).toContain('The default value of Defaulted holds schema data at "todo"');
    expect(message(21, 'TACTIQL1005')).toContain(
      'the fields read from Session are added to the query of every provider of it',
    );
    expect(message(28, 'TACTIQL1001')).toContain('"Made" is not a module-level const made with createContext()');
  });

  it("computes a context the component reads after starting its query where it starts, and a fragment's peek() as the signal's value", () => {
    const own = compiler.transform(file('ambient/own/own.tsx'))!;
    expect(own.diagnostics).toEqual([]);
    const variables = (name: string) =>
      own.operations
        .find((operation) => operation.name === name)!
        .variables.map((variable) => `$${variable.name} = ${variable.expr}`);
    expect(variables('own_OwnerQuery')).toEqual([
      '$locale = settings.locale',
      '$limit = detailed ? 1 : 2',
      '$locale_2 = useContext(LocaleContext).locale',
      '$shown = !!(useContext(Detailed))',
    ]);
    expect(own.code).toContain(
      'startQuery($tactiql_own_OwnerQuery, { locale: (useContext($tactiql_LocaleContext)).locale, limit: (useContext($tactiql_Detailed)) ? 1 : 2,',
    );
    expect(own.code).toContain(
      'startQuery($tactiql_own_InlineQuery, { locale: useContext(LocaleContext).locale, include: !!(useContext(Detailed)) })',
    );
    expect(own.code).toContain(
      'startQuery($tactiql_own_PeekOwnerQuery, { first: $tactiql_show.value ? 1 : 2, show: !!($tactiql_show.value) })',
    );
    // A write after the start is still stale.
    const { diagnostics } = compiler.transform(file('ambient/own/ownErrors.tsx'))!;
    expect(diagnostics.map((diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code}`)).toEqual([
      '8:3 TACTIQL1004',
    ]);
  });

  it('makes a condition every query can compute an @include wherever it is read, and selects regardless under anything else', () => {
    const result = compiler.transform(file('ambient/guards/guards.tsx'))!;
    expect(result.diagnostics).toEqual([]);
    const operation = (name: string) => result.operations.find((each) => each.name === name)!;
    const app = operation('ambient_guards_AppQuery');
    expect(app.variables.map((variable) => `$${variable.name} = ${variable.expr}`)).toEqual([
      '$detailed = !!(CFG.detailed)',
      '$on = !!(CFG.deep.on)',
      '$show = !!(show.value)',
      '$shown = !!(useContext(Detailed))',
      '$detailed_2 = !!(detailed)',
      '$on_2 = !!(on)',
    ]);
    // An exit before the read (`if (!CFG.detailed) return`), on an ambient value or a prop, is a condition too.
    expect(app.document).toContain('comments_cfae54d3: comments(first: 1) @include(if: $detailed)');
    expect(app.document).toMatch(/author @include\(if: \$on_2\) \{\n\s+__typename\n\s+id/);
    // A hook's caller, a context's reader, a definition's reader.
    for (const name of ['ambient_guards_useTodoQuery', 'ambient_guards_ProviderQuery', 'ambient_guards_thirdQuery']) {
      expect([name, operation(name).document.match(/@include\(if: \$\w+\)/g)?.length]).toEqual([
        name,
        name === 'ambient_guards_thirdQuery' ? 2 : 3,
      ]);
    }
    // `tactiql why` names each guard where the hook's caller tests it, though its fields are merged into the hook's query.
    const lines = readFileSync(file('ambient/guards/guards.tsx'), 'utf8').split('\n');
    const conditions = (read: string) => {
      const result = why(compiler, file('ambient/guards/guards.tsx'), 55, lines[54]!.indexOf(read) + read.length)!;
      return result.operations
        .find((inclusion) => inclusion.operation.name === 'ambient_guards_useTodoQuery')!
        .conditions.map((alternative) =>
          alternative.map(({ variable, sources }) => [
            variable,
            sources.map((source) => `${source.line}:${source.column} ${source.text}`),
          ]),
        );
    };
    expect(conditions('todo?.text')).toEqual([[['detailed', ['55:14 CFG.detailed']]]]);
    expect(conditions('todo?.done')).toEqual([[['show', ['55:43 show.value']]]]);
    expect(conditions('todo?.tags')).toEqual([[['shown', ['55:78 useContext(Detailed)']]]]);
  });

  it('rejects a write to an ambient value while a component on the way renders, after the query starts, and before the read', () => {
    const { diagnostics } = compiler.transform(file('ambient/writes/writes.tsx'))!;
    const at = (diagnostic: Diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code}`;
    // In the fragment's function (a signal, a member, an alias, a helper and peek(), ++,
    // Object.assign, delete, guards), and in the functions on the way: the owner after
    // startQuery(), an intermediate component.
    expect(diagnostics.map(at).sort()).toEqual(
      ['7:3', '15:3', '28:3', '34:3', '43:3', '51:3', '60:3', '69:3', '78:3', '88:3', '96:3']
        .map((line) => `${line} TACTIQL1004`)
        .sort(),
    );
    const message = (line: number) => diagnostics.find((diagnostic) => diagnostic.line === line)!;
    expect(message(43).message).toContain(
      '"currency.peek()" is computed where each query including Helped starts, before Helped renders, but `bump()` at line 43 (it runs `currency.value = \'JPY\'`',
    );
    expect(message(43).related?.map((related) => `${related.line}:${related.column} ${related.message}`)).toEqual([
      '44:34 the read of "currency.peek()" it makes stale',
    ]);
    expect(message(78).message).toContain(
      '"CFG.size" is computed where ambient_writes_PathWriteQuery starts its query',
    );
    expect(
      message(78).related?.map(
        (related) => `${related.file.split('/src/')[1]}:${related.line}:${related.column} ${related.message}`,
      ),
    ).toEqual(['ambient/writes/writes.tsx:24:34 the read of "CFG.size" it makes stale']);
    // Writes in event handlers and effects, or after the read, run after what the query sent.
    expect(compiler.transform(file('ambient/writes/fine.tsx'))!.diagnostics).toEqual([]);
  });

  it('rejects a write to an ambient value on the way to the read wherever the read is merged from', () => {
    const { diagnostics } = compiler.transform(file('ambient/way/way.tsx'))!;
    const at = (diagnostic: Diagnostic) =>
      `${diagnostic.line}:${diagnostic.column} ${diagnostic.code} ${diagnostic.related?.[0]?.line}`;
    // A hook's caller (a guard, an argument), a context's reader (both), the hook after its
    // query starts, the provider's function before the provider, a hook's caller before the
    // element it hands the data to, a component the reader is the children of (here and
    // in another module) or an element-valued prop of: each at the write, with the read it makes stale.
    expect(diagnostics.map(at).sort()).toEqual(
      [
        '15:3 TACTIQL1004 16',
        '20:3 TACTIQL1004 21',
        '28:3 TACTIQL1004 29',
        '37:3 TACTIQL1004 38',
        '47:3 TACTIQL1004 51',
        '57:3 TACTIQL1004 61',
        '73:3 TACTIQL1004 66',
        '79:3 TACTIQL1004 66',
        '6:3 TACTIQL1004 66',
        '93:3 TACTIQL1004 66',
      ].sort(),
    );
    const message = (line: number) => diagnostics.find((diagnostic) => diagnostic.line === line)!.message;
    expect(message(15)).toContain(
      '"shown.on" is computed where useTodos() starts its query, before CallerGuard reads what it returns, but `shown.on = true` at line 15',
    );
    expect(message(28)).toContain(
      '"shown.on" is computed where each query providing Todos starts, before GuardReader renders',
    );
    expect(message(47)).toContain('"shown.on" is computed where way_useWrittenQuery starts its query');
    expect(message(79)).toContain('`Object.assign(CFG, { size: 16 })` changes it after that');
    const imported = diagnostics.find((diagnostic) => diagnostic.line === 6)!;
    expect(imported.file).toMatch(/ambient\/way\/shell\.tsx$/);
    // The advice applied: set before the query starts, a copy changed, a write in an effect.
    expect(compiler.transform(file('ambient/way/wayFine.tsx'))!.diagnostics).toEqual([]);
  });

  it("takes a value every query can compute that a component receiving data passes on as a child's argument prop", () => {
    const result = compiler.transform(file('ambient/passed/passed.tsx'))!;
    expect(result.diagnostics).toEqual([]);
    const variables = (name: string) =>
      result.operations
        .find((operation) => operation.name === name)!
        .variables.map((variable) => `$${variable.name}: ${variable.type} = ${variable.expr}`);
    // A const, a context, a signal as a condition, a feed's argument; and passed on twice.
    expect(variables('passed_RowsQuery')).toEqual([
      '$avatar: Int! = SIZES.avatar',
      '$shown: Boolean! = !!(shown.value)',
      '$page: Int! = SIZES.page',
      "$first: Int = density === 'compact' ? 1 : 3",
    ]);
    const rows = result.operations.find((operation) => operation.name === 'passed_RowsQuery')!.document;
    expect(rows).toContain('avatar_8958ccf1: avatar(size: $avatar)');
    expect(rows).toContain('name @include(if: $shown)');
    expect(rows).toContain('todoPages_6ff4bf27: todoPages(after: null, first: $page)');
    expect(rows).toContain('comments(first: $first)');
    expect(variables('passed_TwiceQuery')).toEqual(['$size: Int! = SIZES.avatar + 8']);
    // Computed where the query starts, the context read again there.
    expect(result.code).toContain("first: ($tactiql_useContext($tactiql_Density)) === 'compact' ? 1 : 3");

    // The checks on the way: a write before it is passed on or in a component between
    // (TACTIQL1004), a provider between (TACTIQL1137); a value no query can compute names the part.
    const errors = compiler.transform(file('ambient/passed/passedErrors.tsx'))!.diagnostics;
    expect(errors.map((diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code}`)).toEqual([
      '11:3 TACTIQL1004',
      '23:3 TACTIQL1004',
      '34:58 TACTIQL1137',
      '44:58 TACTIQL1012',
    ]);
    expect(errors[3]!.message).toContain(
      'but "zoom" in "SIZES.avatar * zoom" is not. Read the value in the child itself if every query can compute it there',
    );
    // The advice applied.
    expect(compiler.transform(file('ambient/passed/passedFine.tsx'))!.diagnostics).toEqual([]);
  });

  it('says that a context holding schema data in a Map, a Set or a record is not followed, and what to provide', () => {
    const { diagnostics } = compiler.transform(file('context/collections/collections.tsx'))!;
    expect(
      diagnostics.map(
        (diagnostic) =>
          `${diagnostic.line} ${diagnostic.code} ${diagnostic.message.match(/holds schema data in ([^,]+)/)?.[1]}`,
      ),
    ).toEqual(['10 TACTIQL1001 a Map', '13 TACTIQL1001 a Set', '16 TACTIQL1001 a record keyed by strings']);
    for (const diagnostic of diagnostics) {
      expect(diagnostic.message).not.toContain('is not a module-level const');
      expect(diagnostic.message).toContain('Provide the data as the query returns it');
    }
  });

  it('follows a context typed as an intersection, a union of objects, an alias, Partial<>, Readonly<> or Pick<> by its members', () => {
    const result = compiler.transform(file('context/shapes/shapes.tsx'))!;
    expect(result.diagnostics).toEqual([]);
    const [operation] = result.operations;
    expect(operation!.document).toMatch(/todos_\w+: todos\(limit: 2\) \{\n\s+__typename\n\s+done\n(\s+id\n)?\s+text\n/);
    expect(operation!.document).toMatch(
      /viewer \{\n\s+__typename\n\s+avatar_\w+: avatar\(size: 8\)\n(\s+id\n)?\s+name\n\s+todos \{/,
    );
  });

  it('takes a provider value made with useMemo, a const, a spread, a conditional or a helper apart by member, like the literal', () => {
    const result = compiler.transform(file('context/values/values.tsx'))!;
    expect(result.diagnostics).toEqual([]);
    // The document without its name (and the condition the conditional form adds on viewer).
    const body = (document: string) =>
      document.replace(/^query \w+(\(\$signedIn: Boolean!\))? /, '').replace(' @include(if: $signedIn)', '');
    const [literal, ...others] = result.operations;
    expect(literal!.name).toBe('values_LiteralQuery');
    expect(literal!.document).not.toMatch(/viewer \{[^}]*todos/);
    expect(others.map((operation) => operation.name)).toEqual([
      'values_MemoQuery',
      'values_MemoBodyQuery',
      'values_HeldQuery',
      'values_SpreadQuery',
      'values_EitherQuery',
      'values_DeclaredQuery',
      'values_ImportedQuery',
      'values_ExtendedQuery',
      'values_ReturnedQuery',
    ]);
    for (const operation of others) expect(body(operation.document)).toBe(body(literal!.document));
  });

  it('names the context and its type when the value type is one it does not follow', () => {
    const { diagnostics } = compiler.transform(file('context/shapes/unfollowed.tsx'))!;
    expect(diagnostics.map((diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code}`)).toEqual([
      '8:14 TACTIQL1001',
    ]);
    expect(diagnostics[0]!.message).toContain(
      'the value of Deep is typed { a: { b: { c: { viewer: User | null; }; }; }; } | null, which the compiler does not follow',
    );
    for (const diagnostic of diagnostics) {
      expect(diagnostic.message).not.toContain('is not a module-level const');
      expect(diagnostic.message).toContain('Change the type of');
    }
    // The advice applied.
    const followed = compiler.transform(file('context/shapes/followed.tsx'))!;
    expect(followed.diagnostics).toEqual([]);
    expect(followed.operations[0]!.document).toContain('name');
  });

  it('follows a context typed as an object or a primitive, which readers narrow with typeof, and says a type guard is not followed', () => {
    const result = compiler.transform(file('context/shapes/either.tsx'))!;
    expect(result.diagnostics).toEqual([]);
    const [either, signedOut] = result.operations;
    expect(either!.document).toMatch(/todos_\w+: todos\(limit: 2\) \{\n\s+__typename\n(\s+id\n)?\s+text\n/);
    expect(either!.document).toMatch(/viewer \{\n\s+__typename\n\s+avatar_\w+: avatar\(size: 8\)\n(\s+id\n)?\s+name\n/);
    // A provider of a string gives its readers nothing to read: no query.
    expect(signedOut).toBeUndefined();
    const guarded = compiler.transform(file('context/shapes/eitherGuard.tsx'))!.diagnostics;
    expect(guarded.map((diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code}`)).toEqual([
      '13:24 TACTIQL1007',
    ]);
    expect(guarded[0]!.message).toContain(
      '"isSession" is a type guard, and the compiler does not follow data into one: narrow the value with typeof instead',
    );
  });

  it("follows a context hook by what it is: a renamed import, a namespace call, Preact's under another name", () => {
    const result = compiler.transform(file('context/renamed/renamed.tsx'))!;
    expect(result.diagnostics).toEqual([]);
    const [operation] = result.operations;
    // uc(Viewer)?.name, React.useContext(Viewer)?.avatar, read(Viewer)?.id, React.use(Viewer)?.todos, usePreact(Current)?.text.
    expect(operation!.document).toMatch(/todo\(id: "t1"\) \{\n\s+__typename\n\s+text\n/);
    expect(operation!.document).toMatch(
      /viewer \{\n\s+__typename\n\s+avatar_\w+: avatar\(size: 8\)\n\s+id\n\s+name\n\s+todos \{/,
    );
    // The ambient value is computed with the hook by its own name where the query starts.
    expect(operation!.variables.map((variable) => variable.expr)).toEqual(['locale']);
    expect(result.code).toContain('useContext(Locale)');
  });

  it('computes a field argument a fragment computes from its props from values every query can compute, passed by a component that receives data', () => {
    const result = compiler.transform(file('computed/computedAmbient.tsx'))!;
    expect(result.diagnostics).toEqual([]);
    const variables = (name: string) =>
      result.operations
        .find((each) => each.name === name)!
        .variables.map((variable) => `$${variable.name}: ${variable.type} = ${variable.expr}`);
    // `n * 2` with `SIZES.avatar` passed for `n`; `a + b` with b's default, and with a value for both; through a component between.
    expect(variables('computedAmbient_AmbientQuery')).toEqual(['$size: Int! = SIZES.avatar * 2']);
    expect(variables('computedAmbient_DefaultedQuery')).toEqual(['$size: Int! = SIZES.avatar + 1']);
    expect(variables('computedAmbient_TwoQuery')).toEqual([
      '$size: Int! = SIZES.avatar + (SIZES.page === undefined ? 1 : SIZES.page)',
    ]);
    expect(variables('computedAmbient_ThroughQuery')).toEqual(['$size: Int! = SIZES.avatar * 2']);
    for (const operation of result.operations) expect(operation.document).toContain('avatar(size: $size)');
    // Computed where the query starts, from the module's own import of the value.
    expect(result.code).toContain(
      'startQuery($tactiql_computedAmbient_AmbientQuery, { size: ($tactiql_SIZES.avatar) * 2 })',
    );
    expect(result.code).toContain(
      '{ size: ($tactiql_SIZES.avatar) + (($tactiql_SIZES.page) === undefined ? 1 : ($tactiql_SIZES.page)) }',
    );
    const through = native
      .transform(file('computed/computedAmbient.tsx'))!
      .operations.find((each) => each.name === 'computedAmbient_ThroughQuery')!;
    expect(through.persistedDocument).toContain('...computedAmbient_Middle_user(size: $size)');

    // One of the component's own props next to such a value, in one computation: named, with what to change.
    const errors = compiler.transform(file('computed/computedAmbientErrors.tsx'))!.diagnostics;
    expect(errors.map((diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code}`)).toEqual([
      '10:36 TACTIQL1012',
    ]);
    expect(errors[0]!.message).toContain(
      'computed from "extra", which computedAmbientErrors_Mixed_todo gets as a prop, and from "SIZES.avatar", a value every query computes for itself',
    );
    // The same advice, in the same words, as when the child computes it from a prop and such a value (ambient/operators, TACTIQL1005).
    const advice =
      'not from both. Pass "SIZES.avatar" in as a prop too, from the component that starts the query as "extra" is, or compute the value there and pass the result as a prop.';
    expect(errors[0]!.message).toContain(advice);
    expect(compiler.transform(file('ambient/operators/operators.tsx'))!.diagnostics[0]!.message).toContain(
      advice.replace('SIZES.avatar', 'CFG.size').replace('"extra"', '"n"'),
    );
    // The advice applied.
    const fine = compiler.transform(file('computed/computedAmbientFine.tsx'))!;
    expect(fine.diagnostics).toEqual([]);
    expect(
      fine.operations.map((operation) => operation.variables.map((variable) => `$${variable.name} = ${variable.expr}`)),
    ).toEqual([['$size = 4 + SIZES.avatar'], ['$size = n + SIZES.avatar']]);
  });

  it('computes a field argument a fragment computes from its props where the fragment is spread, through each level up to the query', () => {
    const result = compiler.transform(file('computed/computed.tsx'))!;
    expect(result.diagnostics).toEqual([]);
    const operation = (name: string) => result.operations.find((each) => each.name === name)!;
    // Literals fold: `big ? 10 : 2`, `${prefix}-${count ?? 1}` with count left to undefined, `n * 2`.
    const literals = operation('computed_LiteralsQuery');
    expect(literals.variables).toEqual([]);
    expect(literals.document).toContain('comments(first: 10)');
    expect(literals.document).toContain('note(locale: "en-1")');
    expect(literals.document).toContain('avatar(size: 6)');
    // A prop of the component that starts the query, through a wrapper that computes `count + 1`, and through a hook.
    const variables = (name: string) =>
      operation(name).variables.map((variable) => `$${variable.name} = ${variable.expr}`);
    expect(variables('computed_LevelsQuery')).toEqual(['$size = (k + 1) * 2']);
    expect(variables('computed_HookQuery')).toEqual(['$size = k * 16']);
    expect(result.code).toContain('startQuery($tactiql_computed_LevelsQuery, { size: (k + 1) * 2 })');
    // Native fragment arguments: an ordinary fragment variable, computed at the spread from the query's.
    const levels = native
      .transform(file('computed/computed.tsx'))!
      .operations.find((each) => each.name === 'computed_LevelsQuery')!;
    expect(levels.persistedDocument).toContain('...computed_Wrapper_user(size: $size)');
    expect(levels.persistedDocument).toContain(
      'fragment computed_Wrapper_user($size: Int!) on User {\n  __typename\n  ...computed_Doubled_user(size: $size)',
    );
    expect(levels.variables.map((variable) => variable.expr)).toEqual(['(k + 1) * 2']);
    // `tactiql why` on the read: the value each query sends, and what it is computed as.
    const lines = readFileSync(file('computed/computed.tsx'), 'utf8').split('\n');
    const read = why(compiler, file('computed/computed.tsx'), 5, lines[4]!.indexOf('avatar') + 1)!;
    expect(read.operations.map((inclusion) => [inclusion.operation.name, inclusion.sent])).toEqual([
      ['computed_LiteralsQuery', ['size: 6']],
      ['computed_LevelsQuery', ['size: $size = (k + 1) * 2']],
    ]);
  });

  it('reports a computed field argument whose values differ, change after the query starts, or that is not computed from props alone', () => {
    const { diagnostics } = compiler.transform(file('computed/computedErrors.tsx'))!;
    expect(diagnostics.map((diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code}`)).toEqual([
      '8:34 TACTIQL1005',
      '11:34 TACTIQL1005',
      '18:73 TACTIQL2005',
      '26:46 TACTIQL1012',
    ]);
    const [call, defaulted, twice, stale] = diagnostics.map((diagnostic) => diagnostic.message);
    expect(call).toContain('"atLeastTwo(n)" computes a value from the prop "n" of Called with the call atLeastTwo()');
    expect(defaulted).toContain('with "n", a prop holding an object or with a default that is not a literal');
    expect(twice).toContain('with n * 2: $size, and here with n * 2: $size_2');
    expect(twice).toContain('this site cannot read under keys of its own: Doubled is not rendered by name in JSX here');
    expect(stale).toContain('but "count" is assigned to after it is declared');
  });

  it('compiles one child spread twice on one object with different arguments, computed or not, under keys of its own for the later site', () => {
    // The child reads its field under one key (`user.avatar_8958ccf1`); the later site's value goes under a key of its own.
    const { diagnostics, operations, code } = compiler.transform(file('computed/twice.tsx'))!;
    // A site rendered by a call cannot be passed keys: that stays TACTIQL2005 (see computedErrors.tsx).
    expect(diagnostics).toEqual([]);
    const document = (name: string) =>
      operations.find((operation) => operation.name === `twice_${name}Query`)!.document;
    expect(document('ComputedMixed')).toMatchInlineSnapshot(`
      "query twice_ComputedMixedQuery($size: Int!) {
        viewer {
          __typename
          ...twice_Doubled_user_58828ee7
          ...twice_Doubled_user_eec59ad1
        }
      }

      fragment twice_Doubled_user_58828ee7 on User {
        __typename
        avatar_8958ccf1: avatar(size: $size)
      }

      fragment twice_Doubled_user_eec59ad1 on User {
        __typename
        avatar_c41cf26b: avatar(size: 6)
      }
      "
    `);
    // Each of the others: two sites, two keys.
    for (const name of ['PlainLiterals', 'PlainProps', 'ComputedLiterals']) {
      expect(
        new Set([...document(name).matchAll(/(avatar_[0-9a-f]{8}): avatar\(/g)].map((match) => match[1])).size,
        name,
      ).toBe(2);
    }
    // The child reads its key through the prop; the site passes it a constant.
    const lines = code!.split('\n');
    expect(
      lines
        .filter((line) => /function Doubled|\$tactiqlKeys\?\.|<Doubled user=\{viewer\} n=\{3\}/.test(line))
        .join('\n'),
    ).toMatchInlineSnapshot(`
      "function Doubled({ user, n, $tactiql: $tactiqlKeys }: { user: User; n: number }) {
        return <i>{user[$tactiqlKeys?.avatar_8958ccf1 ?? "avatar_8958ccf1"]}</i>;
        return <i>{user[$tactiqlKeys?.avatar_7b378602 ?? "avatar_7b378602"]}</i>;
        return viewer && <><Doubled user={viewer} n={2} /><Doubled user={viewer} n={3} $tactiql={{"avatar_8958ccf1":"avatar_c41cf26b"}} /></>;
        return viewer && <><Doubled user={viewer} n={a} /><Doubled user={viewer} n={3} $tactiql={{"avatar_8958ccf1":"avatar_c41cf26b"}} /></>;"
    `);
    expect(document('DifferentObjects').replace(/\s+/g, ' ')).toMatch(
      /author \{ __typename \.\.\.twice_Doubled_user_\w+ \} \} viewer \{ __typename \.\.\.twice_Doubled_user_\w+ \}/,
    );
    expect(document('DifferentObjects')).toContain('avatar(size: 4)');
    expect(document('DifferentObjects')).toContain('avatar(size: 6)');
    // Equal values share the key: Same passes no keys.
    expect(
      lines.find((line) => line.includes('<Doubled user={viewer} n={a} /><Doubled user={viewer} n={a} />')),
    ).toBeDefined();
  });

  it("names the prop and the module-level value an operator in a fragment's argument mixes, and takes a module const indexed by one", () => {
    const result = compiler.transform(file('ambient/operators/operators.tsx'))!;
    expect(
      result.diagnostics.map(
        (diagnostic) =>
          `${diagnostic.line} ${diagnostic.code} ${diagnostic.message.match(/(from the prop "\w+"|"\w+" in )/)?.[1]}`,
      ),
    ).toEqual(['8 TACTIQL1005 from the prop "n"', '11 TACTIQL1005 from the prop "big"', '17 TACTIQL1005 "size" in ']);
    // Props alone are computed where the fragment is spread (see computed/); with a module-level value, the message names both.
    expect(result.diagnostics[0]!.message).toContain(
      'computes a value from the prop "n" of Added with "CFG.size", a value every query computes for itself',
    );
    expect(result.diagnostics[0]!.message).toContain(
      'Pass "CFG.size" in as a prop too, from the component that starts the query as "n" is',
    );
    expect(result.operations[0]!.variables.map((variable) => `$${variable.name} = ${variable.expr}`)).toEqual([
      '$size = CFG[KEY]',
      '$size_2 = n * 2',
    ]);
  });

  it('evaluates a member of a module const when a definition runs, and compiles a function returning a function that fetches', () => {
    const listed = compiler.transform(file('definitions/also/also.ts'))!;
    expect(listed.diagnostics).toEqual([]);
    expect(
      listed.operations
        .find((operation) => operation.name === 'also_listedQuery')!
        .variables.map((variable) => `$${variable.name} = ${variable.expr}`),
    ).toEqual(['$limit = page.limit']);
    // What a caller reads through later()() is a fragment its module makes only when it reads through it: none here.
    expect(compiler.transform(file('definitions/also/nested.ts'))!.diagnostics).toEqual([]);
    const project = checkProject().diagnostics.filter(
      (diagnostic) => diagnostic.code === 'TACTIQL2004' || diagnostic.file.includes('/also/'),
    );
    expect(project).toEqual([]);
  });

  it('warns when nothing is read from a query a component starts, unless it is handed to something followed', () => {
    const result = compiler.transform(file('nothing/nothing.tsx'))!;
    expect(
      result.diagnostics.map(
        (diagnostic) => `${diagnostic.severity} ${diagnostic.line}:${diagnostic.column} ${diagnostic.code}`,
      ),
    ).toEqual(['warning 5:3 TACTIQL1175', 'warning 9:17 TACTIQL1175']);
    expect(result.diagnostics[0]!.message).toContain(
      'so nothing_EmptyQuery would ask the server for nothing on every render',
    );
  });

  it("takes no check of a context holding schema data for a condition of its providers' queries", () => {
    const result = compiler.transform(file('context/checked/checked.tsx'))!;
    expect(result.diagnostics).toEqual([]);
    expect(result.operations[0]!.variables).toEqual([]);
    expect(result.operations[0]!.document).not.toContain('@include');
  });

  it('reports a provider of a context a fragment reads anywhere between the query and the read', () => {
    const { diagnostics } = compiler.transform(file('ambient/providers/providers.tsx'))!;
    // The owner, a component between, a hook's caller, a function the element is handed to, a component it is the children of.
    expect(
      diagnostics.map((diagnostic) => [
        diagnostic.code,
        diagnostic.message.match(/(\w+Query) reads/)?.[1],
        diagnostic.message.match(/provider of Locale at (\S+)/)?.[1],
      ]),
    ).toEqual([
      ['TACTIQL1137', 'providers_OwnerQuery', 'providers.tsx:13:10'],
      ['TACTIQL1137', 'providers_BetweenQuery', 'providers.tsx:18:10'],
      ['TACTIQL1137', 'providers_useTodoQuery', 'providers.tsx:31:10'],
      ['TACTIQL1137', 'providers_HelperQuery', 'providers.tsx:36:10'],
      ['TACTIQL1137', 'providers_ChildrenQuery', 'providers.tsx:46:10'],
    ]);
    // Above the query, or around something else: fine.
    expect(compiler.transform(file('ambient/providers/fine.tsx'))!.diagnostics).toEqual([]);
  });

  it("reports a provider in plain sight: around an element handed as a prop, given with a spread, inside the data's provider", () => {
    const { diagnostics } = compiler.transform(file('ambient/sight/sight.tsx'))!;
    expect(
      diagnostics.map((diagnostic) => [
        diagnostic.line,
        diagnostic.code,
        diagnostic.message.match(/(\w+Query) reads/)?.[1],
        diagnostic.message.match(/provider of Locale at (\S+)/)?.[1],
      ]),
    ).toEqual([
      [6, 'TACTIQL1137', 'sight_PropOfLayoutQuery', 'sight.tsx:13:10'],
      [6, 'TACTIQL1137', 'sight_SpreadProviderQuery', 'sight.tsx:22:10'],
      [33, 'TACTIQL1137', 'sight_InsideDataProviderQuery', 'sight.tsx:37:32'],
    ]);
    expect(diagnostics[1]!.message).toContain('(its props are spread, so whatever they hold, it provides a value)');
    // The advice applied: the provider above the component that starts the query, or the value as a prop.
    expect(compiler.transform(file('ambient/sight/sightFine.tsx'))!.diagnostics).toEqual([]);
  });

  it("reports a provider further down inside the data's provider: through components, in another module, as children, a render prop, a list", () => {
    const { diagnostics } = compiler.transform(file('ambient/sight/deep.tsx'))!;
    expect(
      diagnostics.map((diagnostic) => [
        diagnostic.line,
        diagnostic.code,
        diagnostic.message.match(/(\w+Query) reads/)?.[1],
        diagnostic.message.match(/provider of Locale at (\S+)/)?.[1],
      ]),
    ).toEqual([
      [12, 'TACTIQL1137', 'deep_TwoBetweenQuery', 'deep.tsx:22:30'],
      [28, 'TACTIQL1137', 'deep_InOtherModuleQuery', 'french.tsx:6:10'],
      [38, 'TACTIQL1137', 'deep_AsChildrenQuery', 'deep.tsx:45:30'],
      [51, 'TACTIQL1137', 'deep_RenderPropQuery', 'french.tsx:9:10'],
      [61, 'TACTIQL1137', 'deep_InListQuery', 'deep.tsx:64:10'],
    ]);
    // A reader of a context's data takes no prop for a field argument: the advice says what works for it.
    expect(diagnostics[0]!.message).toContain(
      'Provide Locale above the component that starts the query, or render this component outside the provider at deep.tsx:22:30.',
    );
    // The advice applied, and providers around something else: fine.
    expect(compiler.transform(file('ambient/sight/deepFine.tsx'))!.diagnostics).toEqual([]);
  });

  it('reports ambient values that a query cannot compute where it starts', () => {
    const { diagnostics } = compiler.transform(file('ambient/errors.tsx'))!;
    const at = (diagnostic: Diagnostic) =>
      `${diagnostic.file.split('/src/')[1]}:${diagnostic.line}:${diagnostic.column} ${diagnostic.code}`;
    expect(diagnostics.map(at)).toEqual([
      'ambient/errors.tsx:13:41 TACTIQL1136',
      'ambient/errors.tsx:39:30 TACTIQL1005',
      'ambient/Themed.tsx:8:34 TACTIQL1135',
      'ambient/Note.tsx:20:31 TACTIQL1137',
      'ambient/Note.tsx:20:31 TACTIQL1138',
    ]);
    const message = (code: string) => diagnostics.find((diagnostic) => diagnostic.code === code)!;
    expect(message('TACTIQL1135').message).toContain(
      'which imports "theme" from Themed.tsx for it, but that module does not export it. Export it',
    );
    // The provider and the query, both named.
    expect(message('TACTIQL1137').message).toContain('a provider of LocaleContext at errors.tsx:20:5 is between them');
    expect(
      message('TACTIQL1137').related?.map((related) => `${related.line}:${related.column} ${related.message}`),
    ).toEqual(['20:5 the provider of LocaleContext']);
    expect(message('TACTIQL1138').message).toContain('the definition "first" runs outside components');
    expect(message('TACTIQL1005').message).toContain('A value every query can compute for itself needs no prop');
    // `tactiql why` on an ambient argument names it.
    const lines = readFileSync(file('ambient/Note.tsx'), 'utf8').split('\n');
    const line = lines.findIndex((text) => text.includes('locale: locale.value')) + 1;
    const argument = why(compiler, file('ambient/Note.tsx'), line, lines[line - 1]!.indexOf('locale.value') + 1)!;
    expect(argument.arguments[0]).toMatchObject({
      root: { kind: 'fragment', name: 'Note_todo' },
      ambient: { name: 'ambient_locale', type: 'String', expr: 'locale.value' },
    });
  });
}
