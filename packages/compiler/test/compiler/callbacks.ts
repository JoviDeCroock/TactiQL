/** Functions handed on: actions, registries of columns, callbacks, render props, and functions passed by name. Run by `compiler.test.ts`. */
import { readFileSync } from 'node:fs';
import { beforeAll, expect, it } from 'vitest';
import { type Compiler } from '../../src/index.ts';
import { file, type Suite } from './suite.ts';

export function callbacks(suite: Suite): void {
  let compiler: Compiler;
  beforeAll(() => {
    compiler = suite.compiler;
  });
  const { documents } = suite;

  it('follows useAction: reads inside the action and on what run resolves to select fields', () => {
    expect(documents('actions.tsx')).toMatchInlineSnapshot(`
      "mutation actions_AddButton_addTodoMutation($value: String!) {
        addTodo(text: $value) {
          __typename
          done
          text
        }
      }

      mutation actions_AddId_addTodoMutation($text: String!) {
        addTodo(text: $text) {
          __typename
          id
        }
      }
      "
    `);
  });

  it("follows the calls of an action's run: a parameter of schema data selects what the action reads where run is called", () => {
    // `toggle(todo)` gives the action a fragment; `save` handed to a child as a callback prop selects in the child's.
    const result = compiler.transform(file('actionParams.tsx'))!;
    expect(result.diagnostics).toEqual([]);
    expect(result.operations.find((operation) => operation.name === 'actionParams_listQuery')!.document)
      .toMatchInlineSnapshot(`
      "query actionParams_listQuery {
        todos {
          __typename
          ...actionParams_Row_todo
          ...actionParams_Toggles_toggle_todo
        }
      }

      fragment actionParams_Row_todo on Todo {
        __typename
        done
        id
        text
      }

      fragment actionParams_Toggles_toggle_todo on Todo {
        __typename
        id
        text
      }
      "
    `);
  });

  it("follows an action's run handed back by a hook of another module, and rejects a run it cannot follow back to useAction()", () => {
    const callers = compiler.transform(file('actionCallers.tsx'))!;
    expect(callers.diagnostics).toEqual([]);
    expect(callers.operations[0]!.document.replace(/\s+/g, ' ')).toContain('...actionHooks_useRemoveTodo_remove_todo');
    const hooks = compiler.transform(file('actionHooks.ts'))!;
    expect(hooks.diagnostics).toEqual([]);
    const errors = compiler.transform(file('actionErrors.tsx'))!.diagnostics;
    expect(errors.map((diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code}`)).toEqual([
      '8:86 TACTIQL1007',
      '15:92 TACTIQL1007',
    ]);
    expect(errors[0]!.message).toContain(
      '"again" runs a useAction() function, and the compiler cannot follow "again" back to the useAction() call',
    );
    expect(errors[0]!.message).toContain('Destructure run where useAction is called (const [run] = useAction(fn))');
  });

  it('follows a registry of columns: the functions a const list holds, iterated here or handed to a generic table', () => {
    const tables = compiler.transform(file('registry/tables.ts'))!;
    expect(tables.diagnostics).toEqual([]);
    // Two `cell`s of one list own a fragment each.
    expect(compiler.transform(file('registry/columns.ts'))!.diagnostics).toEqual([]);
    const document = (name: string) =>
      tables.operations.find((operation) => operation.name === `tables_${name}Query`)!.document.replace(/\s+/g, ' ');
    // Another module's registry, through `todoColumns.map((column) => column.cell(todo))`.
    expect(document('RegistryTable')).toContain(
      'todos_40b2a072: todos(limit: 10) { __typename author { __typename name } text }',
    );
    // This module's registry in a `for...of`.
    expect(document('LocalTable')).toContain('comments_cfae54d3: comments(first: 1) { __typename } done');
    expect(document('InlineTable')).toContain('tags');
    // Typed `Column<Todo>[]`, handed to the generic table: what it holds is made here, not fetched.
    expect(document('TypedTable')).toContain('text');
    const errors = compiler.transform(file('registry/tableErrors.ts'))!.diagnostics;
    expect(errors.map((diagnostic) => `${diagnostic.line} ${diagnostic.code}`)).toEqual([
      '12 TACTIQL1055',
      '28 TACTIQL1055',
      '32 TACTIQL1055',
      '39 TACTIQL1055',
    ]);
    expect(errors[0]!.message).toContain('"growing" is changed at tableErrors.ts:6:3 (`growing.push(column)`)');
    // Another module's registry handed to a generic table, which nothing writes to: what its cells read is spread on the rows passed with it.
    const shared = compiler
      .transform(file('registry/tableErrors.ts'))!
      .operations.find((operation) => operation.name === 'tableErrors_SharedTableQuery')!;
    expect(shared.document.replace(/\s+/g, ' ')).toContain(
      'todos_bdede9dc: todos(limit: 7) { __typename author { __typename name } text }',
    );
    // A third module adds to a registry, or changes an item of one: every module of the project is searched for writes.
    expect(errors[1]!.message).toContain(
      '"addedColumns" is changed at extend.ts:5:1 (`addedColumns.push({ title: \'Done\', cell: (todo) => String...`)',
    );
    expect(errors[1]!.message).toContain(
      'Write every item where "addedColumns" is declared and have no module add to it or change its items',
    );
    expect(errors[2]!.message).toContain(
      '"changedColumns" is changed at extend.ts:8:1 (`changedColumns[0]!.cell = (todo) => todo.author?.name ?? \'\'`)',
    );
    expect(errors[3]!.message).toContain('"ownColumns" is changed at extend.ts:11:1 (`ownColumns.unshift(');
  });

  it('follows registry cells written as methods, picked by index, or re-mapped', () => {
    const picked = compiler.transform(file('registry/picked.tsx'))!;
    expect(picked.diagnostics).toEqual([]);
    const document = (name: string) =>
      picked.operations.find((operation) => operation.name === `picked_${name}Query`)!.document.replace(/\s+/g, ' ');
    // Two `cell(todo) { ... }` methods of one list: a fragment each (merged here), not "Rename one of them".
    expect(document('MethodTable')).toContain('todos(limit: 2) { __typename done id text }');
    // `methodColumns[0]!.sortKey?.(a)` through a const, and `todoColumns[0]!.cell(todo)`: every item the index may pick.
    expect(document('Sorted')).toContain('todos(limit: 3) { __typename author { __typename name } id text }');
    // `todoColumns.map((column) => ({ ...column, id: column.title }))`: the cells of the list it is made from.
    expect(document('Remapped')).toContain('todos(limit: 4) { __typename author { __typename name } id text }');
  });

  it('reads what project functions return from the data callers pass, and callbacks of generic callees', () => {
    expect(documents('returns.tsx')).toMatchInlineSnapshot(`
      "query returns_AuthorNameQuery {
        todo_58c353e4: todo(id: "1") {
          __typename
          author {
            __typename
            name
          }
          comments_f42f3e5c: comments(first: 2) {
            __typename
            body
          }
          ...helpers_authorOf_todo
          ...helpers_firstComments_todo
        }
      }

      fragment helpers_authorOf_todo on Todo {
        __typename
        author {
          __typename
        }
      }

      fragment helpers_firstComments_todo on Todo {
        __typename
        comments_f42f3e5c: comments(first: 2) {
          __typename
        }
      }

      query returns_DashboardQuery {
        todos_c05b16f7: todos(limit: 5) {
          __typename
          text
        }
        viewer {
          __typename
          name
        }
      }

      query returns_RenderedQuery {
        todos_75e19de9: todos(limit: 2) {
          __typename
          done
          id
          text
          ...TodoItem_todo
        }
      }

      fragment TodoItem_Author_user on User {
        __typename
        name
      }

      fragment TodoItem_todo on Todo {
        __typename
        author {
          __typename
          ...TodoItem_Author_user
        }
        done
        text
      }
      "
    `);
  });

  it('reports callbacks and functions that may get or return data from anywhere', () => {
    const { diagnostics } = compiler.transform(file('returnErrors.tsx'))!;
    expect(
      diagnostics.map(
        (diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code}: ${diagnostic.message}`,
      ),
    ).toMatchInlineSnapshot(`
        [
          "17:23 TACTIQL1018: Cannot tell which query the data in "todo" comes from: "forEachTodo" declares "todo" as Todo, and its code is out of sight, so it may call this function with such data from anywhere. Call a function of this project whose code the compiler can see, declare only the fields this function reads (Pick<Todo, '<field>'>, with each field it reads in place of <field>: those are selected where "forEachTodo" calls it), or make "forEachTodo" generic in it (<T>(items: T[], render: (item: T) => ...)) so it can only pass on data given to it here.",
          "20:22 TACTIQL1018: Cannot tell which query the data in "todo" comes from: nothing passed to "Lone" alongside this function carries that data. Pass the data to the same call.",
          "40:14 TACTIQL1001: Cannot tell where "made" comes from: "props.make" is a function passed in, so the compiler cannot tell which function runs or where its data comes from. Call it where the function is named (for a hook, in the component that passes it) and pass what it returns instead. Schema data has to be read from startQuery() or from a parameter of the function it is used in, so the compiler knows which query to add the fields to.",
          "40:38 TACTIQL1001: Cannot tell where "limited(todos[0], props.first)[0]" comes from: "limited" returns a field read with arguments that depend on its parameters ("comments"). Read "comments" where "limited" is called, in place of the call, or give it arguments in "limited" that do not depend on its parameters. Schema data has to be read from startQuery() or from a parameter of the function it is used in, so the compiler knows which query to add the fields to.",
          "17:15 TACTIQL1007: Cannot see what reads the Todo data passed as "todos": "forEachTodo" is declared without a body the compiler can see. Pass it to a component or function defined in this project, or type the parameter with only the fields it reads, like Pick<Todo, '<field>'> (a callback prop: (value: Pick<Todo, '<field>'>) => void) with each field it reads in place of <field>, or pass the id.",
          "29:36 TACTIQL1018: Nothing passed to "withBorder" alongside "TodoItem" carries the Todo data it reads, so the compiler cannot tell which query to add its fields to. Render "TodoItem" where the data is passed to it (<TodoItem todo={...} />) instead of wrapping it, or pass the data to the same call.",
        ]
      `);
  });

  it('adds what a callback reads to the data the component it is passed to calls it with', () => {
    expect(documents('callbacks/List.tsx')).toMatchInlineSnapshot(`
      "query callbacks_ListQuery {
        todos_40b2a072: todos(limit: 10) {
          __typename
          id
          ...callbacks_Row_todo
        }
      }

      fragment callbacks_Row_todo on Todo {
        __typename
        done
        id
        text
      }
      "
    `);
    const [list] = compiler.transform(file('callbacks/List.tsx'))!.operations;
    // Merged into the selection, not spread: the callback's fragment is bookkeeping.
    expect(list!.fragments).toContainEqual({
      name: 'callbacks_List_onSelect_t',
      file: file('callbacks/List.tsx'),
      merged: true,
      into: ['callbacks_Row_todo'],
    });
    expect(list!.dependencies).toEqual([file('callbacks/Row.tsx')]);
  });

  it('merges what every caller passing a callback reads into the query of the component that calls it', () => {
    expect(documents('callbacks/Picker.tsx')).toMatchInlineSnapshot(`
      "query PickerQuery {
        todos_c05b16f7: todos(limit: 5) {
          __typename
          author {
            __typename
            name
          }
          comments_f42f3e5c: comments(first: 2) {
            __typename
          }
          done
          id
          text
        }
      }
      "
    `);
    expect(compiler.transform(file('callbacks/pickers.tsx'))!.diagnostics).toEqual([]);
    // Editing a caller's callback changes the query of the module that calls it, also
    // through a component that passes the callback on.
    expect(compiler.dependentsOf(file('callbacks/pickers.tsx'))).toEqual([file('callbacks/Picker.tsx')]);
    expect(compiler.dependentsOf(file('callbacks/panelUser.tsx'))).toEqual([
      file('callbacks/Panel.tsx'),
      file('callbacks/Picker.tsx'),
    ]);
    expect(compiler.transform(file('callbacks/Picker.tsx'))!.dependencies).toEqual(
      expect.arrayContaining([file('callbacks/panelUser.tsx'), file('callbacks/pickers.tsx')]),
    );
  });

  it('follows render props, callbacks handed to list methods and callbacks passed on through components', () => {
    expect(documents('callbacks/renderProps.tsx')).toMatchInlineSnapshot(`
      "query renderProps_RenderPropsQuery {
        todos_63f06fd0: todos(limit: 3) {
          __typename
          ...renderProps_Each_todos
          ...renderProps_Items_todos
        }
      }

      fragment TodoItem_Author_user on User {
        __typename
        name
      }

      fragment TodoItem_todo on Todo {
        __typename
        author {
          __typename
          ...TodoItem_Author_user
        }
        done
        text
      }

      fragment renderProps_Each_todos on Todo {
        __typename
        done
        ...TodoItem_todo
      }

      fragment renderProps_Items_todos on Todo {
        __typename
        text
      }
      "
    `);
    expect(documents('callbacks/chain.tsx')).toMatchInlineSnapshot(`
      "query chain_ChainQuery {
        todos_75e19de9: todos(limit: 2) {
          __typename
          ...chain_Outer_todos
        }
      }

      fragment chain_Leaf_todo on Todo {
        __typename
        id
        text
      }

      fragment chain_Middle_todos on Todo {
        __typename
        id
        ...chain_Leaf_todo
      }

      fragment chain_Outer_todos on Todo {
        __typename
        ...chain_Middle_todos
      }
      "
    `);
  });

  it('binds functions passed by name, through useCallback, conditionally and optionally, and reads what callbacks return', () => {
    expect(documents('callbacks/kinds.tsx')).toMatchInlineSnapshot(`
      "query kinds_KindsQuery {
        todos_d834d857: todos(limit: 4) {
          __typename
          id
          ...kinds_Chooser_todos
          ...kinds_OptionalRow_todo
        }
      }

      fragment kinds_Chooser_todos on Todo {
        __typename
        done
        text
      }

      fragment kinds_OptionalRow_todo on Todo {
        __typename
        author {
          __typename
          name
        }
        comments_cfae54d3: comments(first: 1) {
          __typename
        }
        done
        id
      }

      mutation kinds_AddButton_addTodoMutation {
        addTodo(text: "new") {
          __typename
          ...kinds_announce_todo
        }
      }

      fragment kinds_announce_todo on Todo {
        __typename
        author {
          __typename
          name
        }
        done
      }
      "
    `);
  });

  it('binds callbacks through library wrappers, and leaves structurally typed and generic callbacks as they were', () => {
    expect(documents('callbacks/wrapped.tsx')).toMatchInlineSnapshot(`
      "query callbacks_wrapped_WrappedQuery {
        todos_bdede9dc: todos(limit: 7) {
          __typename
          author {
            __typename
            name
          }
          id
          ...callbacks_wrapped_MemoRow_todo
          ...callbacks_wrapped_PickRow_todo
        }
      }

      fragment callbacks_wrapped_MemoRow_todo on Todo {
        __typename
        id
        text
      }

      fragment callbacks_wrapped_PickRow_todo on Todo {
        __typename
        done
        id
        text
      }
      "
    `);
  });

  it('compiles a component whose callback nobody in the project passes, selecting only what it reads', () => {
    const result = compiler.transform(file('callbacks/Unbound.tsx'))!;
    expect(result.diagnostics).toEqual([]);
    const { set } = compiler.analyze(file('callbacks/Unbound.tsx'))!.fragments.get('Unbound_todo')!;
    expect([[...set.fields.keys()], set.inline.size, set.spreads.size]).toEqual([['text'], 0, 0]);
  });

  it('reports callbacks the compiler cannot connect to where they are called', () => {
    const { diagnostics, operations } = compiler.transform(file('callbacks/callbackErrors.tsx'))!;
    // A callback kept in a const ref (Stored) is followed to every function passed for it: what Stored's caller passes reads author.name.
    expect(operations.map((operation) => operation.document).join('\n')).toMatch(/author \{[^}]*name/);
    expect(
      diagnostics.map(
        (diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code}: ${diagnostic.message}`,
      ),
    ).toMatchInlineSnapshot(`
        [
          "19:14 TACTIQL1056: "pick" returns what the function passed for it returns, and the one at callbackErrors.tsx:34:37 returns data it does not get through its parameters, so the fields read from the result here cannot be added to its query. Return data from what "pick" is called with, or read the fields in that function.",
          "27:20 TACTIQL1018: Cannot tell which query the data in "todo" comes from: "eachTodo" declares "todo" as Todo, and its code is out of sight, so it may call this function with such data from anywhere. Call a function of this project whose code the compiler can see, declare only the fields this function reads (Pick<Todo, '<field>'>, with each field it reads in place of <field>: those are selected where "eachTodo" calls it), or make "eachTodo" generic in it (<T>(items: T[], render: (item: T) => ...)) so it can only pass on data given to it here.",
          "14:13 TACTIQL1018: "subscribe" may call "onSelect" with data from anywhere: nothing passed to it alongside carries the data, and its code is out of sight or does not say which data it passes. Call "onSelect" here with the data, or pass it to a function of this project that does.",
          "27:12 TACTIQL1007: Cannot see what reads the Todo data passed as "todos": "eachTodo" is declared without a body the compiler can see. Pass it to a component or function defined in this project, or type the parameter with only the fields it reads, like Pick<Todo, '<field>'> (a callback prop: (value: Pick<Todo, '<field>'>) => void) with each field it reads in place of <field>, or pass the id.",
          "30:35 TACTIQL1055: Cannot see which function "props.handlers[props.kind]" is: "ERow" calls what is passed as "onSelect" with schema data, and what that function reads has to be added to the query. Pass a function written here or declared in this project, or a prop of this component; a function written here that calls one out of sight hands it only what it needs (an id), or that function takes only the fields it reads (Pick<Todo, '<field>'>).",
          "31:36 TACTIQL1055: "Alias" calls what is passed as "onSelect" with schema data, but the compiler cannot connect this call of "Alias" to its code (it is called through a variable or a wrapper written in this project), so what this function reads would not be fetched. Call or render "ERow" by its name.",
          "32:29 TACTIQL1055: Cannot see which function "handlers" passes as "onSelect": "ERow" calls it with schema data, and what that function reads has to be added to the query. Pass "onSelect" explicitly after the spread: a function written here or declared in this project. When it calls one whose code is out of sight, that one takes only what it needs: an id, or a type with the fields it reads (Pick<Todo, '<field>'>).",
        ]
      `);
  });

  it("leaves a document and its id unchanged when a new caller's callback reads fields already selected", () => {
    const later = file('callbacks/laterPicker.tsx');
    const original = readFileSync(later, 'utf8');
    const picker = () => compiler.transform(file('callbacks/Picker.tsx'))!.operations[0]!;
    const before = picker();
    expect(compiler.dependentsOf(later)).toEqual([]);
    try {
      compiler.update({
        overlay: {
          [later]:
            "import { Picker } from './Picker';\nexport function Later() {\n  return <Picker onPick={(todo) => todo.done} />;\n}\n",
        },
      });
      expect(compiler.dependentsOf(later)).toEqual([file('callbacks/Picker.tsx')]);
      const same = picker();
      expect(same.fragments.map((fragment) => fragment.name)).toContain('laterPicker_Later_onPick_todo');
      expect(same.document).toBe(before.document);
      expect(same.id).toBe(before.id);
      compiler.update({
        overlay: {
          [later]:
            "import { Picker } from './Picker';\nexport function Later() {\n  return <Picker onPick={(todo) => todo.comments({ first: 1 })} />;\n}\n",
        },
      });
      expect(picker().document).toContain('comments_cfae54d3: comments(first: 1)');
    } finally {
      compiler.update({ overlay: { [later]: original } });
    }
    expect(picker().document).toBe(before.document);
  });

  it('follows callbacks held in the items of a list passed as a prop (column definitions)', () => {
    expect(documents('flows/columns.tsx')).toMatchInlineSnapshot(`
      "query flows_columns_OrdersQuery {
        todos {
          __typename
          ...flows_columns_DataTable_rows
        }
      }

      fragment flows_columns_DataTable_rows on Todo {
        __typename
        author {
          __typename
          name
        }
        done
        id
        text
      }

      query flows_columns_InlineQuery {
        todos {
          __typename
          ...flows_columns_DataTable_rows
        }
      }

      fragment flows_columns_DataTable_rows on Todo {
        __typename
        author {
          __typename
          name
        }
        done
        id
        text
      }
      "
    `);
    // What the compiler cannot see into: a list from code out of sight, or one added to later.
    const { diagnostics } = compiler.transform(file('flows/columnErrors.tsx'))!;
    expect(
      diagnostics
        .filter((diagnostic) => diagnostic.code !== 'TACTIQL2001')
        .map((diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code}`),
    ).toEqual(['26:44 TACTIQL1055', '26:96 TACTIQL1055']);
  });
}
