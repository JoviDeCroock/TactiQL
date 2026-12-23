import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildSchema,
  executeSync,
  getNullableType,
  isAbstractType,
  isEnumType,
  isListType,
  isObjectType,
  parse,
  parseType,
  typeFromAST,
  type GraphQLFieldResolver,
  type GraphQLInputType,
  type GraphQLOutputType,
} from 'graphql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  Compiler,
  SchemaModel,
  generateSchemaModule,
  manifestText,
  resolveConfig,
  why,
  type BackendName,
  type Diagnostic,
  type LinkedOperation,
} from '../src/index.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'app');
const file = (name: string) => join(root, 'src', name);

describe.each<BackendName>(['typescript', 'tsrs'])('compiler on %s', (backend) => {
  let compiler: Compiler;
  let native: Compiler;

  beforeAll(async () => {
    // Key fields (`id`) are covered in keys.test.ts; here documents show only what the code reads.
    compiler = await Compiler.create(resolveConfig({ root, schema: 'schema.graphql', backend, keyFields: false }));
    native = await Compiler.create(resolveConfig({ root, schema: 'schema.graphql', backend, keyFields: false, fragmentArguments: 'native' }));
  });
  afterAll(() => {
    compiler.close();
    native.close();
  });

  let checked: ReturnType<Compiler['check']> | undefined;
  const checkProject = () => checked ??= compiler.check();

  const documents = (name: string) => {
    const result = compiler.transform(file(name))!;
    expect(result.diagnostics).toEqual([]);
    return result.operations.map((operation) => operation.document).join('\n');
  };

  it('builds a query from the fields a component reads', () => {
    expect(documents('basic.ts')).toMatchInlineSnapshot(`
      "query basic_ComponentQuery {
        todos_40b2a072: todos(limit: 10) {
          __typename
          id
        }
      }
      "
    `);
  });

  it('rewrites the module to pass the operation in and read aliased fields', () => {
    const { code } = compiler.transform(file('basic.ts'))!;
    const [declaration, ...rest] = code!.split('\n');
    expect(declaration).toMatch(/^const \$tactiql_basic_ComponentQuery = \{"kind":"query","name":"basic_ComponentQuery","id":"[0-9a-f]{64}","document":"query basic_ComponentQuery .*","typenames":\["Todo"\],"open":\["\[Todo\]"\],"nullable":\{"todos_40b2a072":\{"__typename":0,"id":0\}\}\}; import \{ startQuery \} from '.\/graphql';$/);
    expect(rest.join('\n')).toMatchInlineSnapshot(`
      "
      export const Component = () => {
        const x = startQuery($tactiql_basic_ComponentQuery);
        const todos = x.todos_40b2a072;

        const sel = todos.map((x) => x.id);

        return sel;
      };
      "
    `);
  });

  it('composes fragments of child components into the query, across modules', () => {
    expect(documents('TodoList.tsx')).toMatchInlineSnapshot(`
      "query TodoListQuery {
        todos_334311d8: todos(limit: 20, status: OPEN) {
          __typename
          id
          ...TodoItem_todo
          ...TodoList_countDone_todos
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

      fragment TodoList_countDone_todos on Todo {
        __typename
        done
      }
      "
    `);
    const { dependencies } = compiler.transform(file('TodoList.tsx'))!;
    expect(dependencies).toEqual(expect.arrayContaining([file('TodoItem.tsx')]));
  });

  it('gives every function that receives schema data a fragment', () => {
    const analysis = compiler.analyze(file('TodoItem.tsx'))!;
    expect([...analysis.fragments.values()].map((fragment) => `${fragment.name} on ${fragment.on}`).sort()).toEqual([
      'TodoItem_Author_user on User',
      'TodoItem_todo on Todo',
    ]);
    // Nothing to rewrite: fragments read plain properties off their data.
    expect(compiler.transform(file('TodoItem.tsx'))!.code).toBeUndefined();
  });

  it('narrows selections on abstract types by __typename', () => {
    expect(documents('abstract.ts')).toMatchInlineSnapshot(`
      "query abstract_describeNodeQuery($id: ID!) {
        node_ddac779b: node(id: $id) {
          __typename
          ... on Comment {
            __typename
            id
          }
          ... on Todo {
            __typename
            text
          }
          ... on User {
            __typename
            name
          }
        }
      }

      query abstract_searchLabelsQuery($text: String!) {
        search_1a8b33e9: search(text: $text) {
          __typename
          ... on Todo {
            __typename
            text
          }
          ... on User {
            __typename
            name
          }
        }
      }
      "
    `);
  });

  it('inlines constant arguments and hoists the rest into variables', () => {
    expect(documents('variables.ts')).toMatchInlineSnapshot(`
      "query variables_filteredQuery($done: Boolean, $authors: [ID!], $size: Int!) {
        todos {
          __typename
        }
        todos_957bc19d: todos(
          filter: {done: $done, authorIds: $authors}
          limit: 5
          status: DONE
        ) {
          __typename
          comments_253c1bf9: comments(first: 3) {
            __typename
            body
          }
        }
        viewer {
          __typename
          avatar_76fffaa5: avatar(size: 16)
          avatar_8958ccf1: avatar(size: $size)
        }
      }

      query variables_namedQuery($filter_done: Boolean, $status: Status, $text: String!) {
        search_1a8b33e9: search(text: $text) {
          __typename
        }
        search_dea0bae0: search(text: "%todo%") {
          __typename
        }
        todos_be322052: todos(filter: {done: $filter_done}, offset: 6) {
          __typename
        }
        todos_f326adb8: todos(limit: 9, status: $status) {
          __typename
        }
        viewer {
          __typename
          avatar_76fffaa5: avatar(size: 16)
        }
      }
      "
    `);
    const { code } = compiler.transform(file('variables.ts'))!;
    expect(code).toContain(
      'startQuery($tactiql_variables_filteredQuery, { done: props.done, authors: props.authors, size: props.size })',
    );
  });

  it('fetches a field read on both sides of a condition unconditionally', () => {
    const [operation] = compiler.transform(file('soundness/bothBranches.ts'))!.operations;
    expect(operation!.document).not.toContain('@include');
    expect(operation!.document).toContain('text');
    expect(operation!.variables).toEqual([]);
  });

  it('does not turn a guard on a binding destructured from the query itself into a variable', () => {
    const { operations, diagnostics, code } = compiler.transform(file('soundness/destructuredGuard.ts'))!;
    expect(diagnostics).toEqual([]);
    for (const operation of operations) {
      expect(operation.document).not.toContain('@include');
      expect(operation.variables.map((variable) => variable.name)).toEqual(['limit']);
    }
    expect(operations[0]!.document).toContain('text');
    expect(operations[1]!.document).toContain('done');
    // The start of the query must not read `first`, which it is about to declare.
    expect(code).not.toMatch(/startQuery\([^)]*first/);
  });

  it('does not turn a condition on the result of api.query(), or on something set after the call, into a variable', () => {
    const { operations, diagnostics, code } = compiler.transform(file('soundness/adhocResultGuards.ts'))!;
    expect(diagnostics).toEqual([]);
    const named = (part: string) => operations.find((operation) => operation.name.includes(part))!;
    expect(named('cursorLoop').variables.map((variable) => variable.name)).toEqual(['after']);
    expect(named('cursorLoop').document).toMatch(/endCursor\n/);
    for (const part of ['writtenAfter', 'declaredAfter']) {
      expect(named(part).variables).toEqual([]);
      expect(named(part).document).toMatch(/text\n/);
    }
    // Known when the call runs: these stay conditional.
    expect(named('knownBefore').document).toContain('text @include(if: $detailed)');
    expect(named('insideCallback').document).toContain('text @include(if: $detailed)');
    // The call must not read the binding it is about to declare.
    expect(code).not.toMatch(/hasNextPage: !!/);
    expect(code).not.toMatch(/later: !!/);
  });

  it('guards a field read on every side of nested branches only by what they do not cover', () => {
    const { operations } = compiler.transform(file('soundness/nestedBranches.ts'))!;
    // The fixture's function names say which guard `text` needs: none, `outer`, `!outer`.
    const expected = (name: string) =>
      name.startsWith('Always') ? 'text' : name.startsWith('Outer') ? 'text @include(if: $outer)' : 'text @include(if: $not_outer)';
    const shapes = operations.filter((operation) => !/FlagOnly|Different/.test(operation.name));
    expect(shapes).toHaveLength(11);
    for (const operation of shapes) {
      const name = operation.name.replace(/^nestedBranches_|Query$/g, '');
      expect(`${name}: ${/text[^\n]*/.exec(operation.document)![0]}`).toBe(`${name}: ${expected(name)}`);
      expect(operation.variables.length, name).toBe(name.startsWith('Always') ? 0 : 1);
    }
    // Where one side reads another field, both stay guarded.
    for (const operation of operations.filter((operation) => /FlagOnly|Different/.test(operation.name))) {
      expect(operation.document).toMatch(/text @include/);
      expect(operation.document).toMatch(/done @include/);
    }
  });

  it('turns conditional reads into @include', () => {
    expect(documents('conditions.tsx')).toMatchInlineSnapshot(`
      "query conditions_ConditionalQuery($showAuthor: Boolean!, $not_details: Boolean!, $details: Boolean!) {
        todos_63f06fd0: todos(limit: 3) {
          __typename
          author @include(if: $showAuthor) {
            __typename
            name
          }
          done @include(if: $not_details)
          text
          ...TodoItem_todo @include(if: $details)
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

      query conditions_DeferredQuery($enabled: Boolean!) {
        viewer {
          __typename
          id @include(if: $enabled)
          name
        }
      }
      "
    `);
    const { code } = compiler.transform(file('conditions.tsx'))!;
    expect(code).toContain(
      '{ showAuthor: !!(props.showAuthor), not_details: !(props.details), details: !!(props.details) }',
    );
  });

  it('tells the runtime when a query is not sent, which variables are guards, and checks errorsOf()', () => {
    const result = compiler.transform(file('policy.tsx'))!;
    const artifacts = Object.fromEntries(
      result.operations.map((operation) => [operation.name.replace(/^policy_/, ''), { skip: operation.skip, guards: operation.guards }]),
    );
    expect(artifacts).toMatchInlineSnapshot(`
      {
        "AlwaysQuery": {
          "guards": [
            "a",
          ],
          "skip": undefined,
        },
        "EitherQuery": {
          "guards": [
            "a",
            "b",
          ],
          "skip": {
            "root": "Query",
            "unless": [
              [
                "a",
              ],
              [
                "b",
              ],
            ],
          },
        },
        "Feed_feedPagesQuery": {
          "guards": [
            "enabled",
          ],
          "skip": {
            "root": "Query",
            "unless": [
              [
                "enabled",
              ],
            ],
          },
        },
        "NotPartialQuery": {
          "guards": [],
          "skip": undefined,
        },
        "OfDataQuery": {
          "guards": [],
          "skip": undefined,
        },
        "PartialQuery": {
          "guards": [],
          "skip": undefined,
        },
        "SignedQuery": {
          "guards": [
            "signedIn",
          ],
          "skip": {
            "root": "Query",
            "unless": [
              [
                "signedIn",
              ],
            ],
          },
        },
        "SpreadQuery": {
          "guards": [
            "show",
          ],
          "skip": {
            "root": "Query",
            "unless": [
              [
                "show",
              ],
            ],
          },
        },
        "UndecidedQuery": {
          "guards": [],
          "skip": undefined,
        },
        "loadViewerQuery": {
          "guards": [],
          "skip": undefined,
        },
        "viewerNameQuery": {
          "guards": [],
          "skip": undefined,
        },
      }
    `);
    expect(result.diagnostics.map((diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.severity} ${diagnostic.code} ${diagnostic.message}`))
      .toMatchInlineSnapshot(`
        [
          "67:10 warning TACTIQL1102 startQuery() is a hook, and "loadViewer" is neither a component (a capitalized name) nor a hook (a name that starts with use), and it is called outside of rendering (policy.tsx:70:33), where it fails at runtime with an invalid hook call. Rename it to useLoadViewer and call it while rendering; to load data outside of rendering, define the query with defineQuery() and run it with connect(client): api.fetch(definition, arg).",
          "36:10 warning TACTIQL1101 "isTokenValid()" cannot be decided when the query starts, so "viewer" is fetched regardless: policy_UndecidedQuery is sent even when it is false. Assign it to a const before startQuery() (const ok = isTokenValid();) and test that, so the query sends nothing when no root field is read.",
          "56:40 error TACTIQL1100 errorsOf() returns the errors of data shown in spite of them, and policy_NotPartialQuery is not started with { partial: true }: a result with errors throws to the error boundary, so there is never data with errors to ask about. Start it with startQuery({ partial: true }) to show partial data, or drop errorsOf() and handle the error in the boundary.",
          "62:33 error TACTIQL1066 isStale() takes what startQuery() or startPages() returned (or a hook returned of it), so that it knows which query's data it asks about, and "viewer as never" is something else: data read from a query, or data a component received. Pass the query itself, where it starts; a child component that needs to know takes it as a prop computed there.",
        ]
      `);
  });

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
    expect(result.operations.find((operation) => operation.name === 'actionParams_listQuery')!.document).toMatchInlineSnapshot(`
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
    expect(errors.map((diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code}`)).toEqual(['8:86 TACTIQL1007', '15:92 TACTIQL1007']);
    expect(errors[0]!.message).toContain('"again" runs a useAction() function, and the compiler cannot follow "again" back to the useAction() call');
    expect(errors[0]!.message).toContain('Destructure run where useAction is called (const [run] = useAction(fn))');
  });

  it('follows a registry of columns: the functions a const list holds, iterated here or handed to a generic table', () => {
    const tables = compiler.transform(file('registry/tables.ts'))!;
    expect(tables.diagnostics).toEqual([]);
    // Two `cell`s of one list own a fragment each.
    expect(compiler.transform(file('registry/columns.ts'))!.diagnostics).toEqual([]);
    const document = (name: string) => tables.operations.find((operation) => operation.name === `tables_${name}Query`)!.document.replace(/\s+/g, ' ');
    // Another module's registry, through `todoColumns.map((column) => column.cell(todo))`.
    expect(document('RegistryTable')).toContain('todos_40b2a072: todos(limit: 10) { __typename author { __typename name } text }');
    // This module's registry in a `for...of`.
    expect(document('LocalTable')).toContain('comments_cfae54d3: comments(first: 1) { __typename } done');
    expect(document('InlineTable')).toContain('tags');
    // Typed `Column<Todo>[]`, handed to the generic table: what it holds is made here, not fetched.
    expect(document('TypedTable')).toContain('text');
    const errors = compiler.transform(file('registry/tableErrors.ts'))!.diagnostics;
    expect(errors.map((diagnostic) => `${diagnostic.line} ${diagnostic.code}`)).toEqual(['12 TACTIQL1055', '28 TACTIQL1055', '32 TACTIQL1055', '39 TACTIQL1055']);
    expect(errors[0]!.message).toContain('"growing" is changed at tableErrors.ts:6:3 (`growing.push(column)`)');
    // Another module's registry handed to a generic table, which nothing writes to: what its cells read is spread on the rows passed with it.
    const shared = compiler.transform(file('registry/tableErrors.ts'))!.operations.find((operation) => operation.name === 'tableErrors_SharedTableQuery')!;
    expect(shared.document.replace(/\s+/g, ' ')).toContain('todos_bdede9dc: todos(limit: 7) { __typename author { __typename name } text }');
    // A third module adds to a registry, or changes an item of one: every module of the project is searched for writes.
    expect(errors[1]!.message).toContain('"addedColumns" is changed at extend.ts:5:1 (`addedColumns.push({ title: \'Done\', cell: (todo) => String...`)');
    expect(errors[1]!.message).toContain('Write every item where "addedColumns" is declared and have no module add to it or change its items');
    expect(errors[2]!.message).toContain('"changedColumns" is changed at extend.ts:8:1 (`changedColumns[0]!.cell = (todo) => todo.author?.name ?? \'\'`)');
    expect(errors[3]!.message).toContain('"ownColumns" is changed at extend.ts:11:1 (`ownColumns.unshift(');
  });

  it('follows registry cells written as methods, picked by index, or re-mapped (was TACTIQL2001, TACTIQL1007, TACTIQL1055)', () => {
    const picked = compiler.transform(file('registry/picked.tsx'))!;
    expect(picked.diagnostics).toEqual([]);
    const document = (name: string) => picked.operations.find((operation) => operation.name === `picked_${name}Query`)!.document.replace(/\s+/g, ' ');
    // Two `cell(todo) { ... }` methods of one list: a fragment each (merged here), not "Rename one of them".
    expect(document('MethodTable')).toContain('todos(limit: 2) { __typename done id text }');
    // `methodColumns[0]!.sortKey?.(a)` through a const, and `todoColumns[0]!.cell(todo)`: every item the index may pick.
    expect(document('Sorted')).toContain('todos(limit: 3) { __typename author { __typename name } id text }');
    // `todoColumns.map((column) => ({ ...column, id: column.title }))`: the cells of the list it is made from.
    expect(document('Remapped')).toContain('todos(limit: 4) { __typename author { __typename name } id text }');
  });

  it('reads off the structure of a generic type of the project whether it holds data of its type argument', () => {
    // `Formatter<Todo>` takes a todo in `format` and holds none; `Getter<Todo>` returns one from `get()`.
    const generics = compiler.transform(file('registry/generics.ts'))!;
    // `holderText({ value: todo })`: the holder's fragment is spread on what it holds (was TACTIQL1007 "only named functions do").
    expect(generics.diagnostics).toEqual([]);
    expect(generics.operations.find((operation) => operation.name === 'generics_FormattedQuery')!.document).toContain('text');
    expect(generics.operations.find((operation) => operation.name === 'generics_HeldQuery')!.document).toContain('...generics_holderText_holder');
    // What a method of a generic interface returns is what the object was made with, not what the call passes (was: nothing fetched, no error).
    const got = compiler.transform(file('registry/genericsErrors.ts'))!;
    expect(got.diagnostics.map((diagnostic) => `${diagnostic.line} ${diagnostic.code}`)).toEqual(['10 TACTIQL1001']);
    expect(got.diagnostics[0]!.message).toContain('"getter.get" is a method of a type of the project (get(): Row;), and the compiler does not follow which object\'s method runs to what it returns. Pass the data itself');
    const formatters = compiler.transform(file('registry/formatters.tsx'))!;
    // A formatter a call makes is no data (was TACTIQL1001); one kept in state holds a function the compiler cannot see (was: nothing fetched, no error).
    expect(formatters.diagnostics.map((diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code}`)).toEqual(['30:39 TACTIQL1055']);
    expect(formatters.diagnostics[0]!.message).toContain('Cannot see which function "formatter" puts in "format"');
    expect(formatters.operations.find((operation) => operation.name === 'formatters_CalledQuery')!.document).toContain('...formatters_Show_todo');
  });

  it('reports reads it cannot attribute to a query', () => {
    const { diagnostics } = compiler.transform(file('errors.ts'))!;
    expect(diagnostics.map((diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code}`)).toEqual([
      '7:10 TACTIQL1001',
      '13:24 TACTIQL1004',
      '17:33 TACTIQL1005',
    ]);
    expect(diagnostics[2]!.message).toContain('Compute the value in the parent and pass the result as a prop of dynamicFragment.');
  });

  it('turns parameters of fragment functions into fragment arguments', () => {
    expect(documents('ArgList.tsx')).toMatchInlineSnapshot(`
      "query ArgListQuery($detailed: Boolean!) {
        todos_c05b16f7: todos(limit: 5) {
          __typename
          id
          ...ArgItem_todo_05442731
        }
      }

      fragment ArgItem_todo_05442731 on Todo {
        __typename
        author @include(if: $detailed) {
          __typename
          name
        }
        comments_6f3bf6b4: comments(first: 5) {
          __typename
          body
        }
        text
      }

      query ArgList_ArgRowsQuery {
        todos {
          __typename
          done
          id
          ...ArgItem_todo_4da97800
        }
      }

      fragment ArgItem_todo_4da97800 on Todo {
        __typename
        author {
          __typename
          name
        }
        comments_6f3bf6b4: comments(first: 3) {
          __typename
          body
        }
        done
        text
      }

      query ArgList_ArgPageQuery($expanded: Boolean!, $first: Int = 2, $has_count: Boolean!, $count: Int) {
        todos_40b2a072: todos(limit: 10) {
          __typename
          id
          ...ArgBoth_todo_9d26a7f7
          ...ArgProps_todo_2daeff7d
          ...ArgSection_todos_07cb16a6
        }
      }

      fragment ArgBoth_todo_9d26a7f7 on Todo {
        __typename
        comments_4b8075e8: comments(first: $count) @include(if: $has_count) {
          __typename
        }
      }

      fragment ArgItem_todo_fe6d1ceb on Todo {
        __typename
        author @include(if: $expanded) {
          __typename
          name
        }
        comments_6f3bf6b4: comments(first: $first) {
          __typename
          body
        }
        done
        text
      }

      fragment ArgProps_todo_2daeff7d on Todo {
        __typename
        author @include(if: $expanded) {
          __typename
          avatar_8958ccf1: avatar(size: 32)
        }
      }

      fragment ArgSection_todos_07cb16a6 on Todo {
        __typename
        id
        ...ArgItem_todo_fe6d1ceb
      }

      query ArgList_ArgSpreadQuery {
        todo_58c353e4: todo(id: "1") {
          __typename
          ...ArgItem_todo_2de8a4f2
        }
      }

      fragment ArgItem_todo_2de8a4f2 on Todo {
        __typename
        author {
          __typename
          name
        }
        comments_6f3bf6b4: comments(first: 4) {
          __typename
          body
        }
        done
        text
      }

      query ArgList_ArgTwiceQuery {
        todo_6eb47651: todo(id: "2") {
          __typename
          ...ArgItem_todo_4da97800
          ...ArgItem_todo_be83eb14
        }
      }

      fragment ArgItem_todo_4da97800 on Todo {
        __typename
        author {
          __typename
          name
        }
        comments_6f3bf6b4: comments(first: 3) {
          __typename
          body
        }
        done
        text
      }

      fragment ArgItem_todo_be83eb14 on Todo {
        __typename
        comments_6f3bf6b4: comments(first: 3) {
          __typename
          body
        }
        done
        text
      }
      "
    `);
    const { code } = compiler.transform(file('ArgList.tsx'))!;
    expect(code).toContain('startQuery($tactiql_ArgListQuery, { detailed: !!(props.detailed) })');
    expect(code).toContain(
      'startQuery($tactiql_ArgList_ArgPageQuery, { expanded: !!(props.expanded), first: props.first, has_count: !!(props.count), count: props.count })',
    );
    // The child module compiles against the unsubstituted arguments: the alias is the
    // same whatever the callers pass, looked up in the keys a site may pass it.
    expect(compiler.transform(file('ArgItem.tsx'))!.code).toContain('todo[$tactiqlKeys?.comments_6f3bf6b4 ?? "comments_6f3bf6b4"].map(');
    expect(compiler.analyze(file('ArgBoth.tsx'))!.edits.map((edit) => edit.text)).toEqual(['comments_4b8075e8', '']);
  });

  it('widens guards that do not hold what the caller passed', () => {
    expect(documents('ArgEdge.tsx')).toMatchInlineSnapshot(`
      "query ArgEdge_EdgeQuery($expanded: Boolean!) {
        todo_8d3818bc: todo(id: "3") {
          __typename
          ...ArgEdge_Flipped_todo
          ...ArgEdge_Pair_todo_5bd6b78c
          ...ArgEdge_Whole_todo_c514e8e0
        }
      }

      fragment ArgEdge_Flag_todo_6f66eab7 on Todo {
        __typename
        done @include(if: $expanded)
      }

      fragment ArgEdge_Flag_todo_f4fd6c1e on Todo {
        __typename
      }

      fragment ArgEdge_Flipped_todo on Todo {
        __typename
        text
      }

      fragment ArgEdge_Pair_todo_5bd6b78c on Todo {
        __typename
        ...ArgEdge_Flag_todo_6f66eab7
        ...ArgEdge_Flag_todo_f4fd6c1e
      }

      fragment ArgEdge_Whole_todo_c514e8e0 on Todo {
        __typename
        id
      }
      "
    `);
    const edge = native.transform(file('ArgEdge.tsx'))!.operations[0]!;
    expect(edge.diagnostics).toEqual([]);
    expect(edge.persistedDocument).toMatchInlineSnapshot(`
      "query ArgEdge_EdgeQuery {
        todo_8d3818bc: todo(id: "3") {
          __typename
          ...ArgEdge_Flipped_todo
          ...ArgEdge_Pair_todo
          ...ArgEdge_Whole_todo(props: true)
        }
      }

      fragment ArgEdge_Flag_todo($on: Boolean! = false) on Todo {
        __typename
        done @include(if: $on)
      }

      fragment ArgEdge_Flipped_todo on Todo {
        __typename
        text
      }

      fragment ArgEdge_Pair_todo on Todo {
        __typename
        ...ArgEdge_Flag_todo(on: true)
      }

      fragment ArgEdge_Whole_todo($props: Boolean! = false) on Todo {
        __typename
        id @include(if: $props)
      }
      "
    `);
    expect(edge.variables.map((variable) => variable.name)).toEqual(['expanded']);
  });

  it('describes fragment arguments in the IR', () => {
    const fragment = compiler.analyze(file('ArgItem.tsx'))!.fragments.get('ArgItem_todo')!;
    expect(fragment.arguments.map((arg) => `${arg.name}: ${arg.use} ${arg.type} = ${arg.default?.kind === 'constant' ? arg.default.text : '-'}`)).toEqual([
      'comments: value Int = 3',
      'showAuthor: guard Boolean! = false',
      'not_compact: not Boolean! = true',
    ]);
  });

  it('reports fragment arguments that cannot be bound where they are passed', () => {
    const { diagnostics } = compiler.transform(file('argErrors.tsx'))!;
    expect(diagnostics.map((diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code}`)).toEqual([
      '7:54 TACTIQL1011',
      '12:66 TACTIQL1012',
      '18:67 TACTIQL2005',
      '24:39 TACTIQL1012',
    ]);
    const [missing, row, conflict, spread] = diagnostics.map((diagnostic) => diagnostic.message);
    expect(missing).toContain('ArgProps_todo needs "size" (Int!)');
    expect(row).toContain('"todo.text.length" is not');
    expect(conflict).toContain('at argErrors.tsx:18:34 with comments: 1, and here with comments: 2');
    expect(spread).toContain('a spread attribute after it may override it');
  });

  it('prints fragment arguments natively for the persisted document when configured', () => {
    const operations = native.transform(file('ArgList.tsx'))!.operations;
    const page = operations.find((operation) => operation.name === 'ArgList_ArgPageQuery')!;
    expect(page.persistedDocument).toMatchInlineSnapshot(`
      "query ArgList_ArgPageQuery($expanded: Boolean!, $first: Int = 2, $has_count: Boolean!, $count: Int) {
        todos_40b2a072: todos(limit: 10) {
          __typename
          id
          ...ArgBoth_todo(has_limit: $has_count, limit: $count)
          ...ArgProps_todo(size: 32, withAvatar: $expanded)
          ...ArgSection_todos(expanded: $expanded, first: $first)
        }
      }

      fragment ArgBoth_todo($has_limit: Boolean! = false, $limit: Int) on Todo {
        __typename
        comments_4b8075e8: comments(first: $limit) @include(if: $has_limit) {
          __typename
        }
      }

      fragment ArgItem_todo($comments: Int = 3, $not_compact: Boolean! = true, $showAuthor: Boolean! = false) on Todo {
        __typename
        author @include(if: $showAuthor) {
          __typename
          name
        }
        comments_6f3bf6b4: comments(first: $comments) {
          __typename
          body
        }
        done @include(if: $not_compact)
        text
      }

      fragment ArgProps_todo($size: Int!, $withAvatar: Boolean! = false) on Todo {
        __typename
        author @include(if: $withAvatar) {
          __typename
          avatar_8958ccf1: avatar(size: $size)
        }
      }

      fragment ArgSection_todos($expanded: Boolean! = false, $first: Int = 2) on Todo {
        __typename
        id
        ...ArgItem_todo(comments: $first, showAuthor: $expanded)
      }
      "
    `);
    // The client keeps the inline document; the id is that of the persisted one.
    const inline = compiler.transform(file('ArgList.tsx'))!.operations;
    expect(operations.map((operation) => operation.document)).toEqual(inline.map((operation) => operation.document));
    expect(page.id).toBe(createHash('sha256').update(page.persistedDocument).digest('hex'));
    expect(page.persistedDocument).not.toBe(page.document);
    const rows = operations.find((operation) => operation.name === 'ArgList_ArgRowsQuery')!;
    expect(rows.persistedDocument).toContain('...ArgItem_todo(showAuthor: true)');
    const spread = operations.find((operation) => operation.name === 'ArgList_ArgSpreadQuery')!;
    expect(spread.persistedDocument).toContain('...ArgItem_todo(comments: 4, not_compact: true, showAuthor: true)');
    // GraphQL rejects one fragment spread twice with different arguments: guards widen.
    const twice = operations.find((operation) => operation.name === 'ArgList_ArgTwiceQuery')!;
    expect(twice.diagnostics).toEqual([]);
    expect(twice.persistedDocument).toContain('    ...ArgItem_todo(showAuthor: true)\n  }');
    expect(native.check([file('ArgList.tsx')]).manifest[page.id]).toBe(page.persistedDocument);
    // Documents without fragment arguments are the same either way.
    expect(native.transform(file('TodoList.tsx'))!.operations[0]!.persistedDocument).toBe(
      compiler.transform(file('TodoList.tsx'))!.operations[0]!.document,
    );
  });

  it('executes inline and native documents to the same data', () => {
    const schema = buildSchema(readFileSync(join(root, 'schema.graphql'), 'utf8'));
    const todos = [1, 2, 3].map((n) => ({
      id: String(n),
      text: `todo ${n}`,
      done: n % 2 === 0,
      author: { id: `u${n}`, name: `user ${n}`, avatar: ({ size }: { size: number }) => `avatar-${size}`, todos: [] },
      comments: ({ first }: { first?: number | null }) =>
        Array.from({ length: first ?? 5 }, (_, index) => ({ id: `c${index}`, body: `comment ${index}` })),
    }));
    const rootValue = { todos: ({ limit }: { limit?: number }) => todos.slice(0, limit ?? undefined) };

    const page = native.transform(file('ArgList.tsx'))!.operations.find((operation) => operation.name === 'ArgList_ArgPageQuery')!;
    const run = (operation: LinkedOperation, props: Record<string, unknown>) => {
      // The variables as compiled code computes them from the component's props.
      const variableValues = Object.fromEntries(
        operation.variables.map((variable) => [variable.name, new Function('props', `return ${variable.expr}`)(props)]),
      );
      const results = [
        parse(operation.document),
        parse(operation.persistedDocument, { experimentalFragmentArguments: true }),
      ].map((document) => executeSync({ schema, document, rootValue, variableValues }));
      for (const result of results) expect(result.errors).toBeUndefined();
      expect(JSON.parse(JSON.stringify(results[1]!.data))).toEqual(JSON.parse(JSON.stringify(results[0]!.data)));
      return JSON.parse(JSON.stringify(results[0]!.data)).todos_40b2a072[0];
    };

    const expanded = run(page, { expanded: true, count: 2, first: 1 });
    expect(expanded.author).toEqual({ __typename: 'User', name: 'user 1', avatar_8958ccf1: 'avatar-32' });
    expect(expanded.comments_6f3bf6b4).toHaveLength(1);
    expect(expanded.comments_4b8075e8).toHaveLength(2);

    const collapsed = run(page, { expanded: false, count: 0 });
    expect(collapsed.author).toBeUndefined();
    expect(collapsed.comments_6f3bf6b4).toHaveLength(2); // ArgSection's default
    expect(collapsed.comments_4b8075e8).toBeUndefined();
  });

  /** The linked operation of a fixture, in inline or native mode, without diagnostics. */
  const operation = (name: string, operationName: string, mode: 'inline' | 'native' = 'inline') => {
    const result = (mode === 'native' ? native : compiler).transform(file(name))!;
    const found = result.operations.find((candidate) => candidate.name === operationName)!;
    expect(found.diagnostics).toEqual([]);
    return found;
  };

  it('keeps a key with a dot apart from a property path', () => {
    const dotted = operation('argBindings.tsx', 'argBindings_DottedKeysQuery', 'native');
    expect(dotted.persistedDocument).toContain('...argBindings_Dotted_todo(a_b: true, a_b_2: false)');
    expect(dotted.persistedDocument).toContain('done @include(if: $a_b_2)');
    expect(dotted.persistedDocument).toContain('text @include(if: $a_b)');
    expect(dotted.document).toContain('  text\n');
    expect(dotted.document).not.toContain('done');
  });

  it('names and prints fragment arguments the same whatever order they are read in', () => {
    const source = compiler.analyze(file('argBindings.tsx'))!.sourceText;
    const reversed = source.replace('[a && todo.text, b && todo.done]', '[b && todo.done, a && todo.text]');
    expect(reversed).not.toBe(source);
    const linked = (text: string, backend: Compiler) =>
      backend.transform(file('argBindings.tsx'), text)!.operations.find((op) => op.name === 'argBindings_ReadOrderQuery')!;
    try {
      for (const backend of [compiler, native]) {
        const [before, after] = [linked(source, backend), linked(reversed, backend)];
        expect(after.persistedDocument).toBe(before.persistedDocument);
        expect(after.id).toBe(before.id);
      }
      expect(linked(source, native).persistedDocument).toContain('...argBindings_Ordered_todo(a: true, b: true)');
    } finally {
      compiler.transform(file('argBindings.tsx'), source);
      native.transform(file('argBindings.tsx'), source);
    }
  });

  it('names specializations apart when their hashes clash', () => {
    // Both hashes start with 344429be: the names take one more character each.
    const { document } = operation('argBindings.tsx', 'argBindings_HashClashQuery');
    expect(document).toContain('todo(id: "1") {\n    __typename\n    ...argBindings_Page_todo_344429bef\n');
    expect(document).toContain('todo(id: "2") {\n    __typename\n    ...argBindings_Page_todo_344429bea\n');
    expect(document).toContain('fragment argBindings_Page_todo_344429bef on Todo {\n  __typename\n  comments_193cb8ad: comments(first: 39145)');
    expect(document).toContain('fragment argBindings_Page_todo_344429bea on Todo {\n  __typename\n  comments_193cb8ad: comments(first: 61908)');
  });

  /**
   * Runs an operation's inline and native documents with the variables compiled code
   * sends for `props` (as JSON, so `undefined` is left out) and returns the data of
   * `todo(id: "1")`, which both documents must agree on.
   */
  const executeTodo = (operation: LinkedOperation, props: Record<string, unknown> | undefined, widened = false) => {
    const schema = buildSchema(readFileSync(join(root, 'schema.graphql'), 'utf8'));
    const todo = {
      id: '1',
      text: 'todo 1',
      done: false,
      author: { id: 'u1', name: 'user 1', avatar: ({ size }: { size: number }) => `avatar-${size}`, todos: [] },
      comments: ({ first }: { first?: number | null }) =>
        Array.from({ length: first ?? 5 }, (_, index) => ({ id: `c${index}`, body: `comment ${index}` })),
    };
    const variableValues = JSON.parse(JSON.stringify(Object.fromEntries(
      operation.variables.map((variable) => [variable.name, new Function('props', `return ${variable.expr}`)(props)]),
    )));
    const results = [
      parse(operation.document),
      parse(operation.persistedDocument, { experimentalFragmentArguments: true }),
    ].map((document) => executeSync({ schema, document, rootValue: { todo: () => todo }, variableValues }));
    for (const result of results) expect(result.errors).toBeUndefined();
    const [inline, persisted] = results.map((result) => JSON.parse(JSON.stringify(result.data)));
    if (!widened) expect(persisted).toEqual(inline);
    return Object.values((widened ? persisted : inline) as Record<string, Record<string, unknown>>)[0]!;
  };
  /** The data of the native document, which may fetch more where guards widened. */
  const executeTodoNative = (operation: LinkedOperation, props: Record<string, unknown> | undefined) =>
    executeTodo(operation, props, true);

  it('lets undefined take the receiving default before a guard is tested', () => {
    for (const name of ['argDefaults_GuardDefaultQuery', 'argDefaults_GuardForwardQuery']) {
      const guard = operation('argDefaults.tsx', name, 'native');
      expect(executeTodo(guard, {}).text).toBe('todo 1');
      expect(executeTodo(guard, { show: true }).text).toBe('todo 1');
      expect(executeTodo(guard, { show: false }).text).toBeUndefined();
      expect(executeTodo(guard, { show: null }).text).toBeUndefined();
    }
  });

  it('gives value arguments passed through the default of the child they reach', () => {
    const value = operation('argDefaults.tsx', 'argDefaults_ValueDefaultQuery', 'native');
    const comments = (data: Record<string, unknown>) =>
      Object.entries(data).find(([key]) => key.startsWith('comments_'))?.[1] as unknown[] | undefined;
    const avatar = (data: Record<string, unknown>) =>
      Object.entries(data.author as Record<string, unknown>).find(([key]) => key.startsWith('avatar_'))?.[1];
    const defaults = executeTodo(value, {});
    expect(comments(defaults)).toHaveLength(3);
    expect(avatar(defaults)).toBe('avatar-32');
    const given = executeTodo(value, { first: 1, size: 8 });
    expect(comments(given)).toHaveLength(1);
    expect(avatar(given)).toBe('avatar-8');
  });

  it('applies defaults of enclosing parameters and of aliased props', () => {
    const enclosing = operation('argDefaults.tsx', 'argDefaults_EnclosingDefaultQuery', 'native');
    const data = executeTodo(enclosing, {});
    expect(data).toMatchObject({ text: 'todo 1', done: false, id: '1' });
    expect(enclosing.persistedDocument).toContain('...argDefaults_Enclosing_todo(show: true)');
    // Passed explicitly, the parameter's default no longer applies.
    expect(enclosing.variables.map((variable) => variable.expr)).toContain(
      '!!((props.options === undefined ? {"show":true} : props.options)?.show)',
    );
  });

  const bindingErrors = () => compiler.transform(file('argBindingErrors.tsx'))!.diagnostics;

  it('lets computed keys override what an object literal passes before them', () => {
    const computed = operation('argBindings.tsx', 'argBindings_ComputedKeysQuery', 'native');
    expect(computed.document).toContain('comments(first: 2)');
    expect(computed.document).toContain('comments(first: 3)');
    // A key that may be "on" makes the guard unknown: it widens.
    expect(computed.document).toMatch(/fragment argBindings_Flag_todo_\w+ on Todo \{\n  __typename\n  text\n\}/);
    expect(computed.persistedDocument).toContain('...argBindings_Flag_todo(on: true)');

    const [diagnostic] = bindingErrors().filter((each) => each.line === 9);
    expect(`${diagnostic!.column} ${diagnostic!.code}`).toBe('31 TACTIQL1012');
    expect(diagnostic!.message).toContain(`the computed key in "['n' + '']: 2" after it may override it`);
  });

  it('does not bind fragment arguments to values that change after the query starts', () => {
    // Guards widen: `text` and `done` are fetched whatever the values.
    const reassigned = operation('argBindings.tsx', 'argBindings_ReassignedQuery', 'native');
    expect(reassigned.variables).toEqual([]);
    expect(reassigned.document).toMatch(/fragment argBindings_Flag_todo_\w+ on Todo \{\n  __typename\n  text\n\}/);
    expect(reassigned.document).toContain('fragment argBindings_Aliasing_todo on Todo {\n  __typename\n  done\n}');
    // Values are errors.
    const errors = bindingErrors().filter((each) => each.line > 9 && each.line < 30).sort((a, b) => a.start - b.start);
    expect(errors.map((each) => `${each.line}:${each.column} ${each.code}`)).toEqual(['16:39 TACTIQL1012', '22:33 TACTIQL1005']);
    expect(errors[0]!.message).toContain('"first" is assigned to after it is declared');
    expect(errors[1]!.message).toContain('Mutating assigns to it or changes it through an alias');
  });

  it('gives a required fragment argument narrowed by an early exit a placeholder where it is missing', () => {
    const early = operation('argEarlyExit.tsx', 'argEarlyExit_EarlyExitQuery', 'native');
    expect(early.variables.map((variable) => `${variable.name}: ${variable.type} = ${variable.expr}`)).toEqual([
      'opts: Boolean! = !!(p.opts)',
      'size: Int! = p.opts?.size != null ? p.opts?.size : 0',
    ]);
  });

  it('sends guarded arguments of fields read from a mutation result through the executor call', () => {
    const { code, diagnostics } = compiler.transform(file('executors/guarded.ts'))!;
    expect(diagnostics).toEqual([]);
    expect(code).toContain('"addTodo", { size: (p.opts ? p.opts.size : undefined) ?? undefined })');
    // Undefined when the guard does not hold: the variable falls back to its placeholder default.
    expect(code).toContain('mutation guarded_guardedResult_addTodoMutation($size: Int = 0)');
  });

  it('evaluates bindings where the query starts without running into the guards around them', () => {
    const optional = operation('argBindings.tsx', 'argBindings_OptionalQuery', 'native');
    expect(optional.variables.map((variable) => variable.expr)).toEqual(['!!(props?.show)', '!!(props) ? props?.size : 0']);
    // Without props the source never reaches the children; the query still starts.
    expect(executeTodo(optional, undefined)).not.toHaveProperty('text');
    const given = executeTodo(optional, { show: true, size: 8 });
    expect(given.text).toBe('todo 1');
    expect(given.author).toMatchObject({ avatar_8958ccf1: 'avatar-8' });

    const [unsure] = bindingErrors().filter((each) => each.line === 37);
    expect(`${unsure?.column} ${unsure?.code}`).toBe('40 TACTIQL1012');
    expect(unsure!.message).toContain('only runs behind a condition the query cannot evaluate when it starts');
  });

  it('compares fragment arguments where fragments meet, through wrappers too', () => {
    // Values: an error at the second wrapper, naming the first.
    const [wrapped] = bindingErrors().filter((each) => each.line === 50);
    expect(`${wrapped?.column} ${wrapped?.code}`).toBe('51 TACTIQL2005');
    expect(wrapped!.message).toContain(
      'The same object gets comments(first: 1) through One (argBindingErrors.tsx:50:30) and comments(first: 2) through Two (argBindingErrors.tsx:50:51)',
    );
    expect(wrapped!.help).toMatchInlineSnapshot(`
      "Read comments with the same arguments on both paths:
        comments(first: 1) through One, at argBindingErrors.tsx:50:30
        comments(first: 2) through Two, at argBindingErrors.tsx:50:51
      Or give one of them its own query: render it from a component that starts one."
    `);
    // Guards: the native document widens them wherever they meet, so it stays valid.
    const wrappers = operation('argBindings.tsx', 'argBindings_GuardWrappersQuery', 'native');
    expect(wrappers.persistedDocument.match(/\.\.\.argBindings_Flag_todo\(on: true\)/g)).toHaveLength(2);
    expect(wrappers.document).toContain('text\n');
    const both = operation('argDefaults.tsx', 'argDefaults_GuardBothQuery', 'native');
    expect(both.persistedDocument.match(/\.\.\.argDefaults_Shown_todo\(show: true\)/g)).toHaveLength(2);
    expect(executeTodoNative(both, { show: false }).text).toBe('todo 1');
  });

  it('specializes the native document where values meet across fragments', () => {
    // `operation` checks that each compiles without diagnostics, TACTIQL2003 included.
    for (const name of ['Twice', 'SameField', 'Nested']) operation('argNative.tsx', `argNative_${name}Query`, 'native');
    const twice = operation('argNative.tsx', 'argNative_TwiceQuery', 'native');
    expect(twice.persistedDocument).toContain('...argNative_Child_todo_a61bedd2\n    ...argNative_Wrapper_todo_a61bedd2\n');
    expect(twice.persistedDocument).not.toContain('($first');
    // Only spreads whose values meet are specialized; the others keep their arguments.
    const nested = operation('argNative.tsx', 'argNative_NestedQuery', 'native');
    expect(nested.persistedDocument).toContain('...argNative_Bodies_todo(first: $n)');
    expect(nested.persistedDocument).toContain('...argNative_TodoAvatar_todo_58828ee7');
    // A constant passed both ways prints the same: nothing to specialize.
    const constant = operation('argNative.tsx', 'argNative_ConstantQuery', 'native');
    expect(constant.persistedDocument.match(/\.\.\.argNative_Child_todo\(first: 3\)/g)).toHaveLength(2);
  });

  /**
   * Runs a document against the test schema with every field answered from its type,
   * its path and its arguments, so documents that select or pass anything differently
   * get different data.
   */
  const mockSchema = buildSchema(readFileSync(join(root, 'schema.graphql'), 'utf8'));
  const mock = (type: GraphQLOutputType, path: string, args: Record<string, unknown>): unknown => {
    const nullable = getNullableType(type);
    if (isListType(nullable)) {
      const length = typeof args.first === 'number' ? args.first : typeof args.limit === 'number' ? args.limit : 2;
      return Array.from({ length }, (_, index) => mock(nullable.ofType, `${path}.${index}`, {}));
    }
    if (isAbstractType(nullable)) return { __typename: mockSchema.getPossibleTypes(nullable)[0]!.name, path };
    if (isObjectType(nullable)) return { path };
    if (isEnumType(nullable)) return nullable.getValues()[0]!.value;
    return nullable.name === 'Int' ? path.length : nullable.name === 'Boolean' ? path.length % 2 === 0 : path;
  };
  const fieldResolver: GraphQLFieldResolver<{ path: string }, unknown> = (source, args, _context, info) =>
    mock(info.returnType, `${source.path}.${info.fieldName}(${JSON.stringify(args)})`, args);
  const variableValue = (type: GraphQLInputType, flag: boolean): unknown => {
    const nullable = getNullableType(type);
    if (isListType(nullable)) return [];
    if (isEnumType(nullable)) return nullable.getValues()[0]!.value;
    return ({ Boolean: flag, Int: 2, Float: 2, String: 's', ID: '1' } as Record<string, unknown>)[nullable.name] ?? {};
  };
  const executeMock = (document: string, native: boolean, linked: LinkedOperation, flag: boolean) => {
    const variableValues = Object.fromEntries(linked.variables.map((variable) => {
      const type = typeFromAST(mockSchema, parseType(variable.type)) as GraphQLInputType;
      return [variable.name, variableValue(type, flag)];
    }));
    const result = executeSync({
      schema: mockSchema,
      document: parse(document, { experimentalFragmentArguments: native }),
      rootValue: { path: 'root' },
      variableValues,
      fieldResolver,
      typeResolver: (value) => (value as { __typename: string }).__typename,
    });
    expect(result.errors, `${linked.name}${native ? ' (native)' : ''}`).toBeUndefined();
    return JSON.parse(JSON.stringify(result.data)) as unknown;
  };
  /** Whether every value of `inner` is in `outer`: a native document may fetch more where guards widened. */
  const within = (inner: unknown, outer: unknown): boolean => {
    if (typeof inner !== 'object' || inner === null) return inner === outer;
    if (typeof outer !== 'object' || outer === null || Array.isArray(inner) !== Array.isArray(outer)) return false;
    return Object.entries(inner).every(([key, value]) => key in outer && within(value, (outer as Record<string, unknown>)[key]));
  };

  it('accepts every fragment argument program in native mode that inline mode accepts, fetching the same', () => {
    const fixtures = readdirSync(join(root, 'src')).filter((name) => /^arg/i.test(name));
    expect(fixtures.length).toBeGreaterThan(10);
    const located = (each: { file: string; line: number; column: number; code: string; message: string }) =>
      `${each.file}:${each.line}:${each.column} ${each.code} ${each.message}`;
    let executed = 0;
    for (const name of fixtures) {
      const inline = compiler.transform(file(name))!;
      const nativeResult = native.transform(file(name))!;
      expect(nativeResult.diagnostics.map(located), name).toEqual(inline.diagnostics.map(located));
      for (const linked of inline.operations) {
        const other = nativeResult.operations.find((candidate) => candidate.name === linked.name)!;
        expect(other.diagnostics.map(located), linked.name).toEqual(linked.diagnostics.map(located));
        // The client sends the inline document in both modes.
        expect(other.document, linked.name).toBe(linked.document);
        if (linked.diagnostics.length || linked.kind === 'subscription') continue;
        // Guards all true: a widened guard fetches what the inline document fetches.
        expect(executeMock(other.persistedDocument, true, other, true), linked.name).toEqual(executeMock(linked.document, false, linked, true));
        const [plain, widened] = [executeMock(linked.document, false, linked, false), executeMock(other.persistedDocument, true, other, false)];
        expect(within(plain, widened), linked.name).toBe(true);
        executed++;
      }
    }
    expect(executed).toBeGreaterThan(20);
  });

  it('asks the checker for the type of a receiver that a predicate or an assertion narrows', () => {
    // Both reads narrow a `{}` to Todo; reusing the declared `{}` would select nothing, silently.
    const { diagnostics } = compiler.transform(file('narrowedReceivers.tsx'))!;
    expect(diagnostics.map((each) => `${each.line}:${each.column} ${each.code}`)).toEqual(['9:25 TACTIQL1001', '14:10 TACTIQL1001']);
  });

  it('links props passed on through many levels in polynomial time', () => {
    // 2^14 prop paths reach L0: past a limit, components stop passing them through
    // and their guards widen, instead of linking every path.
    for (const backend of [compiler, native]) {
      const started = performance.now();
      const fanOut = backend.transform(file('argFanout.tsx'))!.operations[0]!;
      expect(performance.now() - started).toBeLessThan(1000);
      expect(fanOut.diagnostics).toEqual([]);
      expect(fanOut.variables).toEqual([]);
      expect(fanOut.document).toMatch(/fragment argFanout_L0_todo_\w+ on Todo \{\n  __typename\n  text\n\}/);
    }
    // A value that is not passed through any more is an error where it is passed on.
    const [overflow] = bindingErrors().filter((each) => each.line === 92);
    expect(`${overflow?.column} ${overflow?.code}`).toBe('12 TACTIQL1040');
    expect(overflow!.message).toContain('argBindingErrors_Many_todo passes more than 32 props on to the components it renders');
  });

  it('picks up edited files', () => {
    const source = compiler.analyze(file('basic.ts'))!.sourceText;
    const edited = source.replace('x.id', 'x.text');
    expect(compiler.transform(file('basic.ts'), edited)!.operations[0]!.document).toContain('text');
    expect(compiler.transform(file('basic.ts'), source)!.operations[0]!.document).not.toContain('text');
  });

  /** The compiled module without the artifact declarations on its first line. */
  const body = (name: string) => compiler.transform(file(name))!.code!.split('\n').slice(1).join('\n');

  it('compiles every mutation call site into its own operation', () => {
    expect(documents('mutations.tsx')).toMatchInlineSnapshot(`
      "mutation mutations_onSubmit_addTodoMutation($text: String!, $first: Int) {
        addTodo(done: false, text: $text) {
          __typename
          comments_115ad97c: comments(first: $first) {
            __typename
          }
          id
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

      mutation mutations_save_addTodoMutation($text: String!, $done: Boolean! = true) {
        addTodo(done: $done, text: $text) {
          __typename
          text
        }
      }

      mutation mutations_rename_updateTodoMutation($id: ID!, $text: String) {
        updateTodo(input: {id: $id, text: $text}) {
          __typename
        }
      }

      mutation mutations_clear_clearCompletedMutation {
        clearCompleted
      }
      "
    `);
  });

  it('rewrites mutation calls, keeping argument values where they are written', () => {
    expect(body('mutations.tsx')).toMatchInlineSnapshot(`
      "import { TodoItem } from './TodoItem';

      export function AddTodo(props: { first: number }) {
        const mutation = startMutation();

        async function onSubmit(text: string) {
          const todo = await mutation($tactiql_mutations_onSubmit_addTodoMutation, "addTodo", { text: text.trim(), first: props.first });
          console.log(todo.id, todo.comments_115ad97c.length);
          return <TodoItem todo={todo} />;
        }

        return <form onSubmit={() => onSubmit('new')} />;
      }

      export function EditTodo({ mutation, input }: { mutation: $Mutation; input: { text: string } }) {
        const save = () => mutation($tactiql_mutations_save_addTodoMutation, "addTodo", (($tactiql) => ({ text: $tactiql.text, done: $tactiql.done }))(input)).then((todo) => todo.text);
        const rename = (id: string) => mutation($tactiql_mutations_rename_updateTodoMutation, "updateTodo", { id: id, text: input.text });
        const clear = () => mutation($tactiql_mutations_clear_clearCompletedMutation, "clearCompleted");
        return [save, rename, clear];
      }
      "
    `);
  });

  it('compiles subscriptions: latest event, reducers and options', () => {
    expect(documents('subscriptions.tsx')).toMatchInlineSnapshot(`
      "subscription subscriptions_Feed_todoAddedSubscription($authorId: ID) {
        todoAdded(authorId: $authorId) {
          __typename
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

      subscription subscriptions_Feed_todoAddedSubscription2($authorId: ID) {
        todoAdded(authorId: $authorId) {
          __typename
          text
        }
      }

      subscription subscriptions_Feed_todoAddedSubscription3 {
        todoAdded {
          __typename
          ...subscriptions_appendTodo_todo
        }
      }

      fragment subscriptions_appendTodo_all on Todo {
        __typename
        done
      }

      fragment subscriptions_appendTodo_todo on Todo {
        __typename
        done
        ...subscriptions_appendTodo_all
      }

      subscription subscriptions_Feed_tickSubscription {
        tick
      }
      "
    `);
    expect(body('subscriptions.tsx')).toMatchInlineSnapshot(`
      "import { TodoItem } from './TodoItem';

      function appendTodo(all: readonly Todo[] | undefined, todo: Todo): readonly Todo[] {
        return [...(all ?? []), todo];
      }

      export function Feed(props: { authorId: string; paused: boolean }) {
        const subscription = startSubscription();
        const latest = subscription($tactiql_subscriptions_Feed_todoAddedSubscription, "todoAdded", { authorId: props.authorId });
        const texts = subscription($tactiql_subscriptions_Feed_todoAddedSubscription2, "todoAdded", { authorId: props.authorId }, (all: string[] = [], todo) => [...all, todo.text]);
        const todos = subscription($tactiql_subscriptions_Feed_todoAddedSubscription3, "todoAdded", undefined, appendTodo);
        const ticks = subscription($tactiql_subscriptions_Feed_tickSubscription, "tick", undefined, { pause: props.paused });
        return (
          <div>
            {latest && <TodoItem todo={latest} />}
            {texts?.join(', ')}
            {todos?.map((todo) => todo.done)}
            {ticks}
          </div>
        );
      }
      "
    `);
  });

  it('reports what a mutation cannot know when it is sent, and executor fields that are not called', () => {
    const { diagnostics } = compiler.transform(file('executorErrors.ts'))!;
    expect(diagnostics.map((diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code}: ${diagnostic.message}`))
      .toMatchInlineSnapshot(`
        [
          "14:15 TACTIQL1010: Call "mutation.addTodo" directly, like mutation.addTodo({ ... }): each call of a mutation or subscription field is compiled into its own operation, so the field cannot be stored, passed around or picked at runtime.",
          "8:28 TACTIQL1009: "first" must be known when the mutation is sent, because fields read from the result of addTodo() are part of the same request. It comes from that result (mutation.addTodo({ text })), so it is known only once the request is answered: read the field in a follow-up query, in a component that receives the id of the object.",
        ]
      `);
  });

  it('selects what an optimistic value writes, and tells the runtime how to find its objects', () => {
    expect(documents('executors/optimistic.tsx')).toMatchInlineSnapshot(`
      "mutation optimistic_toggle_updateTodoMutation($id: ID!) {
        updateTodo(input: {id: $id}) {
          __typename
          done
          id
          text
        }
      }

      mutation optimistic_assign_updateTodoMutation($id: ID!) {
        updateTodo(input: {id: $id}) {
          __typename
          author {
            __typename
            id
            name
          }
          id
        }
      }

      mutation optimistic_unassign_updateTodoMutation($id: ID!) {
        updateTodo(input: {id: $id}) {
          __typename
          author {
            __typename
          }
          id
        }
      }

      mutation optimistic_pin_pinMutation($id: ID!) {
        pin(id: $id) {
          __typename
          ... on Todo {
            __typename
            done
            id
          }
        }
      }

      mutation optimistic_tag_updateTodoMutation($id: ID!) {
        updateTodo(input: {id: $id}) {
          __typename
          id
          tags
        }
      }
      "
    `);
    const { code } = compiler.transform(file('executors/optimistic.tsx'))!;
    const artifacts = code!.split('\n')[0]!.match(/"optimistic":\{.*?\}\}+/g);
    expect(artifacts).toMatchInlineSnapshot(`
      [
        ""optimistic":{"keys":{"Todo":["id"]}}}",
        ""optimistic":{"keys":{"Todo":["id"]},"fields":{"author":{"keys":{"User":["id"]}}}}}",
        ""optimistic":{"keys":{"Todo":["id"]}}}",
        ""optimistic":{"keys":{"Todo":["id"]}}}",
        ""optimistic":{"keys":{"Todo":["id"]}}}",
      ]
    `);
  });

  it('tells the runtime what a query selects under a nullable object an optimistic value can fill in', () => {
    // Todo.author is nullable, and both Todo and User have an id; fragments are flattened, list levels left out.
    const { code } = compiler.transform(file('TodoList.tsx'))!;
    expect(code!.split('\n')[0]!.match(/"nullable":\{.*?\}\}+/g)).toMatchInlineSnapshot(`
      [
        ""nullable":{"todos_334311d8":{"__typename":0,"id":0,"author":{"__typename":0,"name":0},"done":0,"text":0},"todos_334311d8.author":{"__typename":0,"name":0}}}",
      ]
    `);
  });

  it('reports optimistic values it cannot read or show', () => {
    expect(compiler.transform(file('executors/optimisticErrors.tsx'))!.diagnostics.map((diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code}: ${diagnostic.message}`))
      .toMatchInlineSnapshot(`
        [
          "7:58 TACTIQL1070: Write the optimistic value of updateTodo() as an object literal with the fields to show, like { id: todo.id, done: true } (or a condition between literals, c ? { ... } : null), not "value": the compiler selects every field written in it, so it has to see them.",
          "8:46 TACTIQL1070: Write the optimistic value as an object literal in the call, { optimistic: { id: todo.id, done: !todo.done } }, not as a variable: the compiler selects every field written in it, so it has to see them.",
          "9:60 TACTIQL1070: Write the fields of updateTodo() one by one instead of spreading "todo", like { id: todo.id, done: !todo.done }: every field in an optimistic value is selected by the mutation, and a spread hides which ones (and would copy everything else the object has).",
          "10:58 TACTIQL1071: The Todo in the optimistic value of updateTodo() has no id: objects on screen are found by their key fields, so without it the value changes nothing; write id in it. An object that is being created has no id yet: show it with insert: { into, value } next to optimistic.",
          "11:40 TACTIQL1072: pin() is a Node, which can be Comment or Todo or User: write which one this object is, { __typename: 'Comment', ... }, so the runtime knows which objects to change.",
          "12:54 TACTIQL1072: "TodoEdge" is not a type pin() can be; it can be Comment, Todo, User.",
          "13:64 TACTIQL1073: "comments" takes arguments and returns Comment, which has key fields: the Comment each set of arguments returns is another object, which an optimistic value cannot pick. Write the Comment itself where the result returns it, { id: …, ... }, or leave "comments" out: it shows the new value when the mutation returns. (A field with arguments that returns a scalar or an object without key fields can be written: comments: value, or comments: (args) => value for each set of arguments.)",
          "14:52 TACTIQL1074: addTodos() returns a list ([Todo!]!); an optimistic value changes objects that are on screen, found by their key fields, and cannot add to or remove from a list. Leave it out: lists refresh when the mutation returns (insert: and remove: next to optimistic change lists while it runs).",
          "15:78 TACTIQL1074: "todos" is a list of Todo, written here with objects that are not the list's own. To remove or reorder objects already in it, write it from the list itself, like user.todos.filter((todo) => ...) or [...user.todos].sort(...): each query then shows the list from its own objects. To add an object, insert it next to optimistic: insert: { into: user.todos, value: { id: temporaryId(), ... } }. Or leave it out: the list shows what the mutation returns. (A list of scalars can be written: it is replaced whole.)",
          "16:43 TACTIQL1125: clearCompleted() returns Int!, not an object, so its optimistic value names the objects it changes: write each as an object literal, like { __typename: 'Todo', id: todo.id, done: true }, or a list of them made with todos.map((todo) => ({ __typename: 'Todo', id: todo.id, done: true })), not "1", so the compiler sees which type each is and which fields it writes.",
          "17:64 TACTIQL1075: Todo has no field "isDone" (the nearest is "done"), so an optimistic value cannot show one.",
          "18:44 TACTIQL1070: Write the options of updateTodo() as an object literal in the call, like { optimistic: { id: todo.id, done: true } }, not "options": its type allows an optimistic value, and the compiler has to see that: it selects every field an optimistic value writes.",
          "19:46 TACTIQL1070: "options" may hold an optimistic value, which would be hidden when the options of updateTodo() are spread: the compiler reads it in the call (it selects every field an optimistic value writes). Spread only options without one (a type without an "optimistic" property, like { context }), or write it in the call after the spread, where it wins: { ...rest, optimistic: { id: todo.id, done: true } }.",
          "20:78 TACTIQL1070: "options" may hold an optimistic value, which would replace the one written here when the options of updateTodo() are spread: the compiler reads it in the call (it selects every field an optimistic value writes). Spread only options without one (a type without an "optimistic" property, like { context }), or write it in the call after the spread, where it wins: { ...rest, optimistic: { id: todo.id, done: true } }.",
          "21:46 TACTIQL1070: Write the options of updateTodo() with plain names, like { optimistic: { id: todo.id, done: true } }: "[key]" may be "optimistic", and the compiler has to see an optimistic value: it selects every field an optimistic value writes.",
          "22:46 TACTIQL1070: Write the options of updateTodo() with plain names, like { optimistic: { id: todo.id, done: true } }, { patch: { __typename: 'Todo', id: todo.id, done: true } }, { remove: todo } or { insert: { into: query.todos(), value: { id: temporaryId(), text } } }: "[name]" may be "optimistic", "patch", "remove" or "insert", and the compiler has to see an optimistic value, a patch, objects to remove or an insert: it selects every field an optimistic value writes, it checks which objects and fields a patch writes, it selects the key fields of the objects remove takes and it resolves the list insert.into names.",
        ]
      `);
  });

  const messages = (name: string) =>
    compiler.transform(file(name))!.diagnostics.map((diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code}: ${diagnostic.message}`);

  it('picks an executor field by the value of a constant key, and rejects any other key', () => {
    const result = compiler.transform(file('executors/keys.ts'))!;
    expect(result.operations.map((operation) => operation.name)).toEqual([
      'keys_Ticks_tickSubscription',
      'keys_Ticks_tickSubscription2',
      'keys_Ticks_todoAddedSubscription',
    ]);
    expect(messages('executors/keys.ts')).toMatchInlineSnapshot(`
      [
        "11:18 TACTIQL1030: "props.field" does not name one mutation or subscription field. Call the field by name, like executor.field({ ... }), or index with a constant (const field = 'name'): every call site is compiled into one operation.",
      ]
    `);
  });

  it('reads what a reducer returns from wherever its return values come from', () => {
    expect(documents('executors/reducers.tsx')).toMatchInlineSnapshot(`
      "subscription reducers_Wrapped_todoAddedSubscription {
        todoAdded {
          __typename
          text
        }
      }

      subscription reducers_Wrapped_todoAddedSubscription2 {
        todoAdded {
          __typename
          id
        }
      }

      query reducers_OtherDataQuery {
        todo_5f0c76ad: todo(id: "a") {
          __typename
          text
        }
      }

      subscription reducers_OtherData_todoAddedSubscription {
        todoAdded {
          __typename
        }
      }

      subscription reducers_PreviousOrEvent_todoAddedSubscription {
        todoAdded {
          __typename
          done
        }
      }

      query reducers_ClosureQuery {
        todo_01568196: todo(id: "b") {
          __typename
          author {
            __typename
          }
        }
      }

      subscription reducers_Closure_todoAddedSubscription {
        todoAdded {
          __typename
          ...reducers_pick_event
        }
      }

      fragment reducers_pick_event on Todo {
        __typename
        author {
          __typename
        }
        done
      }

      query reducers_PreviousFromElsewhereQuery {
        todo_cfeb9e3c: todo(id: "c") {
          __typename
          ...reducers_pickPrevious_previous
        }
      }

      fragment reducers_pickPrevious_previous on Todo {
        __typename
        done
      }

      subscription reducers_PreviousFromElsewhere_todoAddedSubscription {
        todoAdded {
          __typename
          ...reducers_pickPrevious_event
        }
      }

      fragment reducers_pickPrevious_event on Todo {
        __typename
        ...reducers_pickPrevious_previous
      }

      fragment reducers_pickPrevious_previous on Todo {
        __typename
        done
      }
      "
    `);
  });

  it('reports a reducer it cannot see', () => {
    expect(messages('executors/reducerErrors.tsx')).toMatchInlineSnapshot(`
      [
        "8:37 TACTIQL1031: Cannot see which function "props.fold ? keep : drop" is, so the fields its events and its result are read with are unknown. Pass the reducer as a function literal, or as the name of a function declared in your code.",
      ]
    `);
  });

  it('inlines literal-typed values only when dropping the expression loses nothing', () => {
    const result = compiler.transform(file('executors/effects.ts'))!;
    expect(result.operations.map((operation) => operation.document.split('\n')[1])).toEqual([
      '  addTodo(text: $text) {',
      '  addTodo(text: "fixed") {',
      '  addTodo(text: "from settings") {',
    ]);
    expect(body('executors/effects.ts')).toContain('mutation($tactiql_effects_Effects_addTodoMutation, "addTodo", { text: next() }),');
  });

  it('reports spread arguments to an executor call', () => {
    expect(messages('executors/spread.ts')).toMatchInlineSnapshot(`
      [
        "5:39 TACTIQL1032: Pass the arguments of addTodo() one by one instead of spreading "...pair": addTodo(args, options), leaving out what you do not need, so the compiler can see the arguments object and the options.",
        "11:28 TACTIQL1032: Pass the arguments of tick() one by one instead of spreading "...rest": tick(reducer, options), leaving out what you do not need, so the compiler can see the arguments object and the options.",
      ]
    `);
  });

  it('drops type arguments of an executor call, leaving a valid call', () => {
    expect(body('executors/typeArguments.ts')).toMatchInlineSnapshot(`
      "
      export function Texts() {
        const subscription = startSubscription();
        return subscription($tactiql_typeArguments_Texts_todoAddedSubscription, "todoAdded", undefined, (all = [], todo) => [...all, todo.text]);
      }
      "
    `);
  });

  /** Runs a compiled fixture's functions; artifacts are passed to executors as they are. */
  const evaluate = (name: string, exports: string[]): Record<string, (...args: unknown[]) => unknown> => {
    const code = compiler.transform(file(name))!.code!.replace(/^.*\n/, '').replaceAll('export function', 'function');
    const emitWarning = process.emitWarning;
    process.emitWarning = () => {}; // stripTypeScriptTypes is experimental
    try {
      const js = stripTypeScriptTypes(code);
      const artifacts = compiler.transform(file(name))!.operations.map((operation) => `const $tactiql_${operation.name} = '${operation.name}';`);
      return new Function(`${artifacts.join('')}${js}; return { ${exports.join(', ')} };`)();
    } finally {
      process.emitWarning = emitWarning;
    }
  };

  it('keeps optional chains on executor calls, skipping the arguments when the executor is absent', () => {
    expect(body('executors/optional.ts')).toMatchInlineSnapshot(`
      "
      export function Optional(mutation: $Mutation | undefined, holder: { mutation?: $Mutation } | undefined, next: () => string) {
        return [
          mutation?.($tactiql_optional_Optional_addTodoMutation, "addTodo", { text: next() }),
          mutation?.($tactiql_optional_Optional_addTodoMutation2, "addTodo", { text: next() }),
          holder?.mutation?.($tactiql_optional_Optional_clearCompletedMutation, "clearCompleted"),
          holder?.mutation!($tactiql_optional_Optional_addTodoMutation3, "addTodo", { text: next() }),
        ];
      }

      export function Present(mutation: $Mutation, next: () => string) {
        return [mutation($tactiql_optional_Present_addTodoMutation, "addTodo", { text: next() }), mutation($tactiql_optional_Present_addTodoMutation2, "addTodo", { text: next() })];
      }
      "
    `);
    const { Optional, Present } = evaluate('executors/optional.ts', ['Optional', 'Present']);
    const calls: unknown[][] = [];
    const next = () => {
      calls.push(['next']);
      return 'text';
    };
    const mutation = (...args: unknown[]) => calls.push(args);
    expect(Optional!(undefined, undefined, next)).toEqual([undefined, undefined, undefined, undefined]);
    expect(calls).toEqual([]);
    Optional!(mutation, { mutation }, next);
    Present!(mutation, next);
    expect(calls.filter((call) => call[0] !== 'next').map((call) => call.slice(0, 2).join(' '))).toEqual([
      'optional_Optional_addTodoMutation addTodo',
      'optional_Optional_addTodoMutation2 addTodo',
      'optional_Optional_clearCompletedMutation clearCompleted',
      'optional_Optional_addTodoMutation3 addTodo',
      'optional_Present_addTodoMutation addTodo',
      'optional_Present_addTodoMutation2 addTodo',
    ]);
  });

  it('sends the variables a fragment spread on a mutation result needs', () => {
    const result = compiler.transform(file('executors/fragmentArgs.tsx'))!;
    expect(result.diagnostics).toEqual([]);
    expect(result.operations[0]!.document).toMatchInlineSnapshot(`
      "mutation fragmentArgs_addAndShow_addTodoMutation($count: Int) {
        addTodo(text: "x") {
          __typename
          ...fragmentArgs_Comments_todo_74da598b
        }
      }

      fragment fragmentArgs_Comments_todo_74da598b on Todo {
        __typename
        comments_115ad97c: comments(first: $count) {
          __typename
          body
        }
      }
      "
    `);
    expect(result.code).toContain('mutation($tactiql_fragmentArgs_addAndShow_addTodoMutation, "addTodo", { count: props.count })');
  });

  it('sends exactly the declared arguments of an object passed through, read once, with their defaults', () => {
    expect(documents('executors/passthrough.ts')).toMatchInlineSnapshot(`
      "mutation passthrough_save_addTodoMutation($text: String!, $done: Boolean! = true) {
        addTodo(done: $done, text: $text) {
          __typename
        }
      }

      mutation passthrough_saveAndCount_addTodoMutation($text: String!, $done: Boolean! = true, $first: Int) {
        addTodo(done: $done, text: $text) {
          __typename
          comments_115ad97c: comments(first: $first) {
            __typename
          }
        }
      }

      subscription passthrough_follow_todoAddedSubscription($authorId: ID) {
        todoAdded(authorId: $authorId) {
          __typename
        }
      }

      mutation passthrough_maybeDone_addTodoMutation($text: String!, $done: Boolean! = true) {
        addTodo(done: $done, text: $text) {
          __typename
        }
      }
      "
    `);
    expect(body('executors/passthrough.ts')).toMatchInlineSnapshot(`
      "
      export function save(mutation: $Mutation, input: { text: string; done?: boolean }) {
        return mutation($tactiql_passthrough_save_addTodoMutation, "addTodo", (($tactiql) => ({ text: $tactiql.text, done: $tactiql.done }))(input));
      }

      export function saveAndCount(mutation: $Mutation, input: { text: string }, first: number) {
        return mutation($tactiql_passthrough_saveAndCount_addTodoMutation, "addTodo", { ...(($tactiql) => ({ text: $tactiql.text, done: $tactiql.done }))(input), first: first }).then((todo) => todo.comments_115ad97c.length);
      }

      export function follow(subscription: $Subscription, filter: { authorId?: string } | undefined) {
        return subscription($tactiql_passthrough_follow_todoAddedSubscription, "todoAdded", (($tactiql) => ({ authorId: $tactiql?.authorId }))(filter));
      }

      export function maybeDone(mutation: $Mutation, text: string, done: boolean | undefined) {
        return mutation($tactiql_passthrough_maybeDone_addTodoMutation, "addTodo", { text: text, done: done });
      }
      "
    `);

    const { save, saveAndCount, follow } = evaluate('executors/passthrough.ts', ['save', 'saveAndCount', 'follow']);
    let reads = 0;
    const input = {
      get text() {
        reads++;
        return 'milk';
      },
      extra: 'not an argument',
    };
    const sent: unknown[] = [];
    const executor = (_artifact: unknown, _field: unknown, variables: unknown) => (sent.push(variables), Promise.resolve({ comments_115ad97c: [] }));
    save!(executor, input);
    saveAndCount!(executor, input, 3);
    follow!(executor, undefined);
    expect(reads).toBe(2);
    expect(sent).toEqual([{ text: 'milk', done: undefined }, { text: 'milk', done: undefined, first: 3 }, { authorId: undefined }]);
    expect(sent.map((variables) => Object.keys(variables as object))).toEqual([['text', 'done'], ['text', 'done', 'first'], ['authorId']]);
  });

  it('composes nested queries, executor calls and field reads inside-out', () => {
    expect(body('executors/nested.ts')).toMatchInlineSnapshot(`
      "
      export async function twice(text: string) {
        const mutation = startMutation();
        return mutation($tactiql_executors_nested_twice_addTodoMutation, "addTodo", { text: (await mutation($tactiql_executors_nested_twice_addTodoMutation2, "addTodo", { text: text })).text });
      }

      export function fromQuery() {
        const mutation = startMutation();
        return mutation($tactiql_executors_nested_fromQuery_addTodoMutation, "addTodo", { text: startQuery($tactiql_executors_nested_fromQueryQuery).todos_e398fa63[0]?.text ?? '' });
      }

      export function Feed() {
        const subscription = startSubscription();
        return subscription($tactiql_executors_nested_Feed_todoAddedSubscription, "todoAdded", { id: startQuery($tactiql_executors_nested_FeedQuery).viewer?.id }, (_: string | undefined, todo) => todo.comments_f42f3e5c[0]?.body);
      }
      "
    `);
  });

  it('reports rewrites that would overlap instead of throwing', () => {
    const analysis = compiler.analyze(file('executors/nested.ts'))!;
    expect(compiler.analyze(file('executors/nested.ts'))).toBe(analysis);
    const rewrites = analysis.rewrites;
    analysis.rewrites = (queryArguments) => {
      const edits = rewrites.call(analysis, queryArguments);
      return [...edits, { start: edits[0]!.start + 1, end: edits[0]!.end + 1, text: 'x' }];
    };
    try {
      const result = compiler.transform(file('executors/nested.ts'))!;
      expect(result.code).toBeUndefined();
      expect(result.diagnostics.map((diagnostic) => diagnostic.code)).toEqual(['TACTIQL1033']);
    } finally {
      analysis.rewrites = rewrites;
    }
  });

  it('inserts the operation after a directive that has no semicolon', () => {
    const { code } = compiler.transform(file('transforms/directive.ts'))!;
    const lines = code!.split('\n');
    expect(lines[0]).toMatch(/^'use client'; const \$tactiql_directive_viewerNameQuery = \{.*\};$/);
    expect(lines[1]).toBe("import { startQuery } from '../graphql';");
  });

  it('keeps a leading pragma first, and rewrites parenthesized and optional element calls', () => {
    const { code } = compiler.transform(file('transforms/shapes.ts'))!;
    const lines = code!.split('\n');
    expect(lines[0]).toBe('/** @jsxImportSource preact */');
    expect(lines[1]).toMatch(/^const \$tactiql_transforms_shapes_todoCountQuery = .*; import \{ startQuery \} from '..\/graphql';$/);
    expect(lines[3]).toMatch(/^export const todoCount = \(\) => \(startQuery\(\$tactiql_transforms_shapes_todoCountQuery\)\.todos_[0-9a-f]+\)\.length;$/);
    expect(lines[5]).toMatch(/^export const avatar = \(\) => startQuery\(\$tactiql_transforms_shapes_avatarQuery\)\.viewer\?\.\["avatar_[0-9a-f]+"\];$/);
  });

  it('reports a field call nested in arguments instead of failing to rewrite', () => {
    const result = compiler.transform(file('transforms/nested.ts'))!;
    expect(result.diagnostics.map((diagnostic) => diagnostic.code)).toEqual(['TACTIQL1004']);
    expect(result.code).toBeUndefined();
  });

  it('refuses an output path that would overwrite the schema', () => {
    expect(() => resolveConfig({ root, schema: 'schema.graphql', output: 'schema.graphql' })).toThrow(/"output" must be/);
  });

  it('follows reassignments, computed keys, children, defaults and guards of hoisted values', () => {
    expect(documents('review.tsx')).toMatchInlineSnapshot(`
      "query review_ReassignedQuery {
        todo_58c353e4: todo(id: "1") {
          __typename
          text
        }
        todo_6eb47651: todo(id: "2") {
          __typename
          text
        }
      }

      query review_ComputedKeysQuery {
        todo_8d3818bc: todo(id: "3") {
          __typename
          id
          text
        }
        viewer {
          __typename
          name
        }
      }

      query review_WithChildrenQuery {
        todo_87252cf7: todo(id: "5") {
          __typename
          ...review_Child_children
        }
      }

      fragment review_Child_children on Todo {
        __typename
        text
      }

      query review_DefaultsQuery {
        todos {
          __typename
          ...review_row_t
        }
      }

      fragment review_row_t on Todo {
        __typename
        done
      }

      query review_GuardedQuery($limit: Int, $id: ID = "", $opts: Boolean!, $id_2: Boolean!) {
        todo_ddac779b: todo(id: $id) @include(if: $id_2) {
          __typename
          text
        }
        todos_10fafee0: todos(limit: $limit) @include(if: $opts) {
          __typename
          id
        }
      }

      query review_EarlyExitQuery($id: ID = "", $user: Boolean!) {
        todo_ddac779b: todo(id: $id) @include(if: $user) {
          __typename
          text
        }
      }
      "
    `);
    const { code } = compiler.transform(file('review.tsx'))!;
    expect(code).toContain('limit: p.opts ? p.opts.limit : undefined');
    // A required variable that may be missing falls back to a placeholder; the field is skipped then.
    expect(code).toContain('{ id: (p.user ? p.user.id : undefined) ?? undefined, user: !!(p.user) }');
  });

  it('reports colliding response keys, unknown keys and guards it cannot hoist, and tells two Row modules apart by their directories', () => {
    const { diagnostics, operations } = compiler.transform(file('reviewErrors.tsx'))!;
    expect(diagnostics.map((diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code}`)).toEqual([
      '13:45 TACTIQL1014',
      '19:10 TACTIQL1013',
      '25:45 TACTIQL1015',
    ]);
    const [collision, key, guard] = diagnostics.map((diagnostic) => diagnostic.message);
    expect(collision).toContain('todos(limit: 67493) and todos(limit: 48275) get the same response key "todos_02babecf"');
    expect(key).toContain('the key "props.key as any" is not a string literal');
    expect(guard).toContain('"p.opts.limit" is only safe to evaluate when "ready && p.opts" holds');
    // a/Row.ts and b/Row.ts used to both make Row_t (TACTIQL2001); their directories now name them.
    const both = operations.find((operation) => operation.name === 'reviewErrors_BothRowsQuery')!;
    expect(both.fragments.map((fragment) => fragment.name).sort()).toEqual(['a_Row_t', 'b_Row_t']);
  });

  it('names the two files of operations that share a name from the root, when the manifest is asked with one', () => {
    const operation = (file: string, id: string) => ({ name: 'Same', file, id, persistedDocument: 'query Same { a }' }) as unknown as LinkedOperation;
    expect(() => manifestText([operation('/app/src/a.ts', '1'), operation('/app/src/b.ts', '2')], '/app'))
      .toThrow('two operations are named "Same" (src/a.ts and src/b.ts)');
  });

  it('explains a destructured read of a structurally typed value by where it is selected', () => {
    const at = (line: number, column: number) => {
      const result = why(compiler, file('whyDestructured.tsx'), line, column)!;
      return [result.kind, result.read?.field, result.selectedAt.map((site) => `${site.line}:${site.column} ${site.on}.${site.field}`)];
    };
    // `{ name }`, `{ author: { name: who } }`, `[{ text }]`.
    expect(at(5, 16)).toEqual(['structural', 'name', ['20:36 User.name']]);
    expect(at(9, 29)).toEqual(['structural', 'name', ['20:69 User.name']]);
    expect(at(13, 19)).toEqual(['structural', 'text', ['20:92 Todo.text']]);
  });

  it('selects what structurally typed places can read, and follows copies and object literals', () => {
    expect(documents('sinks.tsx')).toMatchInlineSnapshot(`
      "query sinks_StructuralQuery {
        todo_58c353e4: todo(id: "1") {
          __typename
          author {
            __typename
            name
          }
        }
      }

      query sinks_NestedQuery {
        todo_6eb47651: todo(id: "2") {
          __typename
          author {
            __typename
            id
          }
        }
        todos_75e19de9: todos(limit: 2) {
          __typename
          author {
            __typename
            name
          }
          text
        }
      }

      query sinks_LooseQuery {
        todos_63f06fd0: todos(limit: 3) {
          __typename
          done
        }
      }

      query sinks_CopiesQuery {
        todo_d98459e2: todo(id: "4") {
          __typename
          author {
            __typename
            id
            name
          }
          comments_cfae54d3: comments(first: 1) {
            __typename
          }
          done
          id
          text
        }
      }

      query sinks_WrappedQuery {
        todo_87252cf7: todo(id: "5") {
          __typename
          ...sinks_Wrapper_todo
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

      fragment sinks_Wrapper_todo on Todo {
        __typename
        ...TodoItem_todo
      }
      "
    `);
  });

  it('reports schema data handed to places whose reads it cannot see', () => {
    const { diagnostics } = compiler.transform(file('sinkErrors.tsx'))!;
    expect(diagnostics.map((diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code}: ${diagnostic.message}`))
      .toMatchInlineSnapshot(`
        [
          "9:18 TACTIQL1007: Cannot see what reads the Todo data passed as "todo": "save" is declared without a body the compiler can see. Pass it to a component or function defined in this project, or type the parameter with only the fields it reads, like Pick<Todo, '<field>'> (a callback prop: (value: Pick<Todo, '<field>'>) => void) with each field it reads in place of <field>, or pass the id.",
          "16:19 TACTIQL1007: Cannot see what reads the Todo data passed as "todo": "C" is a value of a function type, so the compiler cannot see which function runs. Pass it to a component or function defined in this project, or type the parameter with only the fields it reads, like Pick<Todo, '<field>'> (a callback prop: (value: Pick<Todo, '<field>'>) => void) with each field it reads in place of <field>, or pass the id.",
          "22:24 TACTIQL1007: Cannot see what "props.extra" passes as "todo" here, so the fields read from it cannot be added to the query. Pass "todo" explicitly after the spread.",
          "39:42 TACTIQL1017: The type "todo" is passed as nests deeper than the compiler follows (it may be recursive). Pass it to a function or component that takes the schema type itself (it gets a fragment), or use a type that stops nesting.",
          "38:17 TACTIQL1007: Cannot see what reads the Todo data assigned here: "holder.todo" is a property, and reads of a property cannot be followed back to what is assigned to it. Keep the id instead (in state, a ref or a store) and look the object up in the current query data, e.g. todos.find((todo) => todo.id === selectedId), which the compiler can follow.",
        ]
      `);
  });

  it('follows every value a binding is assigned', () => {
    expect(documents('bindings.tsx')).toMatchInlineSnapshot(`
      "query bindings_ReboundQuery {
        todo_8e20505a: todo(id: "9") {
          __typename
          done
        }
        todo_ccff14e6: todo(id: "10") {
          __typename
          author {
            __typename
            name
          }
        }
        todo_deeb53a8: todo(id: "11") {
          __typename
          author {
            __typename
            name
          }
        }
        todos_75e19de9: todos(limit: 2) {
          __typename
          id
        }
        todos_e398fa63: todos(limit: 1) {
          __typename
          text
        }
      }
      "
    `);
  });

  it('reports assignments it cannot follow, and does not hoist bindings that change', () => {
    const { diagnostics } = compiler.transform(file('bindingErrors.tsx'))!;
    expect(diagnostics.map((diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code}`)).toEqual([
      '9:10 TACTIQL1001',
      '21:21 TACTIQL1004',
      '21:55 TACTIQL1004',
    ]);
    expect(diagnostics[0]!.message).toContain('"todo" is assigned at line 8 in a way the compiler cannot follow');
    expect(diagnostics[1]!.message).toContain('bindings that are never assigned again ("limit" is;');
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
    expect(diagnostics.map((diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code}: ${diagnostic.message}`))
      .toMatchInlineSnapshot(`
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
    expect(list!.fragments).toContainEqual({ name: 'callbacks_List_onSelect_t', file: file('callbacks/List.tsx'), merged: true, into: ['callbacks_Row_todo'] });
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
    expect(compiler.dependentsOf(file('callbacks/panelUser.tsx'))).toEqual([file('callbacks/Panel.tsx'), file('callbacks/Picker.tsx')]);
    expect(compiler.transform(file('callbacks/Picker.tsx'))!.dependencies).toEqual(expect.arrayContaining([file('callbacks/panelUser.tsx'), file('callbacks/pickers.tsx')]));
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
    expect(compiler.analyze(file('callbacks/Unbound.tsx'))!.fragments.get('Unbound_todo')!.set.fields.has('text')).toBe(true);
  });

  it('reports callbacks the compiler cannot connect to where they are called', () => {
    const { diagnostics, operations } = compiler.transform(file('callbacks/callbackErrors.tsx'))!;
    // A callback kept in a const ref (Stored) is followed to every function passed for it: what Stored's caller passes reads author.name.
    expect(operations.map((operation) => operation.document).join('\n')).toMatch(/author \{[^}]*name/);
    expect(diagnostics.map((diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code}: ${diagnostic.message}`))
      .toMatchInlineSnapshot(`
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

  it('leaves a document and its id unchanged when a new caller\'s callback reads fields already selected', () => {
    const later = file('callbacks/laterPicker.tsx');
    const original = readFileSync(later, 'utf8');
    const picker = () => compiler.transform(file('callbacks/Picker.tsx'))!.operations[0]!;
    const before = picker();
    expect(compiler.dependentsOf(later)).toEqual([]);
    try {
      compiler.update({
        overlay: { [later]: "import { Picker } from './Picker';\nexport function Later() {\n  return <Picker onPick={(todo) => todo.done} />;\n}\n" },
      });
      expect(compiler.dependentsOf(later)).toEqual([file('callbacks/Picker.tsx')]);
      const same = picker();
      expect(same.fragments.map((fragment) => fragment.name)).toContain('laterPicker_Later_onPick_todo');
      expect(same.document).toBe(before.document);
      expect(same.id).toBe(before.id);
      compiler.update({
        overlay: { [later]: "import { Picker } from './Picker';\nexport function Later() {\n  return <Picker onPick={(todo) => todo.comments({ first: 1 })} />;\n}\n" },
      });
      expect(picker().document).toContain('comments_cfae54d3: comments(first: 1)');
    } finally {
      compiler.update({ overlay: { [later]: original } });
    }
    expect(picker().document).toBe(before.document);
  });

  it('adds what callers read of a hook\'s own query data to that query, through consumer fragments', () => {
    expect(documents('hooks/useTodos.ts')).toMatchInlineSnapshot(`
      "query useTodosQuery($limit: Int) {
        todos_10fafee0: todos(limit: $limit) {
          __typename
          comments {
            __typename
          }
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

      query useTodos_useViewerQuery {
        viewer {
          __typename
          id
        }
      }

      query useTodos_useDashboardQuery {
        todos_63f06fd0: todos(limit: 3) {
          __typename
          id
        }
        viewer {
          __typename
          name
        }
      }
      "
    `);
    const { dependencies } = compiler.transform(file('hooks/useTodos.ts'))!;
    expect(dependencies.map((dependency) => dependency.slice(root.length))).toEqual(expect.arrayContaining([
      '/src/TodoItem.tsx',
      '/src/hooks/callers.tsx',
      '/src/hooks/hookErrors.tsx',
    ]));
    expect(compiler.dependentsOf(file('hooks/callers.tsx'))).toEqual([file('hooks/useTodos.ts')]);
    expect(compiler.transform(file('hooks/callers.tsx'))!.diagnostics).toEqual([]);
  });

  it('adds what callers read to a hook\'s query through a const, a property of a const object and a conditional', () => {
    const { diagnostics } = compiler.transform(file('hooks/aliases.tsx'))!;
    expect(diagnostics.map((diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code}`)).toEqual([
      // A `let`, a property the module assigns, and a hook passed as a prop are not followed.
      '44:11 TACTIQL1001',
      '44:29 TACTIQL1001',
      '49:10 TACTIQL1001',
    ]);
    expect(diagnostics[2]!.message).toContain('Call it where the function is named (for a hook, in the component that passes it)');
    const hook = compiler.transform(file('hooks/aliasHooks.ts'))!;
    const consumers = Object.fromEntries(hook.operations.map((operation) => [operation.name, operation.fragments.map((fragment) => fragment.name)]));
    expect(consumers).toEqual({
      aliasHooks_useProfileQuery: ['aliases_Aliased_useData', 'aliases_Either_useData', 'aliases_Property_useProfile'],
      aliasHooks_useListQuery: ['aliases_Local_load', 'aliases_Renamed_todos'],
      aliasHooks_useMeQuery: ['aliases_Either_useMe', 'aliases_Namespace_useMe'],
    });
    expect(documents('hooks/aliasHooks.ts')).toMatchInlineSnapshot(`
      "query aliasHooks_useProfileQuery {
        viewer {
          __typename
          avatar_b2d56369: avatar(size: 2)
          id
          name
        }
      }

      query aliasHooks_useListQuery($limit: Int) {
        todos_10fafee0: todos(limit: $limit) {
          __typename
          done
          text
        }
      }

      query aliasHooks_useMeQuery {
        viewer {
          __typename
          avatar_b2d56369: avatar(size: 2)
          name
        }
      }
      "
    `);
  });

  it('adds what callers read to a hook\'s query however its call is written, and rejects calls its module cannot find', () => {
    const { diagnostics } = compiler.transform(file('hooks/calleeSyntax.ts'))!;
    // A key only the checker knows, and a destructured binding: the hook's module finds its
    // callers by syntax, so these are errors, never a query without the field.
    expect(diagnostics.map((diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code}`)).toEqual(['40:10 TACTIQL1001', '47:10 TACTIQL1001']);
    const documents = Object.fromEntries(compiler.transform(file('hooks/calleeHooks.ts'))!.operations.map((operation) => [operation.name, operation.document]));
    for (const syntax of ['Direct', 'Dotted', 'Bracket', 'TemplateKey', 'Aliased', 'Held', 'HeldBracket']) {
      expect([syntax, /\btext\b/.test(documents[`calleeHooks_use${syntax}Query`]!)]).toEqual([syntax, true]);
    }
  });

  it('reports hook data read through indirect calls, and dynamic arguments in consumer fragments', () => {
    const { diagnostics } = compiler.transform(file('hooks/hookErrors.tsx'))!;
    expect(diagnostics.map((diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code}: ${diagnostic.message}`))
      .toMatchInlineSnapshot(`
        [
          "8:11 TACTIQL1001: Cannot tell where "todos[0]" comes from: "load" may run "useTodos" (or any function of its type), which returns data of its own query, and only calls the compiler can follow to it get their reads added to that query: call it by name (useTodos(...)), through a const, a property of a const object, or a conditional. Schema data has to be read from startQuery() or from a parameter of the function it is used in, so the compiler knows which query to add the fields to.",
          "8:56 TACTIQL1005: "props.first" is not a constant, and "useTodos" starts the query this data comes from before it is known. Move the argument into "useTodos" (read the field there, with the value passed to it as a parameter) and return the result. A value every query can compute for itself is fine here: a module-level const, a module-level signal's value, useContext() of a module-level context.",
        ]
      `);
    // (A function run through a `let`: call it by its name. Was the fallback, "Receive the data as a parameter".)
    expect(diagnostics.find((diagnostic) => diagnostic.code === 'TACTIQL1001')!.recipe).toBe('call-it-by-name');
  });

  it('recompiles a hook when a module starts calling it', () => {
    const later = file('hooks/later.tsx');
    const original = readFileSync(later, 'utf8');
    expect(compiler.dependentsOf(later)).toEqual([]);
    expect(compiler.transform(file('hooks/useTodos.ts'))!.dependencies).not.toContain(later);
    try {
      compiler.update({
        overlay: { [later]: "import { useViewer } from './useTodos';\nexport function Later() {\n  return useViewer()?.name;\n}\n" },
      });
      // What a watcher asks when the caller changes: the hook's module has to be recompiled.
      expect(compiler.dependentsOf(later)).toEqual([file('hooks/useTodos.ts')]);
      const hook = compiler.transform(file('hooks/useTodos.ts'))!;
      expect(hook.dependencies).toContain(later);
      // What the new caller reads is merged into the hook's selection.
      const viewer = hook.operations.find((operation) => operation.name === 'useTodos_useViewerQuery')!;
      expect(viewer.document).toContain('viewer {\n    __typename\n    id\n    name\n  }');
      expect(viewer.fragments.map((fragment) => fragment.name)).toContain('hooks_later_Later_useViewer');
    } finally {
      compiler.update({ overlay: { [later]: original } });
    }
    expect(compiler.transform(file('hooks/useTodos.ts'))!.dependencies).not.toContain(later);
  });

  it('leaves a hook document and its id unchanged when a new caller reads fields already selected', () => {
    const later = file('hooks/later.tsx');
    const original = readFileSync(later, 'utf8');
    const viewerOf = () => compiler.transform(file('hooks/useTodos.ts'))!.operations.find((operation) => operation.name === 'useTodos_useViewerQuery')!;
    const before = viewerOf();
    try {
      compiler.update({
        overlay: { [later]: "import { useViewer } from './useTodos';\nexport function Later() {\n  return useViewer()?.id;\n}\n" },
      });
      const after = viewerOf();
      expect(after.fragments.map((fragment) => fragment.name)).toContain('hooks_later_Later_useViewer');
      expect(after.document).toBe(before.document);
      expect(after.persistedDocument).toBe(before.persistedDocument);
      expect(after.id).toBe(before.id);
    } finally {
      compiler.update({ overlay: { [later]: original } });
    }
  });

  it('leaves a hook document unchanged when a new caller reads what a fragment spread in it selects, in both fragment modes', () => {
    const later = file('hooks/later.tsx');
    const original = readFileSync(later, 'utf8');
    const hook = file('hooks/fragmentHook.ts');
    // Reads the fragment `readTodo` already selects (whatever the syntax), then reads it does not.
    const covered = ['.text', "['text']", '.author?.name', '.comments({ first: 2 })[0]?.body'];
    const added = ['.done', '.comments({ first: 3 })[0]?.body', '.author?.id'];
    for (const instance of [compiler, native]) {
      const [before] = instance.transform(hook)!.operations;
      expect(before!.document).toContain('...fragmentHook_readTodo_todo');
      try {
        for (const read of [...covered, ...added]) {
          instance.update({ overlay: { [later]: `import { useFragmentTodo } from './fragmentHook';\nexport function Later() {\n  return useFragmentTodo()${read};\n}\n` } });
          const { operations, diagnostics } = instance.transform(hook)!;
          expect(diagnostics).toEqual([]);
          const [after] = operations;
          expect(after!.fragments.map((fragment) => fragment.name)).toContain('hooks_later_Later_useFragmentTodo');
          const same = after!.document === before!.document && after!.persistedDocument === before!.persistedDocument && after!.id === before!.id;
          expect([read, same]).toEqual([read, covered.includes(read)]);
        }
      } finally {
        instance.update({ overlay: { [later]: original } });
      }
    }
  });

  it('treats signals as state: known when the query starts, and written in handlers and effects after rendering', () => {
    const result = compiler.transform(file('signals/signals.tsx'))!;
    expect(result.diagnostics).toEqual([]);
    const variables = Object.fromEntries(result.operations.map((operation) => [operation.name, operation.variables.map((variable) => `$${variable.name} = ${variable.expr}`)]));
    expect(variables).toEqual({
      // Named after the signal.
      signals_CursorQuery: ['$cursor = cursor.value'],
      signals_MoreCommentsQuery: ['$id = id', '$first = first.value'],
      signals_ReceivedQuery: ['$id = id.value', '$trimmed = trimmed.value', '$id_2 = id.peek()'],
      signals_DetailsQuery: ['$details = !!(details.value)'],
      signals_ModuleQuery: ['$limit = limit.value', '$doubled = doubled.peek()', '$shown = !!(shown.value)'],
    });
    // A signal guard is decided as the query starts.
    expect(result.operations.find((operation) => operation.name === 'signals_DetailsQuery')!.document).toContain('text @include(if: $details)');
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
    expect(diagnostics.map((diagnostic) => diagnostic.related?.map((related) => `${related.line}:${related.column}`))).toEqual([
      ['11:34'], ['22:31'], ['33:58'], ['42:29'], ['57:31'], ['63:31'], ['71:31'],
    ]);
    expect(diagnostics[0]!.message).toContain('`first.value = 2` at line 10 changes "first.value"');
    // A computed is what the signals it reads hold, through computeds of computeds too.
    expect(diagnostics[4]!.message).toContain('`base.value = 6` at line 56 changes "base.value", which "total.value" is computed from, after that');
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
      '$first: Int = settings.locale === \'en\' ? 2 : 3',
      '$detailed: Boolean! = !!(detailed)',
    ]);
    expect(list!.document).toContain('note_e7ebe99e: note(locale: $locale)');
    expect(list!.document).toContain('tags @include(if: $detailed)');
    // The owner computes them with its own names for what they read, importing those.
    expect(result.code).toContain('import { locale as $tactiql_locale, sizes as $tactiql_sizes, LocaleContext as $tactiql_LocaleContext } from "./session";');
    expect(result.code).toContain(
      'startQuery($tactiql_ambient_ListQuery, { locale: $tactiql_locale.value, avatar: $tactiql_sizes.avatar, ' +
        'first: (useContext($tactiql_LocaleContext)).locale === \'en\' ? 2 : 3, detailed: !!((useContext($tactiql_LocaleContext)).detailed) })',
    );
    // In its own module, a binding needs no export and no import.
    const same = compiler.transform(file('ambient/Themed.tsx'))!;
    expect(same.diagnostics).toEqual([]);
    expect(same.code).toContain('startQuery($tactiql_Themed_SameModuleQuery, { theme: theme.value })');
    expect(same.code).not.toContain('import { theme');
    // The native document uses the operation's variables in the fragments, not arguments.
    const nativeList = native.transform(file('ambient/List.tsx'))!;
    expect(nativeList.diagnostics).toEqual([]);
    expect(nativeList.operations[0]!.persistedDocument).toContain('query ambient_ListQuery($locale: String, $avatar: Int!, $first: Int, $detailed: Boolean!)');
    // A hook's caller: merged into the hook's query, computed where it starts.
    const hooks = compiler.transform(file('ambient/hooks.tsx'))!;
    const useTodos = hooks.operations.find((operation) => operation.name === 'hooks_useTodosQuery')!;
    // Its condition on a context member too: an `@include` the hook's query computes where it starts.
    expect(useTodos.variables.map((variable) => `$${variable.name} = ${variable.expr}`)).toEqual(['$locale = locale.value', '$detailed = !!(detailed)']);
    expect(useTodos.document).toContain('tags @include(if: $detailed)');
    // A definition's reader: a signal is evaluated when the definition runs, a context cannot be.
    const page = hooks.operations.find((operation) => operation.name === 'hooks_pageQuery')!;
    expect(page.variables.map((variable) => `$${variable.name} = ${variable.expr}`)).toEqual(['$after = $tactiql_param', '$locale = locale.value']);
    expect(hooks.diagnostics.map((diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code}`)).toEqual(['19:113 TACTIQL1138']);
  });

  it('computes an ambient value next to a prop, through a render callback that forwards only the prop', () => {
    const result = compiler.transform(file('ambient/Shop.tsx'))!;
    expect(result.diagnostics).toEqual([]);
    expect(result.operations[0]!.variables.map((variable) => `$${variable.name} = ${variable.expr}`)).toEqual(['$first = first', '$locale = locale.value']);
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
          avatar_659d836a: avatar(size: $size)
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
    expect(session!.variables.map((variable) => `$${variable.name} = ${variable.expr}`)).toEqual(["$size = locale.value === 'en' ? 32 : 48"]);
    // A provider whose value is a prop that is a fragment: the reader's fields go into that fragment.
    expect(page!.document).toContain('fragment App_Tabs_todo on Todo {\n  __typename\n  text\n}');
    // Readers compile on their own, and rewrite their reads like any other.
    const header = compiler.transform(file('context/Header.tsx'))!;
    expect(header.diagnostics).toEqual([]);
    expect(header.code).toContain('session?.viewer?.avatar_659d836a');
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
    expect(app!.fragments.map((fragment) => fragment.name).sort()).toEqual(expect.arrayContaining([
      'Named_large_user', 'Named_renderId_user', 'Named_renderName_user', 'Named_sessionName_viewer', 'Named_small_user', 'render_renderAuthor_user',
    ]));
    for (const size of [1, 2, 3, 4, 5, 6]) expect(app!.document).toContain(`avatar(size: ${size})`);
    expect(app!.document).toMatch(/todos \{/);
    // Preact's context and hooks, the same way.
    const preact = compiler.transform(file('context/consumers/preact.tsx'))!;
    expect(preact.diagnostics).toEqual([]);
    expect(preact.operations[0]!.document).toContain('avatar(size: 7)');
    expect(preact.operations[0]!.document).toMatch(/\bname\b[\s\S]*\.\.\.preact_named_viewer/);
    // A prop, a function picked at runtime, what a call returns: TACTIQL1139 at the child, with the fix.
    const { diagnostics } = compiler.transform(file('context/consumers/errors.tsx'))!;
    expect(diagnostics.map((diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code}`)).toEqual(['7:28 TACTIQL1139', '16:25 TACTIQL1139', '17:25 TACTIQL1139']);
    expect(diagnostics[0]!.message).toContain('The child of <Author.Consumer> is "render", which the compiler cannot follow to the code of a function');
    expect(diagnostics[0]!.message).toContain('Write the function in place (<Author.Consumer>{(value) => ...}</Author.Consumer>)');
    expect(diagnostics[0]!.message).toContain('useContext(Author)');
  });

  it('follows a named function wherever one written in place is followed, or says to write it in place', () => {
    const result = compiler.transform(file('named/elsewhere.tsx'))!;
    // startPages(), api.watch(), defineQuery(), api.query(): the function has to be written there.
    expect(result.diagnostics.map((diagnostic) => `${diagnostic.line} ${diagnostic.code}`).sort()).toEqual(['10 TACTIQL1060', '19 TACTIQL1098', '26 TACTIQL1090', '53 TACTIQL1097']);
    const document = (name: string) => result.operations.find((operation) => operation.name === name)!.document;
    // useAction(), an array method's callback, a render prop of a project component: followed.
    expect(document('elsewhere_add_addTodoMutation')).toContain('done');
    expect(document('elsewhere_ListQuery')).toContain('note(locale: "en")');
    expect(document('elsewhere_ListQuery')).toContain('fragment elsewhere_renderTodo_t on Todo {\n  __typename\n  tags\n}');
    expect(document('elsewhere_RowsQuery')).toContain('author {\n    __typename\n    name');
  });

  it('merges what readers of a context read under the type its provider\'s value was narrowed to', () => {
    const result = compiler.transform(file('context/narrowed/narrowed.tsx'))!;
    expect(result.diagnostics).toEqual([]);
    const document = (name: string) => result.operations.find((operation) => operation.name === `narrowed_${name}Query`)!.document;
    // By __typename, a switch, a type predicate, in a map callback, a filtered list, a value picked under a guard.
    for (const name of ['Mapped', 'Interface', 'Switched', 'Predicate', 'Guarded']) {
      expect([name, document(name)]).toEqual([name, expect.stringContaining('... on User {\n      __typename\n      name\n    }')]);
    }
    expect(document('Filtered')).toContain('... on User {\n      __typename\n      avatar_3f014b5a: avatar(size: 9)\n    }');
    expect(document('Abstract')).toContain('... on User {\n      __typename\n      name\n    }');
  });

  it('judges a context\'s default by what it holds: an empty list or an object of empty members holds no schema data', () => {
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
        overlay: { [later]: "import { ViewerContext } from './viewer';\nexport function Later() {\n  return useContext(ViewerContext)?.viewer?.avatar({ size: 8 });\n}\n" },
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
      '12 TACTIQL1139', '15 TACTIQL1139', '7 TACTIQL1139',
    ]);
    expect(diagnostics[0]!.message).toContain('"Contexts.ViewerContext" reaches ViewerContext through a namespace import');
    expect(diagnostics[0]!.message).toContain('import { ViewerContext } from');
  });

  it('reports contexts whose providers, defaults or readers the compiler cannot follow', () => {
    const { diagnostics } = compiler.transform(file('context/errors.tsx'))!;
    expect(diagnostics.map((diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code}`).sort()).toEqual([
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
    const message = (line: number, code: string) => diagnostics.find((diagnostic) => diagnostic.line === line && diagnostic.code === code)!.message;
    expect(message(9, 'TACTIQL1139')).toContain('This provider of Session gives its readers schema data the compiler cannot follow: "useState" keeps its value');
    expect(message(13, 'TACTIQL1139')).toContain('"ViewerContext" is used here as a value, so ViewerContext may be provided where the compiler cannot see it');
    expect(message(17, 'TACTIQL1139')).toContain('The default value of Defaulted holds schema data at "todo"');
    expect(message(21, 'TACTIQL1005')).toContain('the fields read from Session are added to the query of every provider of it');
    expect(message(28, 'TACTIQL1001')).toContain('"Made" is not a module-level const made with createContext()');
  });

  it('computes a context the component reads after starting its query where it starts, and a fragment\'s peek() as the signal\'s value', () => {
    const own = compiler.transform(file('ambient/own/own.tsx'))!;
    expect(own.diagnostics).toEqual([]);
    const variables = (name: string) => own.operations.find((operation) => operation.name === name)!.variables.map((variable) => `$${variable.name} = ${variable.expr}`);
    expect(variables('own_OwnerQuery')).toEqual(['$locale = settings.locale', '$limit = detailed ? 1 : 2', '$locale_2 = useContext(LocaleContext).locale', '$shown = !!(useContext(Detailed))']);
    expect(own.code).toContain('startQuery($tactiql_own_OwnerQuery, { locale: (useContext($tactiql_LocaleContext)).locale, limit: (useContext($tactiql_Detailed)) ? 1 : 2,');
    expect(own.code).toContain('startQuery($tactiql_own_InlineQuery, { locale: useContext(LocaleContext).locale, include: !!(useContext(Detailed)) })');
    expect(own.code).toContain('startQuery($tactiql_own_PeekOwnerQuery, { first: $tactiql_show.value ? 1 : 2, show: !!($tactiql_show.value) })');
    // A write after the start is still stale.
    const { diagnostics } = compiler.transform(file('ambient/own/ownErrors.tsx'))!;
    expect(diagnostics.map((diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code}`)).toEqual(['8:3 TACTIQL1004']);
  });

  it('makes a condition every query can compute an @include wherever it is read, and selects regardless under anything else', () => {
    const result = compiler.transform(file('ambient/guards/guards.tsx'))!;
    expect(result.diagnostics).toEqual([]);
    const operation = (name: string) => result.operations.find((each) => each.name === name)!;
    const app = operation('ambient_guards_AppQuery');
    expect(app.variables.map((variable) => `$${variable.name} = ${variable.expr}`)).toEqual([
      '$detailed = !!(CFG.detailed)', '$on = !!(CFG.deep.on)', '$show = !!(show.value)', '$shown = !!(useContext(Detailed))', '$detailed_2 = !!(detailed)', '$on_2 = !!(on)',
    ]);
    // An exit before the read (`if (!CFG.detailed) return`), on an ambient value or a prop, is a condition too.
    expect(app.document).toContain('comments_cfae54d3: comments(first: 1) @include(if: $detailed)');
    expect(app.document).toMatch(/author @include\(if: \$on_2\) \{\n\s+__typename\n\s+id/);
    // A hook's caller, a context's reader, a definition's reader.
    for (const name of ['ambient_guards_useTodoQuery', 'ambient_guards_ProviderQuery', 'ambient_guards_thirdQuery']) {
      expect([name, operation(name).document.match(/@include\(if: \$\w+\)/g)?.length]).toEqual([name, name === 'ambient_guards_thirdQuery' ? 2 : 3]);
    }
    // `tactiql why` names each guard where the hook's caller tests it, though its fields are merged into the hook's query.
    const lines = readFileSync(file('ambient/guards/guards.tsx'), 'utf8').split('\n');
    const conditions = (read: string) => {
      const result = why(compiler, file('ambient/guards/guards.tsx'), 55, lines[54]!.indexOf(read) + read.length)!;
      return result.operations.find((inclusion) => inclusion.operation.name === 'ambient_guards_useTodoQuery')!.conditions
        .map((alternative) => alternative.map(({ variable, sources }) => [variable, sources.map((source) => `${source.line}:${source.column} ${source.text}`)]));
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
    expect(diagnostics.map(at).sort()).toEqual([
      '7:3', '15:3', '28:3', '34:3', '43:3', '51:3', '60:3', '69:3', '78:3', '88:3', '96:3',
    ].map((line) => `${line} TACTIQL1004`).sort());
    const message = (line: number) => diagnostics.find((diagnostic) => diagnostic.line === line)!;
    expect(message(43).message).toContain('"currency.peek()" is computed where each query including Helped starts, before Helped renders, but `bump()` at line 43 (it runs `currency.value = \'JPY\'`');
    expect(message(43).related?.map((related) => `${related.line}:${related.column} ${related.message}`)).toEqual(['44:34 the read of "currency.peek()" it makes stale']);
    expect(message(78).message).toContain('"CFG.size" is computed where ambient_writes_PathWriteQuery starts its query');
    expect(message(78).related?.map((related) => `${related.file.split('/src/')[1]}:${related.line}:${related.column} ${related.message}`))
      .toEqual(['ambient/writes/writes.tsx:24:34 the read of "CFG.size" it makes stale']);
    // Writes in event handlers and effects, or after the read, run after what the query sent.
    expect(compiler.transform(file('ambient/writes/fine.tsx'))!.diagnostics).toEqual([]);
  });

  it('rejects a write to an ambient value on the way to the read wherever the read is merged from', () => {
    const { diagnostics } = compiler.transform(file('ambient/way/way.tsx'))!;
    const at = (diagnostic: Diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code} ${diagnostic.related?.[0]?.line}`;
    // A hook's caller (a guard, an argument), a context's reader (both), the hook after its
    // query starts, the provider's function before the provider, a hook's caller before the
    // element it hands the data to, a component the reader is the children of (here and
    // in another module) or an element-valued prop of: each at the write, with the read it makes stale.
    expect(diagnostics.map(at).sort()).toEqual([
      '15:3 TACTIQL1004 16', '20:3 TACTIQL1004 21', '28:3 TACTIQL1004 29', '37:3 TACTIQL1004 38', '47:3 TACTIQL1004 51',
      '57:3 TACTIQL1004 61', '73:3 TACTIQL1004 66', '79:3 TACTIQL1004 66', '6:3 TACTIQL1004 66', '93:3 TACTIQL1004 66',
    ].sort());
    const message = (line: number) => diagnostics.find((diagnostic) => diagnostic.line === line)!.message;
    expect(message(15)).toContain('"shown.on" is computed where useTodos() starts its query, before CallerGuard reads what it returns, but `shown.on = true` at line 15');
    expect(message(28)).toContain('"shown.on" is computed where each query providing Todos starts, before GuardReader renders');
    expect(message(47)).toContain('"shown.on" is computed where way_useWrittenQuery starts its query');
    expect(message(79)).toContain('`Object.assign(CFG, { size: 16 })` changes it after that');
    const imported = diagnostics.find((diagnostic) => diagnostic.line === 6)!;
    expect(imported.file).toMatch(/ambient\/way\/shell\.tsx$/);
    // The advice applied: set before the query starts, a copy changed, a write in an effect.
    expect(compiler.transform(file('ambient/way/wayFine.tsx'))!.diagnostics).toEqual([]);
  });

  it('takes a value every query can compute that a component receiving data passes on as a child\'s argument prop', () => {
    const result = compiler.transform(file('ambient/passed/passed.tsx'))!;
    expect(result.diagnostics).toEqual([]);
    const variables = (name: string) => result.operations.find((operation) => operation.name === name)!.variables.map((variable) => `$${variable.name}: ${variable.type} = ${variable.expr}`);
    // A const, a context, a signal as a condition, a feed's argument; and passed on twice.
    expect(variables('passed_RowsQuery')).toEqual([
      '$avatar: Int! = SIZES.avatar', '$shown: Boolean! = !!(shown.value)', '$page: Int! = SIZES.page', "$first: Int = density === 'compact' ? 1 : 3",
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
      '11:3 TACTIQL1004', '23:3 TACTIQL1004', '34:58 TACTIQL1137', '44:58 TACTIQL1012',
    ]);
    expect(errors[3]!.message).toContain('but "zoom" in "SIZES.avatar * zoom" is not. Read the value in the child itself if every query can compute it there');
    // The advice applied.
    expect(compiler.transform(file('ambient/passed/passedFine.tsx'))!.diagnostics).toEqual([]);
  });

  it('says that a context holding schema data in a Map, a Set or a record is not followed, and what to provide', () => {
    const { diagnostics } = compiler.transform(file('context/collections/collections.tsx'))!;
    expect(diagnostics.map((diagnostic) => `${diagnostic.line} ${diagnostic.code} ${diagnostic.message.match(/holds schema data in ([^,]+)/)?.[1]}`)).toEqual([
      '10 TACTIQL1001 a Map', '13 TACTIQL1001 a Set', '16 TACTIQL1001 a record keyed by strings',
    ]);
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
    expect(operation!.document).toMatch(/viewer \{\n\s+__typename\n\s+avatar_\w+: avatar\(size: 8\)\n(\s+id\n)?\s+name\n\s+todos \{/);
  });

  it('takes a provider value made with useMemo, a const, a spread, a conditional or a helper apart by member, like the literal', () => {
    const result = compiler.transform(file('context/values/values.tsx'))!;
    expect(result.diagnostics).toEqual([]);
    // The document without its name (and the condition the conditional form adds on viewer).
    const body = (document: string) => document.replace(/^query \w+(\(\$signedIn: Boolean!\))? /, '').replace(' @include(if: $signedIn)', '');
    const [literal, ...others] = result.operations;
    expect(literal!.name).toBe('values_LiteralQuery');
    expect(literal!.document).not.toMatch(/viewer \{[^}]*todos/);
    expect(others.map((operation) => operation.name)).toEqual([
      'values_MemoQuery', 'values_MemoBodyQuery', 'values_HeldQuery', 'values_SpreadQuery', 'values_EitherQuery',
      'values_DeclaredQuery', 'values_ImportedQuery', 'values_ExtendedQuery', 'values_ReturnedQuery',
    ]);
    for (const operation of others) expect(body(operation.document)).toBe(body(literal!.document));
  });

  it('names the context and its type when the value type is one it does not follow', () => {
    const { diagnostics } = compiler.transform(file('context/shapes/unfollowed.tsx'))!;
    expect(diagnostics.map((diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code}`)).toEqual(['8:14 TACTIQL1001']);
    expect(diagnostics[0]!.message).toContain('the value of Deep is typed { a: { b: { c: { viewer: User | null; }; }; }; } | null, which the compiler does not follow');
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
    expect(guarded.map((diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code}`)).toEqual(['13:24 TACTIQL1007']);
    expect(guarded[0]!.message).toContain('"isSession" is a type guard, and the compiler does not follow data into one: narrow the value with typeof instead');
  });

  it('follows a context hook by what it is: a renamed import, a namespace call, Preact\'s under another name', () => {
    const result = compiler.transform(file('context/renamed/renamed.tsx'))!;
    expect(result.diagnostics).toEqual([]);
    const [operation] = result.operations;
    // uc(Viewer)?.name, React.useContext(Viewer)?.avatar, read(Viewer)?.id, React.use(Viewer)?.todos, usePreact(Current)?.text.
    expect(operation!.document).toMatch(/todo\(id: "t1"\) \{\n\s+__typename\n\s+text\n/);
    expect(operation!.document).toMatch(/viewer \{\n\s+__typename\n\s+avatar_\w+: avatar\(size: 8\)\n\s+id\n\s+name\n\s+todos \{/);
    // The ambient value is computed with the hook by its own name where the query starts.
    expect(operation!.variables.map((variable) => variable.expr)).toEqual(['locale']);
    expect(result.code).toContain('useContext(Locale)');
  });

  it('computes a field argument a fragment computes from its props from values every query can compute, passed by a component that receives data', () => {
    const result = compiler.transform(file('computed/computedAmbient.tsx'))!;
    expect(result.diagnostics).toEqual([]);
    const variables = (name: string) => result.operations.find((each) => each.name === name)!.variables.map((variable) => `$${variable.name}: ${variable.type} = ${variable.expr}`);
    // `n * 2` with `SIZES.avatar` passed for `n`; `a + b` with b's default, and with a value for both; through a component between.
    expect(variables('computedAmbient_AmbientQuery')).toEqual(['$size: Int! = SIZES.avatar * 2']);
    expect(variables('computedAmbient_DefaultedQuery')).toEqual(['$size: Int! = SIZES.avatar + 1']);
    expect(variables('computedAmbient_TwoQuery')).toEqual(['$size: Int! = SIZES.avatar + (SIZES.page === undefined ? 1 : SIZES.page)']);
    expect(variables('computedAmbient_ThroughQuery')).toEqual(['$size: Int! = SIZES.avatar * 2']);
    for (const operation of result.operations) expect(operation.document).toContain('avatar(size: $size)');
    // Computed where the query starts, from the module's own import of the value.
    expect(result.code).toContain('startQuery($tactiql_computedAmbient_AmbientQuery, { size: ($tactiql_SIZES.avatar) * 2 })');
    expect(result.code).toContain('{ size: ($tactiql_SIZES.avatar) + (($tactiql_SIZES.page) === undefined ? 1 : ($tactiql_SIZES.page)) }');
    const through = native.transform(file('computed/computedAmbient.tsx'))!.operations.find((each) => each.name === 'computedAmbient_ThroughQuery')!;
    expect(through.persistedDocument).toContain('...computedAmbient_Middle_user(size: $size)');

    // One of the component's own props next to such a value, in one computation: named, with what to change.
    const errors = compiler.transform(file('computed/computedAmbientErrors.tsx'))!.diagnostics;
    expect(errors.map((diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code}`)).toEqual(['10:36 TACTIQL1012']);
    expect(errors[0]!.message).toContain('computed from "extra", which computedAmbientErrors_Mixed_todo gets as a prop, and from "SIZES.avatar", a value every query computes for itself');
    // The same advice, in the same words, as when the child computes it from a prop and such a value (ambient/operators, TACTIQL1005).
    const advice = 'not from both. Pass "SIZES.avatar" in as a prop too, from the component that starts the query as "extra" is, or compute the value there and pass the result as a prop.';
    expect(errors[0]!.message).toContain(advice);
    expect(compiler.transform(file('ambient/operators/operators.tsx'))!.diagnostics[0]!.message)
      .toContain(advice.replace('SIZES.avatar', 'CFG.size').replace('"extra"', '"n"'));
    // The advice applied.
    const fine = compiler.transform(file('computed/computedAmbientFine.tsx'))!;
    expect(fine.diagnostics).toEqual([]);
    expect(fine.operations.map((operation) => operation.variables.map((variable) => `$${variable.name} = ${variable.expr}`))).toEqual([
      ['$size = 4 + SIZES.avatar'], ['$size = n + SIZES.avatar'],
    ]);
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
    const variables = (name: string) => operation(name).variables.map((variable) => `$${variable.name} = ${variable.expr}`);
    expect(variables('computed_LevelsQuery')).toEqual(['$size = (k + 1) * 2']);
    expect(variables('computed_HookQuery')).toEqual(['$size = k * 16']);
    expect(result.code).toContain('startQuery($tactiql_computed_LevelsQuery, { size: (k + 1) * 2 })');
    // Native fragment arguments: an ordinary fragment variable, computed at the spread from the query's.
    const levels = native.transform(file('computed/computed.tsx'))!.operations.find((each) => each.name === 'computed_LevelsQuery')!;
    expect(levels.persistedDocument).toContain('...computed_Wrapper_user(size: $size)');
    expect(levels.persistedDocument).toContain('fragment computed_Wrapper_user($size: Int!) on User {\n  __typename\n  ...computed_Doubled_user(size: $size)');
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
      '8:34 TACTIQL1005', '11:34 TACTIQL1005', '18:73 TACTIQL2005', '26:46 TACTIQL1012',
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
    const document = (name: string) => operations.find((operation) => operation.name === `twice_${name}Query`)!.document;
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
      expect(new Set([...document(name).matchAll(/(avatar_[0-9a-f]{8}): avatar\(/g)].map((match) => match[1])).size, name).toBe(2);
    }
    // The child reads its key through the prop; the site passes it a constant.
    const lines = code!.split('\n');
    expect(lines.filter((line) => /function Doubled|\$tactiqlKeys\?\.|<Doubled user=\{viewer\} n=\{3\}/.test(line)).join('\n')).toMatchInlineSnapshot(`
      "function Doubled({ user, n, $tactiql: $tactiqlKeys }: { user: User; n: number }) {
        return <i>{user[$tactiqlKeys?.avatar_8958ccf1 ?? "avatar_8958ccf1"]}</i>;
        return <i>{user[$tactiqlKeys?.avatar_7b378602 ?? "avatar_7b378602"]}</i>;
        return viewer && <><Doubled user={viewer} n={2} /><Doubled user={viewer} n={3} $tactiql={{"avatar_8958ccf1":"avatar_c41cf26b"}} /></>;
        return viewer && <><Doubled user={viewer} n={a} /><Doubled user={viewer} n={3} $tactiql={{"avatar_8958ccf1":"avatar_c41cf26b"}} /></>;"
    `);
    expect(document('DifferentObjects').replace(/\s+/g, ' ')).toMatch(/author \{ __typename \.\.\.twice_Doubled_user_\w+ \} \} viewer \{ __typename \.\.\.twice_Doubled_user_\w+ \}/);
    expect(document('DifferentObjects')).toContain('avatar(size: 4)');
    expect(document('DifferentObjects')).toContain('avatar(size: 6)');
    // Equal values share the key: Same passes no keys.
    expect(lines.find((line) => line.includes('<Doubled user={viewer} n={a} /><Doubled user={viewer} n={a} />'))).toBeDefined();
  });

  it('names the prop and the module-level value an operator in a fragment\'s argument mixes, and takes a module const indexed by one', () => {
    const result = compiler.transform(file('ambient/operators/operators.tsx'))!;
    expect(result.diagnostics.map((diagnostic) => `${diagnostic.line} ${diagnostic.code} ${diagnostic.message.match(/(from the prop "\w+"|"\w+" in )/)?.[1]}`)).toEqual([
      '8 TACTIQL1005 from the prop "n"', '11 TACTIQL1005 from the prop "big"', '17 TACTIQL1005 "size" in ',
    ]);
    // Props alone are computed where the fragment is spread (see computed/); with a module-level value, the message names both.
    expect(result.diagnostics[0]!.message).toContain('computes a value from the prop "n" of Added with "CFG.size", a value every query computes for itself');
    expect(result.diagnostics[0]!.message).toContain('Pass "CFG.size" in as a prop too, from the component that starts the query as "n" is');
    expect(result.operations[0]!.variables.map((variable) => `$${variable.name} = ${variable.expr}`)).toEqual(['$size = CFG[KEY]', '$size_2 = n * 2']);
  });

  it('evaluates a member of a module const when a definition runs, and compiles a function returning a function that fetches', () => {
    const listed = compiler.transform(file('definitions/also/also.ts'))!;
    expect(listed.diagnostics).toEqual([]);
    expect(listed.operations.find((operation) => operation.name === 'also_listedQuery')!.variables.map((variable) => `$${variable.name} = ${variable.expr}`))
      .toEqual(['$limit = page.limit']);
    // What a caller reads through later()() is a fragment its module makes only when it reads through it: none here.
    expect(compiler.transform(file('definitions/also/nested.ts'))!.diagnostics).toEqual([]);
    const project = checkProject().diagnostics.filter((diagnostic) => diagnostic.code === 'TACTIQL2004' || diagnostic.file.includes('/also/'));
    expect(project).toEqual([]);
  });

  it('warns when nothing is read from a query a component starts, unless it is handed to something followed', () => {
    const result = compiler.transform(file('nothing/nothing.tsx'))!;
    expect(result.diagnostics.map((diagnostic) => `${diagnostic.severity} ${diagnostic.line}:${diagnostic.column} ${diagnostic.code}`))
      .toEqual(['warning 5:3 TACTIQL1175', 'warning 9:17 TACTIQL1175']);
    expect(result.diagnostics[0]!.message).toContain('so nothing_EmptyQuery would ask the server for nothing on every render');
  });

  it('takes no check of a context holding schema data for a condition of its providers\' queries', () => {
    const result = compiler.transform(file('context/checked/checked.tsx'))!;
    expect(result.diagnostics).toEqual([]);
    expect(result.operations[0]!.variables).toEqual([]);
    expect(result.operations[0]!.document).not.toContain('@include');
  });

  it('reports a provider of a context a fragment reads anywhere between the query and the read', () => {
    const { diagnostics } = compiler.transform(file('ambient/providers/providers.tsx'))!;
    // The owner, a component between, a hook's caller, a function the element is handed to, a component it is the children of.
    expect(diagnostics.map((diagnostic) => [diagnostic.code, diagnostic.message.match(/(\w+Query) reads/)?.[1], diagnostic.message.match(/provider of Locale at (\S+)/)?.[1]])).toEqual([
      ['TACTIQL1137', 'providers_OwnerQuery', 'providers.tsx:13:10'],
      ['TACTIQL1137', 'providers_BetweenQuery', 'providers.tsx:18:10'],
      ['TACTIQL1137', 'providers_useTodoQuery', 'providers.tsx:31:10'],
      ['TACTIQL1137', 'providers_HelperQuery', 'providers.tsx:36:10'],
      ['TACTIQL1137', 'providers_ChildrenQuery', 'providers.tsx:46:10'],
    ]);
    // Above the query, or around something else: fine.
    expect(compiler.transform(file('ambient/providers/fine.tsx'))!.diagnostics).toEqual([]);
  });

  it('reports a provider in plain sight: around an element handed as a prop, given with a spread, inside the data\'s provider', () => {
    const { diagnostics } = compiler.transform(file('ambient/sight/sight.tsx'))!;
    expect(diagnostics.map((diagnostic) => [diagnostic.line, diagnostic.code, diagnostic.message.match(/(\w+Query) reads/)?.[1], diagnostic.message.match(/provider of Locale at (\S+)/)?.[1]])).toEqual([
      [6, 'TACTIQL1137', 'sight_PropOfLayoutQuery', 'sight.tsx:13:10'],
      [6, 'TACTIQL1137', 'sight_SpreadProviderQuery', 'sight.tsx:22:10'],
      [33, 'TACTIQL1137', 'sight_InsideDataProviderQuery', 'sight.tsx:37:32'],
    ]);
    expect(diagnostics[1]!.message).toContain('(its props are spread, so whatever they hold, it provides a value)');
    // The advice applied: the provider above the component that starts the query, or the value as a prop.
    expect(compiler.transform(file('ambient/sight/sightFine.tsx'))!.diagnostics).toEqual([]);
  });

  it('reports a provider further down inside the data\'s provider: through components, in another module, as children, a render prop, a list', () => {
    const { diagnostics } = compiler.transform(file('ambient/sight/deep.tsx'))!;
    expect(diagnostics.map((diagnostic) => [diagnostic.line, diagnostic.code, diagnostic.message.match(/(\w+Query) reads/)?.[1], diagnostic.message.match(/provider of Locale at (\S+)/)?.[1]])).toEqual([
      [12, 'TACTIQL1137', 'deep_TwoBetweenQuery', 'deep.tsx:22:30'],
      [28, 'TACTIQL1137', 'deep_InOtherModuleQuery', 'french.tsx:6:10'],
      [38, 'TACTIQL1137', 'deep_AsChildrenQuery', 'deep.tsx:45:30'],
      [51, 'TACTIQL1137', 'deep_RenderPropQuery', 'french.tsx:9:10'],
      [61, 'TACTIQL1137', 'deep_InListQuery', 'deep.tsx:64:10'],
    ]);
    // A reader of a context's data takes no prop for a field argument: the advice says what works for it.
    expect(diagnostics[0]!.message).toContain('Provide Locale above the component that starts the query, or render this component outside the provider at deep.tsx:22:30.');
    // The advice applied, and providers around something else: fine.
    expect(compiler.transform(file('ambient/sight/deepFine.tsx'))!.diagnostics).toEqual([]);
  });

  it('reports ambient values that a query cannot compute where it starts', () => {
    const { diagnostics } = compiler.transform(file('ambient/errors.tsx'))!;
    const at = (diagnostic: Diagnostic) => `${diagnostic.file.split('/src/')[1]}:${diagnostic.line}:${diagnostic.column} ${diagnostic.code}`;
    expect(diagnostics.map(at)).toEqual([
      'ambient/errors.tsx:13:41 TACTIQL1136',
      'ambient/errors.tsx:39:30 TACTIQL1005',
      'ambient/Themed.tsx:8:34 TACTIQL1135',
      'ambient/Note.tsx:20:31 TACTIQL1137',
      'ambient/Note.tsx:20:31 TACTIQL1138',
    ]);
    const message = (code: string) => diagnostics.find((diagnostic) => diagnostic.code === code)!;
    expect(message('TACTIQL1135').message).toContain('which imports "theme" from Themed.tsx for it, but that module does not export it. Export it');
    // The provider and the query, both named.
    expect(message('TACTIQL1137').message).toContain('a provider of LocaleContext at errors.tsx:20:5 is between them');
    expect(message('TACTIQL1137').related?.map((related) => `${related.line}:${related.column} ${related.message}`)).toEqual(['20:5 the provider of LocaleContext']);
    expect(message('TACTIQL1138').message).toContain('the definition "first" runs outside components');
    expect(message('TACTIQL1005').message).toContain('A value every query can compute for itself needs no prop');
    // `tactiql why` on an ambient argument names it.
    const lines = readFileSync(file('ambient/Note.tsx'), 'utf8').split('\n');
    const line = lines.findIndex((text) => text.includes('locale: locale.value')) + 1;
    const argument = why(compiler, file('ambient/Note.tsx'), line, lines[line - 1]!.indexOf('locale.value') + 1)!;
    expect(argument.arguments[0]).toMatchObject({ root: { kind: 'fragment', name: 'Note_todo' }, ambient: { name: 'ambient_locale', type: 'String', expr: 'locale.value' } });
  });

  it('compiles plain objects spread as props, and feeds and query roots in hook dependency lists', () => {
    expect(compiler.transform(file('flows/plainSpread.tsx'))!.diagnostics).toEqual([]);
  });

  it('sees through memo, forwardRef, library wrappers and project wrappers that render a component with the same props', () => {
    const result = compiler.transform(file('hoc/wrapped.tsx'))!;
    expect(result.diagnostics).toEqual([]);
    const document = result.operations[0]!.document;
    for (const fragment of ['hoc_wrapped_Item_todo', 'hoc_wrapped_Done_todo', 'hoc_wrapped_Forwarded_todo']) expect(document).toContain(`...${fragment}`);
    // A wrapper that renders it with other props says what it is.
    const [diagnostic, ...rest] = compiler.transform(file('hoc/wrappedErrors.tsx'))!.diagnostics;
    expect(rest).toEqual([]);
    expect(diagnostic).toMatchObject({ code: 'TACTIQL1007', line: 17, column: 72 });
    expect(diagnostic!.message).toBe(
      'Cannot see what reads the Todo data passed as "todo": "Titled" is what the higher-order component withTitle(Item) returns, ' +
        'and the compiler cannot see through it to "Item" (it does not render "Item" with the same props, or its code is out of sight). ' +
        'Render "Item" where the data is passed to it, inside what the wrapper adds, or have the wrapper render it with the props it ' +
        'is given (<Inner {...props} />).',
    );
  });

  it('lets fixtures reach components that receive data, and asks for mock() where a plain object cannot answer a read', () => {
    const fixtures = compiler.transform(file('testing/fixtures.tsx'))!;
    expect(fixtures.diagnostics).toEqual([]);
    expect(fixtures.operations).toEqual([]);
    // Printed list fixtures pasted as the prop (`[mock<Todo>({ ... })]`), and the forms a test builds fixtures in (review F14).
    const pasted = compiler.transform(file('testing/pastedFixtures.tsx'))!;
    expect(pasted.diagnostics).toEqual([]);
    expect(pasted.operations).toEqual([]);
    // Given to a component that groups them and reads them through a registry, an action and a value every query computes.
    const grouped = compiler.transform(file('testing/pastedSweep.tsx'))!;
    expect(grouped.diagnostics).toEqual([]);
    expect(grouped.operations.map((operation) => operation.document.split(' ')[0])).toEqual(['mutation']);
    // Directly, and through the fragment of a child the component renders.
    const { diagnostics } = compiler.transform(file('testing/fixtureErrors.tsx'))!;
    expect(diagnostics.map((diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code}`)).toEqual(['8:15 TACTIQL1110', '9:16 TACTIQL1110']);
    expect(diagnostics[0]!.message).toBe(
      'This object is passed to Card as Todo data, and it reads "comments" with arguments: compiled, it reads "comments_f42f3e5c", ' +
        'which a plain object does not have. Wrap it in mock<Todo>(...) from @tactiql/runtime/testing, which answers that read from ' +
        '"comments" (or a function of its arguments).',
    );
    expect(diagnostics[1]!.message).toContain('and Card_todo, which it spreads, reads "comments"');
    expect(compiler.check([file('testing/fixtureErrors.tsx')]).diagnostics.map((diagnostic) => diagnostic.code)).toEqual(['TACTIQL1110', 'TACTIQL1110']);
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
    expect(diagnostics.filter((diagnostic) => diagnostic.code !== 'TACTIQL2001').map((diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code}`)).toEqual([
      '26:44 TACTIQL1055',
      '26:96 TACTIQL1055',
    ]);
  });

  it('passes fragment arguments from render callbacks written in the component that starts the query', () => {
    const result = compiler.transform(file('flows/renderArgs.tsx'))!;
    expect(result.diagnostics).toEqual([]);
    const variables = Object.fromEntries(result.operations.map((operation) => [operation.name, operation.variables.map((variable) => `$${variable.name} = ${variable.expr}`)]));
    expect(variables).toEqual({
      renderArgs_HomeQuery: ['$first = first'],
      renderArgs_NamedQuery: ['$first = first'],
      renderArgs_SessionQuery: ['$first = first'],
    });
    // A function passed by the name of a const used once, its data from what is passed with it, reads like one written there.
    expect(result.operations.find((operation) => operation.name === 'renderArgs_NamedQuery')!.document).not.toContain('renderArgs_render_todo');
    // What stays an error points at the argument.
    const { diagnostics } = compiler.transform(file('flows/renderArgErrors.tsx'))!;
    expect(diagnostics.map((diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code} ${diagnostic.end - diagnostic.start}`)).toEqual([
      '14:81 TACTIQL1012 16',
      '25:41 TACTIQL1012 1',
    ]);
  });

  it('does not trace values kept across renders, and says how to keep a selection instead', () => {
    const { diagnostics } = compiler.transform(file('state.tsx'))!;
    expect(diagnostics.map((diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code}`)).toEqual([
      // At the handoff, with where it is read as related.
      '11:44 TACTIQL1001',
      '16:27 TACTIQL1001',
      // A context made with createContext() at module level is followed (see context/): its reads go to its providers.
      '16:66 TACTIQL1001',
    ]);
    expect(diagnostics[0]!.message).toMatchInlineSnapshot(`""selected" keeps a Todo across renders (useState), and "setSelected" is handed on at state.tsx:16:98 (\`setSelected\`), where what it sets is out of sight. State is followed when this component is the only place it is set, with data of a query it starts or of its props; then a read of "selected" is fetched like a read of that data. Set it only here, or keep the id instead (setSelected(todo.id)) and look the todo up in the query's current data: todos.find((todo) => todo.id === selectedId). It is read or set in 1 other place (listed as related), which this fixes too."`);
    expect(diagnostics.map((diagnostic) => /across renders \((use\w+)\)/.exec(diagnostic.message)?.[1])).toEqual([
      'useState',
      'useRef',
      'useStore',
    ]);
    // The recipe: keep the id, look the object up in the current data.
    expect(documents('byId.tsx')).toMatchInlineSnapshot(`
      "query byId_ByIdQuery {
        todos {
          __typename
          author {
            __typename
            name
          }
          id
          text
        }
      }
      "
    `);
  });

  it('compiles startPages() into a query run once per page, with variables computed from the page parameter', () => {
    const result = compiler.transform(file('pages/Feed.tsx'))!;
    expect(result.diagnostics).toEqual([]);
    expect(result.operations.map((operation) => operation.name)).toEqual([
      'Feed_feedPagesQuery',
      'Feed_Offsets_feedPagesQuery',
      'Feed_Board_openPagesQuery',
      'Feed_Board_donePagesQuery',
      'Feed_Discussed_feedPagesQuery',
    ]);
    // Cursors: what the second function reads from a page is selected on it.
    expect(result.operations[0]!.document).toMatchInlineSnapshot(`
      "query Feed_feedPagesQuery($after: String, $status: Status) {
        todoPages_4c2f651e: todoPages(after: $after, first: 10, status: $status) {
          __typename
          edges {
            __typename
            node {
              __typename
              ...TodoItem_todo
            }
          }
          pageInfo {
            __typename
            endCursor
            hasNextPage
          }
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
    // Offsets; a guard on the page parameter; an object as the page parameter.
    expect(result.operations.slice(1, 4).map((operation) => operation.document).join('\n')).toMatchInlineSnapshot(`
      "query Feed_Offsets_feedPagesQuery($offset: Int) {
        todos_dcffc55c: todos(limit: 10, offset: $offset) {
          __typename
          text
        }
      }

      query Feed_Board_openPagesQuery($size: Int!, $after: String, $include: Boolean!) {
        todoPages_09cf8841: todoPages(after: $after, first: $size, status: OPEN) {
          __typename
          edges {
            __typename
            node {
              __typename
              text
            }
          }
          pageInfo {
            __typename
            endCursor
          }
        }
        viewer @include(if: $include) {
          __typename
          name
        }
      }

      query Feed_Board_donePagesQuery($first: Int!, $after: String) {
        todoPages_87023aef: todoPages(after: $after, first: $first, status: DONE) {
          __typename
          edges {
            __typename
            node {
              __typename
              done
            }
          }
          pageInfo {
            __typename
            endCursor
            hasNextPage
          }
        }
      }
      "
    `);
    // A fragment argument passed where the pages are rendered.
    expect(result.operations[4]!.document).toMatchInlineSnapshot(`
      "query Feed_Discussed_feedPagesQuery($offset: Int, $first: Int) {
        todos_92e396f8: todos(limit: 5, offset: $offset) {
          __typename
          ...Feed_Comments_todo_b8c3f149
        }
      }

      fragment Feed_Comments_todo_b8c3f149 on Todo {
        __typename
        comments_115ad97c: comments(first: $first) {
          __typename
          body
        }
      }
      "
    `);
  });

  it('passes startPages() a function from the page parameter to the variables and the parameter, defaulted', () => {
    const code = body('pages/Feed.tsx');
    const calls = code.split('\n').filter((line) => line.includes('startPages($tactiql'));
    expect(calls.join('\n')).toMatchInlineSnapshot(`
      "  const feed = startPages($tactiql_Feed_feedPagesQuery, ($tactiql_param: string | null = null) => [{ after: $tactiql_param, status: status }, $tactiql_param], (query, after: string | null = null) => query.todoPages_4c2f651e,
        const feed = startPages($tactiql_Feed_Offsets_feedPagesQuery, ($tactiql_param = 0) => [{ offset: $tactiql_param }, $tactiql_param], (query, offset = 0) => query.todos_dcffc55c,
        const open = startPages($tactiql_Feed_Board_openPagesQuery, ($tactiql_param: string | null = null) => [{ size: size, after: $tactiql_param, include: !!($tactiql_param === null) }, $tactiql_param], (query, after: string | null = null) => ({
        const done = startPages($tactiql_Feed_Board_donePagesQuery, ($tactiql_param: { after: string | null; first: number } = { after: null, first: size }) => { const { after: $tactiql_p_after, first: $tactiql_p_first } = $tactiql_param; return [{ first: $tactiql_p_first, after: $tactiql_p_after }, $tactiql_param]; }, (query, { after, first }: { after: string | null; first: number } = { after: null, first: size }) =>
        const feed = startPages($tactiql_Feed_Discussed_feedPagesQuery, ($tactiql_param = 0) => [{ offset: $tactiql_param, first: first }, $tactiql_param], (query, offset = 0) => query.todos_92e396f8,"
    `);
  });

  it('compiles a hook that returns a feed like one that returns its query data', () => {
    expect(documents('pages/useFeed.ts')).toMatchInlineSnapshot(`
      "query useFeed_useTodoFeedPagesQuery($first: Int, $offset: Int) {
        todos_7c929263: todos(limit: $first, offset: $offset) {
          __typename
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

      query useFeed_useViewerQuery {
        viewer {
          __typename
          name
        }
      }

      query useFeed_useTodoPages_feedPagesQuery($offset: Int) {
        todos_f62013be: todos(limit: 3, offset: $offset) {
          __typename
          text
        }
      }
      "
    `);
    expect(compiler.transform(file('pages/callers.tsx'))!.diagnostics).toEqual([]);
  });

  it('compiles refetch() and request policies without selecting anything more', () => {
    expect(documents('pages/callers.tsx')).toMatchInlineSnapshot(`
      "query pages_callers_RefreshableQuery {
        viewer {
          __typename
          name
        }
      }
      "
    `);
    expect(body('pages/callers.tsx')).toContain(
      "startQuery($tactiql_pages_callers_RefreshableQuery, undefined, { requestPolicy: 'network-only' })",
    );
    expect(body('pages/useFeed.ts')).toContain("startQuery($tactiql_useFeed_useViewerQuery, undefined, { requestPolicy: 'cache-and-network' })");
  });

  it('names the pages query in why', () => {
    const lines = readFileSync(file('pages/Feed.tsx'), 'utf8').split('\n');
    const line = lines.findIndex((text) => text.includes('edge.node.done')) + 1;
    const result = why(compiler, file('pages/Feed.tsx'), line, lines[line - 1]!.lastIndexOf('done') + 1)!;
    expect(result.read?.text).toBe('edge.node.done');
    expect(result.operations.map((inclusion) => [inclusion.operation.name, inclusion.path.join('.')])).toEqual([
      ['Feed_Board_donePagesQuery', 'todoPages_87023aef.edges.node.done'],
    ]);
  });

  it('says a nested feed\'s source that may be missing is to be narrowed in a component, which compiles (TACTIQL1235)', () => {
    const { diagnostics } = compiler.transform(file('pages/nullableSource.tsx'))!;
    expect(diagnostics.map((diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code}`)).toEqual(['7:5 TACTIQL1235', '16:5 TACTIQL1235']);
    expect(diagnostics[0]!.message).toBe(
      '"viewer" may be null (its type is User | null), and startPages() reads the list\'s first page from it and later pages by its key: ' +
        'while it is missing there is no list. Start the feed in a component rendered once it is there, {viewer && <Feed user={viewer} />}, ' +
        'calling startPages(user, (user, after = null) => ...) in Feed with the prop typed User.',
    );
    // What it says to write.
    const fixed = compiler.transform(file('pages/nullableSourceFixed.tsx'))!;
    expect(fixed.diagnostics).toEqual([]);
    expect(fixed.operations.map((operation) => operation.name).sort()).toEqual(['nullableSourceFixed_Feed_feedPagesQuery', 'nullableSourceFixed_MaybeViewerQuery']);
  });

  it('reports what startPages() and refetch() cannot compile', () => {
    const { diagnostics } = compiler.transform(file('pages/pagesErrors.tsx'))!;
    expect(diagnostics.map((diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code}`).sort()).toMatchInlineSnapshot(`
      [
        "15:22 TACTIQL1061",
        "28:14 TACTIQL1062",
        "39:5 TACTIQL1063",
        "48:5 TACTIQL1064",
        "57:13 TACTIQL1065",
        "68:28 TACTIQL1004",
        "77:41 TACTIQL1066",
        "7:16 TACTIQL1060",
        "83:86 TACTIQL1066",
        "92:11 TACTIQL1001",
      ]
    `);
    const message = (code: string) => diagnostics.find((diagnostic) => diagnostic.code === code)!.message;
    expect(message('TACTIQL1004')).toMatchInlineSnapshot(`""limit" must be known when a page is requested, before the page function runs: use the page parameter ("offset"), values declared before startPages(), and property reads and the language's conversions of them (Number(x), text.trim()), without calling other functions or declaring variables in the page function."`);
    expect(message('TACTIQL1066')).toMatchInlineSnapshot(`"refetch() takes what startQuery() or startPages() returned (or a hook returned of it), so that it knows which query to run again, and "todos as never" is something else: data read from a query, or data a component received. Pass the query itself; a child component that needs to refresh its parent's query takes an onRefresh prop: <TodoList todos={todos} onRefresh={() => refetch(query)} />."`);
    // Pages kept in state point to startPages().
    expect(message('TACTIQL1001')).toContain('Pages appended to state one after another are what startPages() is for');
    expect(message('TACTIQL1001')).toContain('which is not data of a query the compiler follows here');
    // A feed passed whole to a component compiles: the child's reads are a fragment of the pages' query.
    expect(diagnostics.filter((diagnostic) => diagnostic.line >= 99)).toEqual([]);
  });

  describe('feeds whose first page comes with their parent', () => {
    it('selects page one in the parent, specialized per spread, and later pages through node(id:)', () => {
      expect(documents('pages/nested.tsx')).toMatchInlineSnapshot(`
        "query pages_nested_UserTodos_feedPagesQuery($id: ID!, $first: Int!, $after: String) {
          node_ddac779b: node(id: $id) {
            __typename
            ... on User {
              __typename
              id
              todoPages_6ff4bf27: todoPages(after: $after, first: $first) {
                __typename
                edges {
                  __typename
                  cursor
                  node {
                    __typename
                    ...TodoItem_todo
                  }
                }
                pageInfo {
                  __typename
                  endCursor
                  hasNextPage
                }
              }
            }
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

        query pages_nested_ProfileQuery {
          viewer {
            __typename
            ...pages_nested_UserTodos_user_15c6be2b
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

        fragment pages_nested_UserTodos_user_15c6be2b on User {
          __typename
          id
          todoPages_6ff4bf27: todoPages(after: null, first: 5) {
            __typename
            edges {
              __typename
              cursor
              node {
                __typename
                ...TodoItem_todo
              }
            }
            pageInfo {
              __typename
              endCursor
              hasNextPage
            }
          }
        }

        query pages_nested_AuthorsQuery {
          todos_63f06fd0: todos(limit: 3) {
            __typename
            author {
              __typename
              ...pages_nested_UserTodos_user_8976684a
            }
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

        fragment pages_nested_UserTodos_user_8976684a on User {
          __typename
          id
          todoPages_6ff4bf27: todoPages(after: null, first: 20) {
            __typename
            edges {
              __typename
              cursor
              node {
                __typename
                ...TodoItem_todo
              }
            }
            pageInfo {
              __typename
              endCursor
              hasNextPage
            }
          }
        }

        query pages_nested_useUserTodosPagesQuery($id: ID!, $after: String) {
          node_ddac779b: node(id: $id) {
            __typename
            ... on User {
              __typename
              id
              todoPages_de729563: todoPages(after: $after, first: 3, status: OPEN) {
                __typename
                edges {
                  __typename
                  node {
                    __typename
                    text
                  }
                }
                pageInfo {
                  __typename
                  endCursor
                }
              }
            }
          }
        }

        query pages_nested_RootTodosQuery {
          todoPages_2e050dfb: todoPages(after: null, first: 10) {
            __typename
            edges {
              __typename
              node {
                __typename
                done
              }
            }
            pageInfo {
              __typename
              endCursor
              hasNextPage
            }
          }
          viewer {
            __typename
            name
          }
        }

        query pages_nested_RootTodos_feedPagesQuery($after: String) {
          todoPages_2e050dfb: todoPages(after: $after, first: 10) {
            __typename
            edges {
              __typename
              node {
                __typename
                done
              }
            }
            pageInfo {
              __typename
              endCursor
              hasNextPage
            }
          }
        }

        query pages_nested_BoardTodos_feedPagesQuery($name: String!, $after: String) {
          board_023fdf6d: board(name: $name) {
            __typename
            todoPages_2e050dfb: todoPages(after: $after, first: 10) {
              __typename
              edges {
                __typename
                node {
                  __typename
                  text
                }
              }
              pageInfo {
                __typename
                endCursor
              }
            }
          }
        }

        query pages_nested_BoardsQuery {
          boards {
            __typename
            name
            ...pages_nested_BoardTodos_board
          }
        }

        fragment pages_nested_BoardTodos_board on Board {
          __typename
          name
          todoPages_2e050dfb: todoPages(after: null, first: 10) {
            __typename
            edges {
              __typename
              node {
                __typename
                text
              }
            }
            pageInfo {
              __typename
              endCursor
            }
          }
        }

        query pages_nested_MineQuery {
          viewer {
            __typename
            ...pages_nested_OpenTodos_user
          }
        }

        fragment pages_nested_OpenTodos_user on User {
          __typename
          todoPages_de729563: todoPages(after: null, first: 3, status: OPEN) {
            __typename
            edges {
              __typename
              node {
                __typename
                text
              }
            }
          }
          ...pages_nested_useUserTodos_user
        }

        fragment pages_nested_useUserTodos_user on User {
          __typename
          id
          todoPages_de729563: todoPages(after: null, first: 3, status: OPEN) {
            __typename
            pageInfo {
              __typename
              endCursor
            }
          }
        }
        "
      `);
    });

    it('passes the source and the page variables to startPages()', () => {
      const calls = body('pages/nested.tsx').split('\n').filter((line) => line.includes('startPages($tactiql'));
      expect(calls.join('\n')).toMatchInlineSnapshot(`
        "  const feed = startPages($tactiql_pages_nested_UserTodos_feedPagesQuery, ($tactiql_param: string | null = null) => [{ id: user.id, first: first, after: $tactiql_param }, $tactiql_param], user,
          return startPages($tactiql_pages_nested_useUserTodosPagesQuery, ($tactiql_param: string | null = null) => [{ id: user.id, after: $tactiql_param }, $tactiql_param], user,
          const feed = startPages($tactiql_pages_nested_RootTodos_feedPagesQuery, ($tactiql_param: string | null = null) => [{ after: $tactiql_param }, $tactiql_param], query,
          const feed = startPages($tactiql_pages_nested_BoardTodos_feedPagesQuery, ($tactiql_param: string | null = null) => [{ name: board.name, after: $tactiql_param }, $tactiql_param], board,"
      `);
    });

    it('tells the runtime how to find the entity in a later page', () => {
      const { code } = compiler.transform(file('pages/nested.tsx'))!;
      const feeds = [...code!.matchAll(/"name":"(pages_nested_\w+PagesQuery)".*?"feed":(\{[^}]*\})/g)].map(([, name, feed]) => `${name} ${feed}`);
      expect(feeds).toMatchInlineSnapshot(`
        [
          "pages_nested_UserTodos_feedPagesQuery {"path":["node_ddac779b"],"keys":["id"],"type":"User","via":"node"}",
          "pages_nested_useUserTodosPagesQuery {"path":["node_ddac779b"],"keys":["id"],"type":"User","via":"node"}",
          "pages_nested_RootTodos_feedPagesQuery {"path":[],"keys":[],"type":"Query","via":"root"}",
          "pages_nested_BoardTodos_feedPagesQuery {"path":["board_023fdf6d"],"keys":[],"type":"Board","via":"refetchFrom"}",
        ]
      `);
    });

    it('tells the runtime where the lists of keyed objects are in the pages, outside lists', () => {
      const lists = (path: string) => {
        const { code } = compiler.transform(file(path))!;
        return [...code!.matchAll(/"name":"(\w+PagesQuery)"[^;]*?"lists":(\[\[.*?\]\])/g)].map(([, name, found]) => `${name} ${found}`);
      };
      expect([...lists('pages/nested.tsx'), ...lists('pages/Feed.tsx')]).toMatchInlineSnapshot(`
        [
          "pages_nested_UserTodos_feedPagesQuery [["node_ddac779b","todoPages_6ff4bf27","edges"]]",
          "pages_nested_useUserTodosPagesQuery [["node_ddac779b","todoPages_de729563","edges"]]",
          "pages_nested_RootTodos_feedPagesQuery [["todoPages_2e050dfb","edges"]]",
          "pages_nested_BoardTodos_feedPagesQuery [["board_023fdf6d","todoPages_2e050dfb","edges"]]",
          "Feed_feedPagesQuery [["todoPages_4c2f651e","edges"]]",
          "Feed_Offsets_feedPagesQuery [["todos_dcffc55c"]]",
          "Feed_Board_openPagesQuery [["todoPages_09cf8841","edges"]]",
          "Feed_Board_donePagesQuery [["todoPages_87023aef","edges"]]",
          "Feed_Discussed_feedPagesQuery [["todos_92e396f8"]]",
        ]
      `);
    });

    it('tells the runtime what a feed is paged by: the arguments down to its list, never stable after a mutation', () => {
      const { code } = compiler.transform(file('pages/Feed.tsx'))!;
      const pagedBy = [...code!.matchAll(/"name":"(\w+PagesQuery)"[^;]*?"pagedBy":(\[.*?\])/g)].map(([, name, found]) => `${name} ${found}`);
      expect(pagedBy).toMatchInlineSnapshot(`
        [
          "Feed_feedPagesQuery ["after","first","status"]",
          "Feed_Offsets_feedPagesQuery ["limit","offset"]",
          "Feed_Board_openPagesQuery ["after","first","status"]",
          "Feed_Board_donePagesQuery ["after","first","status"]",
          "Feed_Discussed_feedPagesQuery ["limit","offset"]",
        ]
      `);
    });

    it('tells the runtime the key fields of the objects in the pages, which a feed shows once each', () => {
      const { code } = compiler.transform(file('pages/nested.tsx'))!;
      const keys = [...code!.matchAll(/"name":"(pages_nested_\w+PagesQuery)".*?"keys":(\{[^}]*\})/g)].map(([, name, keys]) => `${name} ${keys}`);
      expect(keys).toMatchInlineSnapshot(`
        [
          "pages_nested_UserTodos_feedPagesQuery {"Comment":["id"],"Todo":["id"],"User":["id"]}",
          "pages_nested_useUserTodosPagesQuery {"Comment":["id"],"Todo":["id"],"User":["id"]}",
          "pages_nested_RootTodos_feedPagesQuery {"Todo":["id"]}",
          "pages_nested_BoardTodos_feedPagesQuery {"Todo":["id"]}",
        ]
      `);
    });

    it('notes both places for tactiql print, without changing the document sent', () => {
      const operations = compiler.transform(file('pages/nested.tsx'))!.operations;
      const notes = operations.flatMap((operation) =>
        (operation.annotated ?? '').split('\n').filter((line) => line.includes('#')).map((line) => `${operation.name}: ${line.trim()}`));
      expect(notes).toMatchInlineSnapshot(`
        [
          "pages_nested_UserTodos_feedPagesQuery: node_ddac779b: node(id: $id) {  # how pages_nested_UserTodos_feedPagesQuery finds its entity",
          "pages_nested_UserTodos_feedPagesQuery: id  # how pages_nested_UserTodos_feedPagesQuery finds its entity",
          "pages_nested_ProfileQuery: todoPages_6ff4bf27: todoPages(after: null, first: 5) {  # first page of pages_nested_UserTodos_feedPagesQuery",
          "pages_nested_AuthorsQuery: todoPages_6ff4bf27: todoPages(after: null, first: 20) {  # first page of pages_nested_UserTodos_feedPagesQuery",
          "pages_nested_useUserTodosPagesQuery: node_ddac779b: node(id: $id) {  # how pages_nested_useUserTodosPagesQuery finds its entity",
          "pages_nested_useUserTodosPagesQuery: id  # how pages_nested_useUserTodosPagesQuery finds its entity",
          "pages_nested_RootTodosQuery: todoPages_2e050dfb: todoPages(after: null, first: 10) {  # first page of pages_nested_RootTodos_feedPagesQuery",
          "pages_nested_BoardsQuery: todoPages_2e050dfb: todoPages(after: null, first: 10) {  # first page of pages_nested_BoardTodos_feedPagesQuery",
          "pages_nested_MineQuery: todoPages_de729563: todoPages(after: null, first: 3, status: OPEN) {  # first page of pages_nested_useUserTodosPagesQuery",
        ]
      `);
      for (const operation of operations) expect(operation.annotated?.replace(/ {2}# .*$/gm, '') ?? operation.document).toBe(operation.document);
      expect(operations.flatMap((operation) => (operation.feed ? [`${operation.name} ${JSON.stringify(operation.feed)}`] : []))).toMatchInlineSnapshot(`
        [
          "pages_nested_UserTodos_feedPagesQuery {"type":"User","via":"node","parent":"pages_nested_UserTodos_user"}",
          "pages_nested_useUserTodosPagesQuery {"type":"User","via":"node","parent":"pages_nested_useUserTodos_user"}",
          "pages_nested_RootTodos_feedPagesQuery {"type":"Query","via":"root","parent":"pages_nested_RootTodosQuery"}",
          "pages_nested_BoardTodos_feedPagesQuery {"type":"Board","via":"refetchFrom","parent":"pages_nested_BoardTodos_board"}",
        ]
      `);
    });

    it('shows page one and later pages in why', () => {
      const lines = readFileSync(file('pages/nested.tsx'), 'utf8').split('\n');
      const line = lines.findIndex((text) => text.includes('user.todoPages({ first, after })')) + 1;
      const result = why(compiler, file('pages/nested.tsx'), line, lines[line - 1]!.indexOf('user.todoPages') + 1)!;
      expect(result.operations.map((inclusion) => [inclusion.operation.name, inclusion.path.join('.')])).toMatchInlineSnapshot(`
        [
          [
            "pages_nested_UserTodos_feedPagesQuery",
            "node_ddac779b.todoPages_6ff4bf27",
          ],
          [
            "pages_nested_ProfileQuery",
            "viewer.todoPages_6ff4bf27",
          ],
          [
            "pages_nested_AuthorsQuery",
            "todos_63f06fd0.author.todoPages_6ff4bf27",
          ],
        ]
      `);
    });

    it('reports what a nested feed cannot compile', () => {
      const { diagnostics } = compiler.transform(file('pages/nestedErrors.tsx'))!;
      // One diagnostic for each mistake: no TACTIQL1001 for reads of a source that is not traced.
      expect(diagnostics.map((diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code} ${diagnostic.message}`).sort()).toMatchInlineSnapshot(`
        [
          "17:18 TACTIQL1166 refetchFrom must return the Board the list belongs to, read from the query it is given, and returns User. Read it by a root field: refetchFrom: (query) => query.board({ ... }).",
          "25:107 TACTIQL1167 "status" is not something the parent can supply, and the first page of this list is part of the parent's query: values the page function captures are what a fragment argument may be, props of Filtered, literals, or values every query computes for itself. A list filtered by local state is its own query: startPages((query, after = null) => …).",
          "31:63 TACTIQL1168 The page parameter "after" needs a literal default: the first page is part of the parent's query with the page parameter at its default, which is written into that document, and "start()" is not a literal. Write (user, after: string | null = null) => ... for a cursor, = 0 for an offset.",
          "37:27 TACTIQL1169 "current" is not schema data Picked received, so startPages() cannot read its first page from the query it comes from. Pass a parameter or prop typed with a schema type (issue: Issue), data from startQuery() in Picked, or the query root; for a list of its own, leave it out: startPages((query, after = null) => query.field({ ..., after }), next).",
          "43:116 TACTIQL1170 The page function reads "viewer", data from outside its first parameter ("user"): page one is read where the function reads user, and later pages from user read again, so "viewer" is in neither. Here it is where the list starts (after ?? viewer.name), and page one is part of the parent's query, which cannot start at a value of its own response: start the list as a query of its own, startPages((query, after = null) => ...), with the value as a prop.",
        ]
      `);
    });

    it('reads later pages of a feed without a key lookup by the path each parent took', () => {
      const result = compiler.transform(file('derived/derived.tsx'))!;
      expect(result.diagnostics).toEqual([]);
      // The feed's own pages operation is never sent: each parent's route has one.
      expect(result.operations.map((operation) => operation.name).sort()).toEqual([
        'derived_AfterBoardQuery',
        'derived_AfterBoard_DerivedTodos_feedPagesQuery',
        'derived_NamedBoardQuery',
        'derived_NamedBoard_DerivedTodos_feedPagesQuery',
        'derived_PinnedBoardQuery',
        'derived_PinnedBoard_DerivedTodos_feedPagesQuery',
        'derived_TwoBoardsQuery',
        'derived_TwoBoards_1_DerivedTodos_feedPagesQuery',
        'derived_TwoBoards_2_DerivedTodos_feedPagesQuery',
        'derived_ViewerBoardQuery',
        'derived_ViewerBoard_DerivedTodos_feedPagesQuery',
      ]);
      const operation = (name: string) => result.operations.find((candidate) => candidate.name === name)!;
      expect(operation('derived_NamedBoard_DerivedTodos_feedPagesQuery').document).toMatchInlineSnapshot(`
        "query derived_NamedBoard_DerivedTodos_feedPagesQuery($after: String, $name: String!) {
          board_023fdf6d: board(name: $name) {
            __typename
            todoPages_2e050dfb: todoPages(after: $after, first: 10) {
              __typename
              edges {
                __typename
                node {
                  __typename
                  text
                }
              }
              pageInfo {
                __typename
                endCursor
              }
            }
          }
        }
        "
      `);
      expect(operation('derived_NamedBoard_DerivedTodos_feedPagesQuery').feed).toEqual({ type: 'Board', via: 'path', parent: 'derived_NamedBoardQuery', path: 'board(name: $name)' });
      // A parent's variable named like one of the feed's is renamed, and bound to the parent's.
      const after = operation('derived_AfterBoard_DerivedTodos_feedPagesQuery');
      expect(after.variables.map((variable) => `${variable.name}: ${variable.type}`)).toEqual(['after: String', 'after_: String!']);
      expect(after.document).toContain('board_0c9b8413: board(name: $after_)');
      // Nullable steps, and a type condition on the last one.
      expect(operation('derived_ViewerBoard_DerivedTodos_feedPagesQuery').document).toContain('viewer {\n    __typename\n    board {\n      __typename\n      todoPages_2e050dfb');
      expect(operation('derived_PinnedBoard_DerivedTodos_feedPagesQuery').document).toContain('pinned {\n    __typename\n    ... on Board {\n      __typename\n      todoPages_2e050dfb');
      expect(operation('derived_PinnedBoard_DerivedTodos_feedPagesQuery').feed?.path).toBe('pinned on Board');
      // Two occurrences in one query: a route each.
      expect(operation('derived_TwoBoards_1_DerivedTodos_feedPagesQuery').document).toContain('board(name: "a")');
      expect(operation('derived_TwoBoards_2_DerivedTodos_feedPagesQuery').document).toContain('board(name: "b")');
      // The parent's artifact carries its routes: the path, the pages operation and the variables it binds.
      const artifact = (name: string) => JSON.parse(new RegExp(`const \\$tactiql_${name} = (\\{.*?\\});(?:const|import| )`).exec(result.code!)![1]!);
      const named = artifact('derived_NamedBoardQuery');
      expect(named.routes).toHaveLength(1);
      expect(named.routes[0]).toMatchObject({ feed: 'derived_DerivedTodos_feedPagesQuery', path: ['board_023fdf6d'], bind: { name: 'name' } });
      expect(named.routes[0].pages).toMatchObject({
        name: 'derived_NamedBoard_DerivedTodos_feedPagesQuery',
        id: operation('derived_NamedBoard_DerivedTodos_feedPagesQuery').id,
        feed: { path: ['board_023fdf6d'], keys: [], type: 'Board', via: 'path' },
        lists: [['board_023fdf6d', 'todoPages_2e050dfb', 'edges']],
      });
      expect(artifact('derived_AfterBoardQuery').routes[0].bind).toEqual({ after_: 'after' });
      expect(artifact('derived_TwoBoardsQuery').routes.map((route: { path: string[] }) => route.path)).toEqual([['board_3f5b4dae'], ['board_16cde7cd']]);
      expect(artifact('derived_DerivedTodos_feedPagesQuery')).toEqual({ kind: 'query', name: 'derived_DerivedTodos_feedPagesQuery', feed: { path: [], keys: [], type: 'Board', via: 'path' } });
      // The manifest has the routes' pages operations, and not the feed's own.
      const { manifest, operations, unsent } = compiler.check([file('derived/derived.tsx')]);
      expect(operation('derived_NamedBoard_DerivedTodos_feedPagesQuery').id in manifest).toBe(true);
      expect(operations.map((candidate) => candidate.name)).not.toContain('derived_DerivedTodos_feedPagesQuery');
      expect(unsent.find((candidate) => candidate.name === 'derived_DerivedTodos_feedPagesQuery')?.sentBy.sort()).toEqual([
        'derived_AfterBoard_DerivedTodos_feedPagesQuery',
        'derived_NamedBoard_DerivedTodos_feedPagesQuery',
        'derived_PinnedBoard_DerivedTodos_feedPagesQuery',
        'derived_TwoBoards_1_DerivedTodos_feedPagesQuery',
        'derived_TwoBoards_2_DerivedTodos_feedPagesQuery',
        'derived_ViewerBoard_DerivedTodos_feedPagesQuery',
      ]);
    });

    it('reads later pages by the path in native fragment-arguments mode too', () => {
      const result = native.transform(file('derived/derived.tsx'))!;
      expect(result.diagnostics).toEqual([]);
      const pages = result.operations.find((operation) => operation.name === 'derived_NamedBoard_DerivedTodos_feedPagesQuery')!;
      // The route's pages operation spreads no fragment: what the client sends is what is persisted.
      expect(pages.persistedDocument.trim()).toBe(pages.sent.trim());
      expect(pages.document).toBe(compiler.transform(file('derived/derived.tsx'))!.operations.find((operation) => operation.name === pages.name)!.document);
    });

    it('reports a path the compiler cannot replay at the feed, naming the hop', () => {
      const { diagnostics } = compiler.transform(file('derived/derivedErrors.tsx'))!;
      expect(diagnostics.map((diagnostic) => `${relative(root, diagnostic.file)}:${diagnostic.line}:${diagnostic.column} ${diagnostic.code} ${diagnostic.message}`).sort()).toMatchInlineSnapshot(`
        [
          "src/derived/derived.tsx:5:16 TACTIQL1165 Later pages of this list are read from Board again, and derivedErrors_ListedBoardsQuery reaches it by a path the compiler cannot replay: boards is a list, so the path does not say which item the entity is. Board does not implement Node with a node(id:) query field, and the config names no field for it. Add one to tactiql.config.ts, refetch: { Board: 'board' } (a Query field that returns Board and takes its key fields as arguments), or give the call one, { refetchFrom: (query) => query.board({ name: board.name }) }.",
          "src/derived/derived.tsx:5:16 TACTIQL1165 Later pages of this list are read from Board again, and derivedErrors_MaybeBoardQuery reaches it by a path the compiler cannot replay: the Board at board(name: $name) is read under @include or @skip, so the request may not have read it. Board does not implement Node with a node(id:) query field, and the config names no field for it. Add one to tactiql.config.ts, refetch: { Board: 'board' } (a Query field that returns Board and takes its key fields as arguments), or give the call one, { refetchFrom: (query) => query.board({ name: board.name }) }.",
          "src/derived/derived.tsx:5:16 TACTIQL1165 Later pages of this list are read from Board again, and derivedErrors_NodeBoardQuery reaches it by a path the compiler cannot replay: node.board is read under a type condition (... on User) before the entity. Board does not implement Node with a node(id:) query field, and the config names no field for it. Add one to tactiql.config.ts, refetch: { Board: 'board' } (a Query field that returns Board and takes its key fields as arguments), or give the call one, { refetchFrom: (query) => query.board({ name: board.name }) }.",
        ]
      `);
      // The parent's query is named where it is.
      expect(diagnostics[0]!.related?.map((related) => `${relative(root, related.file)}:${related.line} ${related.message}`)).toMatchInlineSnapshot(`
        [
          "src/derived/derivedErrors.tsx:6 derivedErrors_ListedBoardsQuery reaches the Board by boards",
        ]
      `);
    });

    it('compiles insert: { into: feed } of a nested feed as of any feed', () => {
      const { code, diagnostics } = compiler.transform(file('pages/nestedInsert.tsx'))!;
      expect(diagnostics).toEqual([]);
      expect(code).toContain('insert: { into: { feed: feed, type: "Todo", edge: "TodoEdge" }');
    });

    it('compiles remove: { from: feed, value } of a nested and a root feed as insert.into is, and a const that holds a list read from query data', () => {
      const { code, diagnostics, operations } = compiler.transform(file('executors/removeFrom.tsx'))!;
      expect(diagnostics).toEqual([]);
      // A const that holds a root list read from query data is followed to its read, as insert.into's is.
      const local = compiler.transform(file('executors/removeFromErrors.tsx'))!;
      expect(local.diagnostics).toEqual([]);
      expect(local.code).toMatch(/remove: \{ from: \{ parent: null, key: "todos_\w+", type: "Todo", args: \{"limit":10\} \}, value: todos\[index\]! \}/);
      expect(code!.match(/remove: \{ from: \{ feed: feed, type: "Todo", edge: "TodoEdge" \}/g)).toHaveLength(2);
      // The key fields of what is removed are selected where it is read.
      for (const name of ['removeFrom_UserTodosRemove_feedPagesQuery', 'removeFrom_RootTodosRemove_feedPagesQuery']) {
        const document = operations.find((operation) => operation.name === name)?.document ?? '';
        expect(document).toMatch(/node \{[^}]*\bid\b/);
      }
    });

    it("reads a type again through the config's refetch field", async () => {
      const configured = await Compiler.create(resolveConfig({ root, schema: 'schema.graphql', backend, keyFields: false, refetch: { Board: 'board' } }));
      try {
        const result = configured.transform(file('pages/nestedErrors.tsx'))!;
        expect(result.diagnostics.filter((diagnostic) => diagnostic.line === 9)).toEqual([]);
        const pages = result.operations.find((operation) => operation.name === 'nestedErrors_NoPath_feedPagesQuery')!;
        expect(pages.document).toMatchInlineSnapshot(`
          "query nestedErrors_NoPath_feedPagesQuery($name: String!, $after: String) {
            board_023fdf6d: board(name: $name) {
              __typename
              name
              todoPages_2e050dfb: todoPages(after: $after, first: 10) {
                __typename
                pageInfo {
                  __typename
                  endCursor
                }
              }
            }
          }
          "
        `);
        expect(pages.feed).toEqual({ type: 'Board', via: 'config:board', parent: 'nestedErrors_NoPath_board' });
      } finally {
        configured.close();
      }
    });

    it("rejects a config refetch field that does not fit the schema", async () => {
      await expect(Compiler.create(resolveConfig({ root, schema: 'schema.graphql', backend, refetch: { Board: 'boards' } }))).rejects.toThrowErrorMatchingInlineSnapshot(`[Error: tactiql: TACTIQL1171 the config's refetch does not fit the schema. refetch: { Board: 'boards' }: Query.boards returns a list, [Board!]!, not one Board. Each entry names a Query field that returns the type and takes its key fields as arguments.]`);
    });
  });

  describe('query definitions', () => {
    const operation = (name: string) => checkProject().operations.find((candidate) => candidate.name === name)!;

    it('builds a definition operation from what its readers read, anywhere in the project', () => {
      // TodoPage reads text and spreads Author; useTodo's caller reads tags; a script reads
      // done after api.fetch(); definitionErrors reads comments.
      expect(operation('queries_todoQuery').document).toMatchInlineSnapshot(`
        "query queries_todoQuery($id: ID!) {
          todo_ddac779b: todo(id: $id) {
            __typename
            comments {
              __typename
            }
            done
            tags
            text
            ...TodoPage_Author_todo
          }
        }

        fragment TodoPage_Author_todo on Todo {
          __typename
          author {
            __typename
            name
          }
        }
        "
      `);
      expect(operation('queries_viewerQuery').document).toMatchInlineSnapshot(`
        "query queries_viewerQuery {
          todos_63f06fd0: todos(limit: 3) {
            __typename
          }
          viewer {
            __typename
            name
          }
        }
        "
      `);
    });

    it('compiles a definition into plain data with a function computing its variables', () => {
      const { code, diagnostics } = compiler.transform(file('definitions/queries.ts'))!;
      expect(diagnostics).toEqual([]);
      expect(code!.slice(code!.indexOf(' import ') + 1)).toMatchInlineSnapshot(`
        "import type { defineQuery, Status } from '../graphql';

        const PAGE = 10;

        /** One todo by id: its readers decide what is fetched. */
        export const todo = { artifact: $tactiql_queries_todoQuery, arity: 1, variables: ($tactiql_param: string) => [{ id: $tactiql_param }, $tactiql_param], read: (query, id: string) => query.todo_ddac779b };

        /** A filtered list, with a default argument. */
        export const todos = { artifact: $tactiql_queries_todosQuery, arity: 1, variables: ($tactiql_param: { status: Status | null; page?: number } = { status: null }) => { const { status: $tactiql_p_status, page: $tactiql_p_page = 0 } = $tactiql_param; return [{ status: $tactiql_p_status, offset: $tactiql_p_page * PAGE }, { status: $tactiql_p_status, page: $tactiql_p_page }]; }, read: (query, { status, page }) =>
          query.todos_0daaf967 };

        /** No argument. */
        export const viewer = { artifact: $tactiql_queries_viewerQuery, arity: 0, variables: () => [{}, undefined], read: (query) => ({ me: query.viewer, recent: query.todos_63f06fd0 }) };
        "
      `);
      // The call is gone: a definition is data, and running it is the runtime's.
      expect(code).not.toMatch(/defineQuery\(/);
    });

    it('computes the variables from the argument, with its default', async () => {
      const { code } = compiler.transform(file('definitions/queries.ts'))!;
      const source = stripTypeScriptTypes(code!.replace(/import \{[^}]*\} from '..\/graphql';/, ''), { mode: 'strip' });
      const module = await import(`data:text/javascript,${encodeURIComponent(source)}`);
      expect(module.todo.variables('a')).toEqual([{ id: 'a' }, 'a']);
      // The argument resolved, defaults applied, as the read takes it.
      expect(module.todos.variables(undefined)).toEqual([{ status: null, offset: 0 }, { status: null, page: 0 }]);
      expect(module.todos.variables({ status: 'OPEN', page: 2 })).toEqual([{ status: 'OPEN', offset: 20 }, { status: 'OPEN', page: 2 }]);
      expect(module.viewer.variables(undefined)).toEqual([{}, undefined]);
      expect([module.todo.arity, module.todos.arity, module.viewer.arity]).toEqual([1, 1, 0]);
    });

    it('evaluates a definition\'s defaults once per run, and hands an ad-hoc read the values its call captured', async () => {
      const { code, diagnostics } = compiler.transform(file('definitions/evaluated.ts'))!;
      expect(diagnostics).toEqual([]);
      expect(code).toContain('read: (query, { limit }) =>');
      expect(code).toContain('api.query($tactiql_evaluated_startQuery, () => [{ limit: limit }, { limit }], (query, { limit }) =>');
      const sent: unknown[] = [];
      (globalThis as { tactiqlConnect?: unknown }).tactiqlConnect = () => ({
        query: (_artifact: unknown, variables: () => [Record<string, unknown>, unknown], read: (data: unknown, captured: unknown) => unknown) => {
          const [values, captured] = variables();
          sent.push(values);
          // Answered later, after the code around the call changed what it captured.
          return () => read({ todos_10fafee0: Array.from({ length: values.limit as number }, () => ({})) }, captured);
        },
      });
      const source = stripTypeScriptTypes(
        // connect comes from the framework-free core in compiled code.
        code!.replace('import { connect } from "@tactiql/runtime";', 'const connect = (client) => globalThis.tactiqlConnect(client);'),
        { mode: 'strip' },
      );
      const module = await import(`data:text/javascript,${encodeURIComponent(source)}`);
      const [first, second, calls] = module.launch(undefined) as [() => unknown, () => unknown, number];
      expect([first(), second()]).toEqual([{ count: 1, limit: 1 }, { count: 2, limit: 2 }]);
      expect(sent).toEqual([{ limit: 1 }, { limit: 2 }]);
      // The default runs once, for the variables; the read gets the value they were computed from.
      const [variables, param] = module.counted.variables(undefined);
      expect(variables).toEqual({ limit: calls + 1 });
      expect(module.counted.read({ todos_10fafee0: [] }, param).limit).toBe(calls + 1);
      expect(module.launch(undefined)[2]).toBe(calls + 1);

      // An object it captures: the properties the callback reads, copied at the call.
      expect(code).toContain('() => [{ limit: settings.limit }, { settings: settings == null ? settings : { limit: settings.limit, nested: (settings.nested == null ? settings.nested : { size: settings.nested.size }) } }]');
      sent.length = 0;
      const [one, two] = module.launchObject(undefined, { limit: 1, nested: { size: 3 } }) as [() => unknown, () => unknown];
      expect([one(), two()]).toEqual([{ count: 1, limit: 1, size: 3 }, { count: 2, limit: 2, size: 4 }]);
      expect(sent).toEqual([{ limit: 1 }, { limit: 2 }]);
    });

    it('returns scalars through locals and destructured roots, and takes locals computed from the argument as the argument', async () => {
      const { code, diagnostics, operations } = compiler.transform(file('definitions/locals.ts'))!;
      expect(diagnostics).toEqual([]);
      expect(operations.map((operation) => operation.document.replace(/\s+/g, ' ').trim())).toMatchInlineSnapshot(`
        [
          "query locals_viewerNameQuery { viewer { __typename name } }",
          "query locals_rootNameQuery { viewer { __typename id } }",
          "query locals_guardedNameQuery($show: Boolean!) { viewer { __typename name @include(if: $show) } }",
          "query locals_aliasedQuery($limit: Int, $opts: Boolean!) { todos_10fafee0: todos(limit: $limit) @include(if: $opts) { __typename } }",
        ]
      `);
      const source = stripTypeScriptTypes(code!.replace(/import \{[^}]*\} from '..\/graphql';/, ''), { mode: 'strip' });
      const module = await import(`data:text/javascript,${encodeURIComponent(source)}`);
      expect(module.aliased.variables({ opts: { limit: 2 } })[0]).toEqual({ limit: 20, opts: true });
      expect(module.aliased.variables({})[0]).toEqual({ limit: 10, opts: false });
    });

    it('puts reads of tuple slots and conditional roots under their own root, and follows objects a definition makes around its data', () => {
      const { diagnostics } = compiler.transform(file('definitions/returned.ts'))!;
      expect(diagnostics).toEqual([]);
      const documents = ['definitions_returned_pairQuery', 'definitions_returned_eitherQuery', 'definitions_returned_rowsQuery'].map((name) => operation(name).document.replace(/\s+/g, ' ').trim());
      expect(documents).toMatchInlineSnapshot(`
        [
          "query definitions_returned_pairQuery { todos_e398fa63: todos(limit: 1) { __typename ... on Todo { __typename text } } viewer { __typename ... on User { __typename name } } }",
          "query definitions_returned_eitherQuery($mine: Boolean!, $not_mine: Boolean!) { todo_58c353e4: todo(id: "1") @include(if: $mine) { __typename ... on Todo { __typename text } } viewer @include(if: $not_mine) { __typename ... on User { __typename name } } }",
          "query definitions_returned_rowsQuery { todos_63f06fd0: todos(limit: 3) { __typename author { __typename name } text } }",
        ]
      `);
    });

    it('runs definitions, ad-hoc queries, mutations and subscriptions on connect(client)', () => {
      const { code, diagnostics, operations } = compiler.transform(file('definitions/script.ts'))!;
      expect(diagnostics).toEqual([]);
      expect(code!.slice(code!.indexOf(' import ') + 1)).toMatchInlineSnapshot(`
        "import { connect } from "@tactiql/runtime"; import type { Client } from '../graphql';
        import { todo, viewer } from './queries';

        export async function main(client: Client) {
          const api = connect(client);
          await api.preload(todo, 'a');
          const one = await api.fetch(todo, 'a');
          const stop = api.watch(viewer, (state) => console.log(state.data?.me?.name, state.loading));
          stop();
          let after = 0;
          const texts: string[] = [];
          for (;;) {
            const page = await api.query($tactiql_script_main_pageQuery, () => [{ after: after }, { after }], (query, { after }) => query.todos_8d73e8f4.map((t) => t.text));
            texts.push(...page);
            if (page.length < 2) break;
            after += 2;
          }
          const added = await api.mutation($tactiql_script_main_addTodoMutation, "addTodo", undefined);
          for await (const event of api.subscription($tactiql_script_main_todoAddedSubscription, "todoAdded", undefined)) {
            console.log(event.text);
            break;
          }
          return [one?.done, texts, added.id];
        }
        "
      `);
      expect(operations.map((operation) => operation.document).join('\n')).toMatchInlineSnapshot(`
        "query script_main_pageQuery($after: Int) {
          todos_8d73e8f4: todos(limit: 2, offset: $after) {
            __typename
            text
          }
        }

        mutation script_main_addTodoMutation {
          addTodo(text: "x") {
            __typename
            id
          }
        }

        subscription script_main_todoAddedSubscription {
          todoAdded(authorId: "1") {
            __typename
            text
          }
        }
        "
      `);
    });

    it('names the definition in why for a read of startQuery(definition, arg)', () => {
      const lines = readFileSync(file('definitions/TodoPage.tsx'), 'utf8').split('\n');
      const line = lines.findIndex((text) => text.includes('data.text')) + 1;
      const result = why(compiler, file('definitions/TodoPage.tsx'), line, lines[line - 1]!.indexOf('data.text') + 6)!;
      expect(result.read?.text).toBe('data.text');
      expect(result.operations.map((inclusion) => [inclusion.operation.name, inclusion.path.join('.')])).toEqual([
        ['queries_todoQuery', 'todo_ddac779b.text'],
      ]);
      const owner = compiler.analyze(file('definitions/TodoPage.tsx'))!;
      expect(owner.ownerOf(owner.fragments.get('TodoPage_todo')!)).toEqual({ function: 'TodoPage', readsFrom: 'todo', definition: true });
    });

    it('accepts what startQuery(definition) returned in refetch(), also through a hook', () => {
      expect(compiler.transform(file('definitions/hook.tsx'))!.diagnostics).toEqual([]);
    });

    it('compiles errorsOf, isStale and refetch of a definition result against the call, whatever it returns', () => {
      const { code, diagnostics } = compiler.transform(file('definitions/scalar.tsx'))!;
      expect(diagnostics).toEqual([]);
      const body = code!.slice(code!.indexOf('export function ViewerName'));
      expect(body).toMatchInlineSnapshot(`
        "export function ViewerName() {
          const $tactiqlQuery_name = {}, name = startQuery(viewerName, { partial: true, keepPrevious: true }, undefined, $tactiqlQuery_name);
          return <button onClick={() => refetch($tactiqlQuery_name)}>{name} {errorsOf($tactiqlQuery_name).length} {String(isStale($tactiqlQuery_name))}</button>;
        }

        export function TodoText({ id }: { id: string }) {
          const $tactiqlQuery_text = {}, text = startQuery(todoText, id, undefined, $tactiqlQuery_text);
          return <button onClick={() => void refetch($tactiqlQuery_text)}>{text}</button>;
        }
        "
      `);
      // What a definition returning an object returned keeps working by its identity, through a hook too.
      expect(compiler.transform(file('definitions/hook.tsx'))!.code ?? '').not.toContain('$tactiqlQuery');
    });

    it('reports a parameter of another module typed any where the data is passed, with the annotation related, and a cast back from unknown as such', () => {
      const caller = compiler.transform(file('definitions/anyOtherModule.tsx'))!.diagnostics.filter((diagnostic) => diagnostic.severity === 'error');
      expect(caller.map((diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code}`)).toEqual(['8:23 TACTIQL1160']);
      expect(caller[0]!.message).toContain('passed to "todo" of describeAny, which is typed any');
      expect(caller[0]!.related?.map((related) => `${related.file.split('/src/')[1]}:${related.line}:${related.column} ${related.message}`))
        .toEqual(['definitions/anyHelpers.ts:4:35 "todo" typed any, which to type as Todo']);
      const helpers = compiler.transform(file('definitions/anyHelpers.ts'))!.diagnostics;
      expect(helpers.map((diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code}`)).toEqual(['10:10 TACTIQL1215', '19:25 TACTIQL1215']);
      expect(helpers[0]!.message).toContain('"todo" is typed unknown where it is declared, and cast to Todo here: that tells the type checker what it is, but fetches nothing');
      expect(helpers[1]!.message).toContain('narrowed back to its type here');
      expect(helpers[1]!.message).toContain('Type "todo" as Todo (or with the fields read here, Pick<Todo, ...>)');
    });

    it('reports a helper given a definition result that may not be an object, away from its call', () => {
      const { diagnostics } = compiler.transform(file('definitions/scalarErrors.tsx'))!;
      expect(diagnostics.map((diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code} ${diagnostic.message.slice(0, 40)}`)).toEqual([
        '11:36 TACTIQL1066 refetch() takes what startQuery() or sta',
        '18:36 TACTIQL1161 refetch() finds what it asks about by th',
        '18:66 TACTIQL1161 isStale() finds what it asks about by th',
      ]);
      expect(diagnostics[1]!.message).toContain('or make the definition return an object');
    });

    it('reports schema data typed any (an annotation, a cast, a parameter that gets it), and not a library function typed any', () => {
      const { diagnostics } = compiler.transform(file('definitions/anyErrors.tsx'))!;
      expect(diagnostics.map((diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.severity} ${diagnostic.code}`).sort()).toEqual([
        '10:15 error TACTIQL1160',
        '16:27 error TACTIQL1160',
        '20:18 error TACTIQL1160',
        '24:25 error TACTIQL1160',
        // JSON.stringify() reads every field: TACTIQL1351 (QA13 #10), where it was TACTIQL1096, a warning, as nothing else reads it.
        '36:45 error TACTIQL1351',
        '5:16 error TACTIQL1160',
      ]);
      const message = (line: number) => diagnostics.find((diagnostic) => diagnostic.line === line)!.message;
      expect(message(5)).toBe(
        '"todos" holds schema data (readonly Todo[]) typed any here, so the fields read from it cannot be followed back to the query ' +
          "and are not fetched. Remove the annotation, or type it as readonly Todo[] (import type { Todo } from '../graphql').",
      );
      expect(message(10)).toContain('"page" holds schema data (readonly Todo[]) typed any here');
      expect(message(16)).toContain('"todo" gets schema data (Todo) and is typed any here');
      expect(message(20)).toContain('"startQuery().viewer" is schema data (User | null) cast to any here');
      expect(message(24)).toContain('"todo" is schema data (Todo) passed to "todo" of describe, which is typed any');
      expect(message(24)).toContain('Type "todo" as Todo (import type { Todo } from \'../graphql\').');
      // Removing the annotation or the cast is the fix.
      const fixed = (line: number) => diagnostics.find((diagnostic) => diagnostic.line === line)!.fix!.edits[0]!;
      expect(fixed(5)).toMatchObject({ text: '' });
      expect(compiler.analyze(file('definitions/anyErrors.tsx'))!.sourceText.slice(fixed(5).start, fixed(5).end)).toBe(': any');
      expect(compiler.analyze(file('definitions/anyErrors.tsx'))!.sourceText.slice(fixed(20).start, fixed(20).end)).toBe(' as any');
    });

    it('reports a signal read in a definition, as an argument or a guard: signals are state, and a definition runs outside components', () => {
      const { diagnostics } = compiler.transform(file('definitions/signalReads.ts'))!;
      expect(diagnostics.map((diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code} ${diagnostic.message.slice(1, diagnostic.message.indexOf('" must'))}`)).toEqual([
        '10:68 TACTIQL1092 limit.value',
        '11:67 TACTIQL1092 doubled.peek()',
        '13:87 TACTIQL1092 limit.value * page',
        '12:48 TACTIQL1092 shown.value',
      ]);
      // Named after the signal, with the help of TACTIQL1092.
      expect(diagnostics[1]!.message).toContain('pass the value as the argument, (query, { doubled }) => ...');
      expect(diagnostics[2]!.message).toContain('and "limit.value" is neither');
      expect(diagnostics[2]!.message).toContain('(query, { limit }) => ...');
      expect(diagnostics.every((diagnostic) => diagnostic.help?.startsWith('Make the value the argument, and pass it where the definition runs'))).toBe(true);
    });

    it('reports what a definition, api.query() and api.watch() cannot compile', () => {
      const { diagnostics } = compiler.transform(file('definitions/definitionErrors.tsx'))!;
      expect(diagnostics.map((diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code}`).sort()).toMatchInlineSnapshot(`
        [
          "10:112 TACTIQL1092",
          "10:63 TACTIQL1093",
          "11:41 TACTIQL1064",
          "14:17 TACTIQL1090",
          "20:32 TACTIQL1095",
          "23:46 TACTIQL1005",
          "31:9 TACTIQL1097",
          "32:31 TACTIQL1098",
          "36:18 TACTIQL1099",
          "41:11 TACTIQL1120",
          "43:16 TACTIQL1120",
          "49:115 TACTIQL1093",
          "49:66 TACTIQL1093",
          "52:83 TACTIQL1093",
          "7:61 TACTIQL1092",
          "8:71 TACTIQL1092",
          "9:55 TACTIQL1091",
        ]
      `);
      const message = (code: string) => diagnostics.find((diagnostic) => diagnostic.code === code)!.message;
      expect(message('TACTIQL1092')).toMatchInlineSnapshot(`""status" must be known when the definition "fromLet" runs, from an argument and module constants alone, and "status" is neither. A definition runs outside components, so state, signals and stores are not there to read: pass the value as the argument, (query, { status }) => ..., and give it where the definition is run: startQuery(definition, { status }), api.preload(definition, { status }). Of calls, only the language's conversions of primitives (Number(x), text.trim())."`);
      expect(message('TACTIQL1095')).toMatchInlineSnapshot(`"api.fetch() runs a definition, and the compiler cannot tell which one "def" is, so what is read from its result would not be fetched. Pass a definition by its name, as it is declared or imported: export const todo = defineQuery(...), then api.fetch(todo, id)."`);
      // A method taken off connect(client): reported where it is taken; reads of what it returns stay quiet.
      expect(message('TACTIQL1120')).toMatchInlineSnapshot(`"Call watch() on what connect(client) returned, api.watch(...), instead of taking it off the object: the compiler finds what api.watch() runs at that call, and what is read from its result would not be fetched otherwise."`);
      // The same query defined twice: project-wide, so in check().
      // (Those of node(id) definitions: the test after this one.)
      const duplicates = checkProject().diagnostics.filter((diagnostic) => diagnostic.code === 'TACTIQL1094' &&
        // Each pair there is compared on purpose (see below).
        diagnostic.file !== file('definitions/nodeDefinitions.tsx') && diagnostic.file !== file('definitions/guardedObjects.tsx'));
      expect(duplicates.map((diagnostic) => `${diagnostic.file.split('/src/')[1]}:${diagnostic.line} ${diagnostic.message}`)).toMatchInlineSnapshot(`
        [
          "definitions/queries.ts:6 The definition "todo" asks the server for the same root fields, with the same arguments computed the same way from its argument, as "sameTodo": one query written twice, two requests and two cache entries. Keep "sameTodo": run it where "todo" runs (startQuery(sameTodo, arg), api.preload(sameTodo, arg)), compute what "todo" returns from its result there, and delete "todo".",
        ]
      `);
    });

    it('reads `viewer && { ... }` in a definition as the object, like `viewer ? { ... } : null` (no TACTIQL1016)', () => {
      const { diagnostics, operations } = compiler.transform(file('definitions/guardedObjects.tsx'))!;
      expect(diagnostics).toEqual([]);
      const [and, ternary, flag, flagTernary, moduleFlag] = operations.map((operation) => operation.document.replace(operation.name, 'Q'));
      expect(and).toBe(ternary);
      expect(and).toContain('avatar_8958ccf1: avatar(size: $size)');
      // With a flag first (`arg.on && viewer && { ... }`, review F15): the same as the ternary, and as without the flag.
      expect(flag).toBe(flagTernary);
      expect(moduleFlag).toBe(and);
    });

    it('takes two definitions of node(id) whose readers read different things, or of different types, as two queries (TACTIQL1094)', () => {
      const found = checkProject().diagnostics.filter((diagnostic) => diagnostic.file === file('definitions/nodeDefinitions.tsx'));
      // todoNode and userNode: a card of each type; userOnly: narrowed in the definition. sameNode reads what todoNode's readers read.
      expect(found.map((diagnostic) => `${diagnostic.line} ${diagnostic.code} ${diagnostic.message.split(' asks')[0]}`)).toEqual([
        '24 TACTIQL1094 The definition "sameNode"',
      ]);
      expect(found[0]!.message).toContain('as "todoNode"');
    });

    it('says, where a reader of a definition passes its own value on as a field argument, to make it part of the definition\'s argument', () => {
      const found = checkProject().diagnostics.filter((diagnostic) => diagnostic.file === file('definitions/readerArguments.tsx'));
      expect(found.map((diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code}`)).toEqual(['12:34 TACTIQL1012']);
      expect(found[0]!.message).toBe('"first" of readerArguments_Comments_todo is a field argument, so its value must be known when the query starts, but "first" is not: ' +
        'this data comes from the definition "todoQuery", whose query starts with its argument and nothing else, not with this component\'s props or state. ' +
        'Make "first" part of the argument ((query, { ..., first }) => ...), read the field with it in the definition, and pass it where the definition runs: ' +
        'startQuery(todoQuery, { ..., first: first }).');
    });

    it('takes an object whose type is the field\'s arguments as those arguments, one variable per member, and shows the call to write otherwise', () => {
      const { code, diagnostics, operations } = compiler.transform(file('definitions/argumentObjects.tsx'), undefined, { verify: true })!;
      expect(diagnostics).toEqual([]);
      const document = (part: string) => operations.find((operation) => operation.name.includes(part))!.document.split('\n')[0];
      expect(document('byId')).toBe('query definitions_argumentObjects_byIdQuery($id: ID!) {');
      expect(document('page')).toBe('query definitions_argumentObjects_pageQuery($first: Int!, $after: String) {');
      expect(document('someTodos')).toBe('query definitions_argumentObjects_someTodosQuery($limit: Int, $status: Status) {');
      // Each variable is read from the member where the query starts, and the check compares each member at the read.
      expect(code).toContain('variables: ($tactiql_param: { id: string }) => [{ id: $tactiql_param.id }, $tactiql_param]');
      expect(code).toContain('startQuery($tactiql_definitions_argumentObjects_RowsQuery, { limit: filter.limit, offset: filter.offset })');
      expect(code).toContain('["limit","limit","offset","offset"], filter)');
      // In a fragment, a member of a parameter is a fragment argument, bound where the caller passes the object.
      expect(operations.find((operation) => operation.name.includes('ListQuery'))!.document).toContain('comments_656db218: comments(first: 1)');
      const errors = compiler.transform(file('definitions/argumentObjectErrors.ts'))!.diagnostics;
      expect(errors.map((diagnostic) => `${diagnostic.line} ${diagnostic.code}`)).toEqual(['4 TACTIQL1003', '5 TACTIQL1003', '6 TACTIQL1003']);
      expect(errors[0]!.message).toBe('Arguments of "todo" must be an object literal, or a value whose type has only the arguments of "todo" as properties (id: ID!), ' +
        'the required ones not optional, so the compiler can see each argument. "args" is { id: string; locale: string; }. Write them out: query.todo({ id: args.id }).');
      expect(errors[1]!.message).toContain('"args" is { id?: string | undefined; }. Write them out: query.todo({ id: args.id }).');
      expect(errors[2]!.message).toContain('"args" is Record<string, string>.');
    });

    it('reports an operation started by a function the callback of api.query() calls, and a method taken off by a string key', async () => {
      const own = await Compiler.create(resolveConfig({ root, schema: 'schema.graphql', backend }));
      const path = file('definitions/bypasses.ts');
      const source = [
        "import { connect, type Client } from '../graphql';",
        "import { todo } from './queries';",
        '',
        '/** A function of the module that runs an operation, called from the function of api.query(). */',
        'export async function viaHelper(client: Client) {',
        '  const api = connect(client);',
        "  const load = () => api.fetch(todo, 'a');",
        '  function deeper() {',
        '    return load();',
        '  }',
        '  return api.query((query) => ({ name: query.viewer?.name, nested: load(), twice: deeper() }));',
        '}',
        '',
        '/** A helper that only defines a function running one, and one that runs nothing: both fine. */',
        'export async function harmless(client: Client) {',
        '  const api = connect(client);',
        "  const later = () => () => api.preload(todo, 'a');",
        "  const label = (name: string | undefined) => name ?? 'none';",
        '  return api.query((query) => ({ name: label(query.viewer?.name), later: typeof later() }));',
        '}',
        '',
        '/** A method taken off the object by a string key; called with one directly, it compiles. */',
        'export async function bracket(client: Client) {',
        '  const api = connect(client);',
        "  const fetch = api['fetch'];",
        "  const direct = await api['fetch'](todo, 'b');",
        "  return [(await fetch(todo, 'a'))?.text, direct?.text];",
        '}',
        '',
      ].join('\n');
      try {
        own.update({ created: [path], overlay: { [path]: source } });
        const { diagnostics } = own.transform(path)!;
        expect(diagnostics.map((diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code}`)).toEqual([
          '25:17 TACTIQL1120',
          '11:68 TACTIQL1093',
          '11:83 TACTIQL1093',
        ]);
        expect(diagnostics[1]!.message).toContain('load() cannot run inside the function of api.query(): it runs api.fetch(), which starts another operation');
      } finally {
        own.close();
      }
    });

    it('reports two definitions as one query only when combining them keeps what each fetches', async () => {
      const own = await Compiler.create(resolveConfig({ root, schema: 'schema.graphql', backend }));
      const head = "import { defineQuery, startQuery, type Todo } from '../graphql';\n";
      const sources: Record<string, string> = {
        // The same text, two module constants of other values.
        'twins/a.ts': head + 'const size = Math.max(1);\nexport const a = defineQuery((query) => query.todos({ limit: size }).length);\n',
        'twins/b.ts': head + 'const size = Math.max(2);\nexport const b = defineQuery((query) => query.todos({ limit: size }).length);\n',
        // Readers that spread one fragment with other arguments: one operation cannot hold both.
        'twins/readers.ts': head + 'function count(todo: Todo, first: number) {\n  return todo.comments({ first }).length;\n}\n' +
          'export const c = defineQuery((query) => query.todos());\nexport const d = defineQuery((query) => query.todos());\n' +
          'export const readC = () => count(startQuery(c)[0]!, 1);\nexport const readD = () => count(startQuery(d)[0]!, 3);\n',
        // One constant, read alike, and readers that agree: the same query.
        'twins/same.ts': head + 'const size = 2;\nexport const e = defineQuery((query) => query.todos({ limit: size }).length);\n' +
          'export const f = defineQuery((query) => query.todos({ limit: size }).length);\n',
        // One name in two files of one name (feature folders): each is named by its path from the project's root.
        'twins/inbox/load.ts': head.replace("'../", "'../../") + 'export const open = defineQuery((query) => query.todos({ limit: 3 }).map((todo) => todo.id));\n',
        'twins/archive/load.ts': head.replace("'../", "'../../") + 'export const open = defineQuery((query) => query.todos({ limit: 3 }).map((todo) => todo.id));\n',
      };
      const paths = Object.keys(sources).map((name) => file(name));
      try {
        own.update({ created: paths, overlay: Object.fromEntries(Object.entries(sources).map(([name, text]) => [file(name), text])) });
        const reported = own.check(paths).diagnostics
          .filter((diagnostic) => diagnostic.code === 'TACTIQL1094' && diagnostic.file.includes('/twins/'))
          .map((diagnostic) => `${diagnostic.file.split('/twins/')[1]}:${diagnostic.line} ${diagnostic.message.slice(0, diagnostic.message.indexOf(' asks'))}`);
        expect(reported).toEqual(['inbox/load.ts:2 The definition "open" of src/twins/inbox/load.ts', 'same.ts:4 The definition "f"']);
        const named = own.check(paths).diagnostics.find((diagnostic) => diagnostic.file.endsWith('/twins/inbox/load.ts'))!.message;
        expect(named).toContain('Keep "open" of src/twins/archive/load.ts: run it where "open" of src/twins/inbox/load.ts runs');
      } finally {
        own.close();
      }
    });

    it('warns when data whose fields nothing reads is logged, and refuses it handed whole to a function that reads every field', () => {
      const { diagnostics } = compiler.transform(file('definitions/serialize.ts'))!;
      // Logging data that is read anyway (read.map) stays quiet. Response.json() and JSON.stringify() read every field the
      // object has, whatever else reads it: TACTIQL1351 (QA13 #10), where they were TACTIQL1096 warnings.
      expect(diagnostics.map((diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.severity} ${diagnostic.code}`).sort()).toMatchInlineSnapshot(`
        [
          "11:24 error TACTIQL1351",
          "15:25 error TACTIQL1351",
          "19:15 warning TACTIQL1096",
          "7:15 warning TACTIQL1096",
        ]
      `);
      expect(diagnostics.find((diagnostic) => diagnostic.line === 11)!.message).toContain('Name the fields: Response.json({ todo: { <field>: one.<field> } }).');
      // A definition's data: other readers decide what is sent, so the message does not claim only keys are.
      expect(diagnostics.find((diagnostic) => diagnostic.line === 19)!.message).toMatchInlineSnapshot(`"Nothing here reads a field of "await connect(client).fetch(todo, 'z')", and code that serializes or copies it (console.log) reads none the compiler can see: what is sent depends on what the other readers of the definition "todo" read (only its key fields when none reads one). Send the fields you mean, { <field>: (await connect(client).fetch(todo, 'z')).<field> }, or pass it where it is typed with the fields it needs. Write each field you mean in place of <field>: the compiler cannot see which they are."`);
      expect(diagnostics.find((diagnostic) => diagnostic.line === 7)!.message).toMatchInlineSnapshot(`"Nothing is read from "all", so only its key fields are fetched: code that serializes or copies it (console.log) reads no field the compiler can see. Send the fields you mean, all.map((item) => ({ <field>: item.<field> })), or pass it where it is typed with the fields it needs. Write each field you mean in place of <field>: the compiler cannot see which they are."`);
    });

    it('sends the same document for every runner, and a reader that reads nothing new changes nothing', async () => {
      const own = await Compiler.create(resolveConfig({ root, schema: 'schema.graphql', backend, keyFields: false }));
      try {
        const todoQuery = () => own.check([file('definitions/queries.ts')]).operations.find((candidate) => candidate.name === 'queries_todoQuery')!;
        const before = todoQuery();
        const extra = file('definitions/extraReader.ts');
        own.update({
          created: [extra],
          overlay: {
            [extra]: "import { connect, type Client } from '../graphql';\nimport { todo } from './queries';\n" +
              "export async function title(client: Client) {\n  const api = connect(client);\n  await api.preload(todo, 'b');\n  return (await api.fetch(todo, 'b'))?.text;\n}\n",
          },
        });
        const after = todoQuery();
        expect(after.id).toBe(before.id);
        expect(after.document).toBe(before.document);
        own.update({ overlay: { [extra]: own.analyze(extra)!.sourceText.replace('?.text', "?.comments({ first: 2 }).length") } });
        const more = todoQuery();
        expect(more.id).not.toBe(before.id);
        expect(more.document).toContain('comments(first: 2)');
      } finally {
        own.close();
      }
    });
  });

  it('produces a persisted operation manifest for the project', () => {
    const { operations: all, manifest, unsent } = checkProject();
    // The manifest holds the text urql sends (see persisted-wire.test.ts in the runtime), which hashes to the id.
    // A nested feed read again by each parent's path is never sent (see derived routes): not among the operations,
    // each of which has a document; `unsent` names it with the pages operations of its routes, which are.
    expect(all.filter((operation) => operation.derived || !operation.document || !operation.id)).toEqual([]);
    expect(unsent.find((operation) => operation.name === 'derived_DerivedTodos_feedPagesQuery')?.sentBy)
      .toEqual(expect.arrayContaining(['derived_NamedBoard_DerivedTodos_feedPagesQuery']));
    // Board has no lookup and no parent of NoPath selects page one: never sent, by no route.
    expect(unsent.find((operation) => operation.name === 'nestedErrors_NoPath_feedPagesQuery')?.sentBy).toEqual([]);
    expect(Object.keys(manifest)).not.toContain('');
    for (const operation of all) {
      expect(manifest[operation.id]).toBe(operation.sent);
      expect(createHash('sha256').update(operation.sent).digest('hex')).toBe(operation.id);
    }
    // The fixtures under src/executors/, src/soundness/, src/cascade/, src/print/, src/signals/, src/flows/, src/ambient/, src/context/, src/named/, src/registry/, src/computed/, src/fields/ (fields.test.ts) and src/derived/ are covered by their own tests.
    const operations = all.filter((operation) => !/\/(executors|soundness|cascade|print|signals|flows|hoc|ambient|context|named|also|nothing|registry|computed|fields|derived)\//.test(operation.file));
    expect(operations.map((operation) => operation.name).sort()).toEqual([
      'ArgEdge_EdgeQuery',
      'ArgListQuery',
      'ArgList_ArgPageQuery',
      'ArgList_ArgRowsQuery',
      'ArgList_ArgSpreadQuery',
      'ArgList_ArgTwiceQuery',
      'Faces_HeaderQuery',
      'Faces_MixedQuery',
      'Faces_PagedQuery',
      'Faces_Paged_feedPagesQuery',
      'Faces_RowsQuery',
      'Faces_add_addTodoMutation',
      'Faces_clear_clearCompletedMutation',
      'Faces_remove_deleteTodoMutation',
      'Faces_rename_updateTodoMutation',
      'Feed_Board_donePagesQuery',
      'Feed_Board_openPagesQuery',
      'Feed_Discussed_feedPagesQuery',
      'Feed_Offsets_feedPagesQuery',
      'Feed_feedPagesQuery',
      'PickerQuery',
      'TodoListQuery',
      'abstract_describeNodeQuery',
      'abstract_searchLabelsQuery',
      'actionCallers_RemovableQuery',
      'actionErrors_InRefQuery',
      'actionErrors_InRef_deleteTodoMutation',
      'actionErrors_MemoizedQuery',
      'actionErrors_Memoized_deleteTodoMutation',
      'actionHooks_useRemoveTodo_deleteTodoMutation',
      'actionParams_Saves_updateTodoMutation',
      'actionParams_Toggles_updateTodoMutation',
      'actionParams_listQuery',
      'actions_AddButton_addTodoMutation',
      'actions_AddId_addTodoMutation',
      'aliasHooks_useListQuery',
      'aliasHooks_useMeQuery',
      'aliasHooks_useProfileQuery',
      'anyErrors_AnnotatedListQuery',
      'anyErrors_AnnotatedPage_pageQuery',
      'anyErrors_CallbackParameterQuery',
      'anyErrors_CastQuery',
      'anyErrors_ParameterQuery',
      'anyErrors_SerializedQuery',
      'anyOtherModule_OtherModuleQuery',
      'argBindingErrors_ComputedKeyQuery',
      'argBindingErrors_MutatedQuery',
      'argBindingErrors_OverflowQuery',
      'argBindingErrors_ReassignedQuery',
      'argBindingErrors_UnsureQuery',
      'argBindingErrors_WrappedQuery',
      'argBindings_ComputedKeysQuery',
      'argBindings_DottedKeysQuery',
      'argBindings_GuardWrappersQuery',
      'argBindings_HashClashQuery',
      'argBindings_OptionalQuery',
      'argBindings_ReadOrderQuery',
      'argBindings_ReassignedQuery',
      'argDefaults_EnclosingDefaultQuery',
      'argDefaults_GuardBothQuery',
      'argDefaults_GuardDefaultQuery',
      'argDefaults_GuardForwardQuery',
      'argDefaults_ValueDefaultQuery',
      'argEarlyExit_EarlyExitQuery',
      'argErrors_ConflictQuery',
      'argErrors_MissingSizeQuery',
      'argErrors_RowSizeQuery',
      'argErrors_SpreadAfterQuery',
      'argFanout_FanOutQuery',
      'argNative_ConstantQuery',
      'argNative_InsideQuery',
      'argNative_NestedQuery',
      'argNative_SameFieldQuery',
      'argNative_TwiceQuery',
      'argumentObjectErrors_extraQuery',
      'argumentObjectErrors_looseQuery',
      'argumentObjectErrors_optionalIdQuery',
      'basic_ComponentQuery',
      'bindingErrors_ChangingQuery',
      'bindingErrors_UnfollowedQuery',
      'bindings_ReboundQuery',
      'byId_ByIdQuery',
      'callbackErrors_CallbackErrorsQuery',
      'callbacks_ListQuery',
      'callbacks_wrapped_WrappedQuery',
      'calleeHooks_useAliasedQuery',
      'calleeHooks_useBracketQuery',
      'calleeHooks_useConstKeyQuery',
      'calleeHooks_useDestructuredQuery',
      'calleeHooks_useDirectQuery',
      'calleeHooks_useDottedQuery',
      'calleeHooks_useHeldBracketQuery',
      'calleeHooks_useHeldQuery',
      'calleeHooks_useTemplateKeyQuery',
      'chain_ChainQuery',
      'conditions_ConditionalQuery',
      'conditions_DeferredQuery',
      'definitionErrors_byHand_todoAddedSubscription',
      'definitionErrors_fromLetQuery',
      'definitionErrors_fromStoreQuery',
      'definitionErrors_localQuery',
      'definitionErrors_mutatesQuery',
      'definitionErrors_mutates_addTodoMutation',
      'definitionErrors_nestedOperationsQuery',
      'definitionErrors_nestedOperationsQuery2',
      'definitionErrors_nestedQuery',
      'definitionErrors_nestedQuery2',
      'definitionErrors_readsNothingQuery',
      'definitionErrors_sameTodoQuery',
      'definitionErrors_twoArgsQuery',
      'definitions_argumentObjects_ListQuery',
      'definitions_argumentObjects_RowsQuery',
      'definitions_argumentObjects_byIdQuery',
      'definitions_argumentObjects_pageQuery',
      'definitions_argumentObjects_someTodosQuery',
      'definitions_returned_eitherQuery',
      'definitions_returned_pairQuery',
      'definitions_returned_rowsQuery',
      'directive_viewerNameQuery',
      'errors_lateVariableQuery',
      'evaluated_countedQuery',
      'evaluated_startQuery',
      'evaluated_startQuery2',
      'executorErrors_addAndCount_addTodoMutation',
      'fragmentHook_useFragmentTodoQuery',
      'guardedObjects_withAndQuery',
      'guardedObjects_withFlagFirstQuery',
      'guardedObjects_withFlagTernaryQuery',
      'guardedObjects_withModuleFlagQuery',
      'guardedObjects_withTernaryQuery',
      'kinds_AddButton_addTodoMutation',
      'kinds_KindsQuery',
      'locals_aliasedQuery',
      'locals_guardedNameQuery',
      'locals_rootNameQuery',
      'locals_viewerNameQuery',
      'mutations_clear_clearCompletedMutation',
      'mutations_onSubmit_addTodoMutation',
      'mutations_rename_updateTodoMutation',
      'mutations_save_addTodoMutation',
      'narrowedReceivers_NarrowedReceiversQuery',
      'nearDuplicates_firstRowsQuery',
      'nearDuplicates_maybeOneRowQuery',
      'nearDuplicates_nextRowsQuery',
      'nearDuplicates_oneRowQuery',
      'nestedErrors_Computed_feedPagesQuery',
      'nestedErrors_Filtered_feedPagesQuery',
      'nestedErrors_Foreign_feedPagesQuery',
      'nestedErrors_Picked_feedPagesQuery',
      'nestedErrors_WrongType_feedPagesQuery',
      'nestedInsert_UserTodosAdd_feedPagesQuery',
      'nestedInsert_add_addTodoMutation',
      'nodeDefinitions_sameNodeQuery',
      'nodeDefinitions_todoNodeQuery',
      'nodeDefinitions_userNodeQuery',
      'nodeDefinitions_userOnlyQuery',
      'nullableSourceFixed_Feed_feedPagesQuery',
      'nullableSourceFixed_MaybeViewerQuery',
      'nullableSource_MaybeViewerQuery',
      'pagesErrors_AccumulatedQuery',
      'pagesErrors_DataParameter_feedPagesQuery',
      'pagesErrors_Escapes_feedPagesQuery',
      'pagesErrors_LocalInPage_feedPagesQuery',
      'pagesErrors_NothingRead_feedPagesQuery',
      'pagesErrors_PassesFeed_feedPagesQuery',
      'pagesErrors_RefetchDataQuery',
      'pagesErrors_StartsInside_feedPagesQuery',
      'pagesErrors_feedQuery',
      'pages_callers_RefreshableQuery',
      'pages_nested_AuthorsQuery',
      'pages_nested_BoardTodos_feedPagesQuery',
      'pages_nested_BoardsQuery',
      'pages_nested_MineQuery',
      'pages_nested_ProfileQuery',
      'pages_nested_RootTodosQuery',
      'pages_nested_RootTodos_feedPagesQuery',
      'pages_nested_UserTodos_feedPagesQuery',
      'pages_nested_useUserTodosPagesQuery',
      'pastedSweep_PastedGrouped_deleteTodoMutation',
      'policy_AlwaysQuery',
      'policy_EitherQuery',
      'policy_Feed_feedPagesQuery',
      'policy_NotPartialQuery',
      'policy_OfDataQuery',
      'policy_PartialQuery',
      'policy_SignedQuery',
      'policy_SpreadQuery',
      'policy_UndecidedQuery',
      'policy_loadViewerQuery',
      'policy_viewerNameQuery',
      'queries_todoQuery',
      'queries_todosQuery',
      'queries_viewerQuery',
      'readerArguments_todoQueryQuery',
      'renderProps_RenderPropsQuery',
      'returnErrors_NotGenericQuery',
      'returnErrors_OutOfSightQuery',
      'returns_AuthorNameQuery',
      'returns_DashboardQuery',
      'returns_RenderedQuery',
      'reviewErrors_AnyKeyQuery',
      'reviewErrors_BothRowsQuery',
      'reviewErrors_CollideQuery',
      'reviewErrors_LateGuardQuery',
      'review_ComputedKeysQuery',
      'review_DefaultsQuery',
      'review_EarlyExitQuery',
      'review_GuardedQuery',
      'review_ReassignedQuery',
      'review_WithChildrenQuery',
      'scalar_todoTextQuery',
      'scalar_viewerNameQuery',
      'script_main_addTodoMutation',
      'script_main_pageQuery',
      'script_main_todoAddedSubscription',
      'serialize_handler_allQuery',
      'serialize_handler_readQuery',
      'sharedErrors_profileQuery',
      'signalReads_byGuardQuery',
      'signalReads_byPeekQuery',
      'signalReads_byValueQuery',
      'signalReads_fromArgumentQuery',
      'signalReads_inExpressionQuery',
      'sinkErrors_DynamicQuery',
      'sinkErrors_HiddenQuery',
      'sinkErrors_NoBodyQuery',
      'sinkErrors_ShapesQuery',
      'sinks_CopiesQuery',
      'sinks_LooseQuery',
      'sinks_NestedQuery',
      'sinks_StructuralQuery',
      'sinks_WrappedQuery',
      'state_StoredQuery',
      'subscriptions_Feed_tickSubscription',
      'subscriptions_Feed_todoAddedSubscription',
      'subscriptions_Feed_todoAddedSubscription2',
      'subscriptions_Feed_todoAddedSubscription3',
      'transforms_nestedQuery',
      'transforms_nestedQuery2',
      'transforms_shapes_avatarQuery',
      'transforms_shapes_todoCountQuery',
      'useFeed_useTodoFeedPagesQuery',
      'useFeed_useTodoPages_feedPagesQuery',
      'useFeed_useViewerQuery',
      'useTodosQuery',
      'useTodos_useDashboardQuery',
      'useTodos_useViewerQuery',
      'variables_filteredQuery',
      'variables_namedQuery',
      'whyDestructured_DestructuredQuery',
    ]);
    const kinds = Object.groupBy(operations, (operation) => operation.kind);
    expect([kinds.query?.length, kinds.mutation?.length, kinds.subscription?.length]).toEqual([223, 21, 6]);
  });
});

describe('schema module', () => {
  const generate = (sdl: string) => generateSchemaModule(SchemaModel.fromSDL(sdl), { runtime: '@tactiql/runtime/react' });

  it('generates no executors for a query-only schema', () => {
    const code = generate('type Query { hello: String }');
    expect(code).not.toMatch(/Mutation|Subscription/);
    expect(code.split('\n').slice(2, 5).join('\n')).toMatchInlineSnapshot(`
      "import { defineQuery as $defineQuery, definePages as $definePages, connect as $connect } from "@tactiql/runtime";
      import { startQuery as $startQuery, useAction as $useAction, startPages as $startPages, refetch as $refetch, errorsOf as $errorsOf, isStale as $isStale, isRefreshing as $isRefreshing } from "@tactiql/runtime/react";
      import type { FetchOptions as $FetchOptions, WatchState as $WatchState, Watching as $Watching, Pages as $Pages, PreviousPages as $PreviousPages, PagesOptions as $PagesOptions, QueryErrorEntry as $QueryErrorEntry, QueryOptions as $QueryOptions, RefetchOptions as $RefetchOptions, Client as $Client } from "@tactiql/runtime/react";"
    `);
  });

  it('generates startPages and refetch next to startQuery', () => {
    const code = generate('type Query { hello: String }');
    expect(code.slice(code.indexOf('/**\n * Starts a query'))).toMatchInlineSnapshot(`
      "/**
       * Starts a query. Read fields off the returned object like plain data: the tactiql
       * compiler follows what you read and builds the GraphQL operation from it. Given a
       * definition and its argument, runs the definition and returns what its callback returns.
       * Given an object of the schema (\`startQuery(todo)\`), reads it again by its key in a request
       * of its own, sent when the component mounts: what is read from the result is asked there.
       */
      export const startQuery: {
        (options?: $QueryOptions & $ListOptions): Query;
        <R, P extends $Params>(definition: $QueryDefinition<R, P>, ...rest: $Rest<P, $QueryOptions>): R;
        <T extends { readonly __typename: string }>(object: T, options?: $QueryOptions): T;
      } = $startQuery as never;

      /** What \`startPages()\` returns: the pages loaded so far, and how to load the next one. */
      export type Pages<T> = $Pages<T>;

      /**
       * Reads one list page by page. \`page\` reads one page from its query, given the page
       * parameter (the first page gets the parameter's default); \`next\` returns the parameter
       * of the page after a page, or \`null\` or \`undefined\` when there is none. Write both inline.
       * Given schema data first (\`startPages(issue, (issue, after = null) => issue.comments({ first: 10, after }), next)\`),
       * the first page comes with the query that data comes from, and later pages are read through the entity's
       * key: \`node(id:)\`, the config's \`refetch\` field for its type, or \`refetchFrom\`. Given a definition of
       * \`definePages()\` and its argument, reads that list.
       */
      export const startPages: {
        <R, P extends $Params>(definition: $PreviousPagesDefinition<R, P>, ...rest: $Rest<P, $PagesOptions>): $PreviousPages<R>;
        <R, P extends $Params>(definition: $PagesDefinition<R, P>, ...rest: $Rest<P, $PagesOptions>): Pages<R>;
        <F extends (query: Query) => unknown, T extends $Paging<F>>(page: F, next: T, options?: $PagesOptions): $ByDirection<T, Pages<ReturnType<F>>, $PreviousPages<ReturnType<F>>>;
        <S extends object, F extends (source: S) => unknown, T extends $Paging<F>>(source: S, page: F, next: T, options?: $PagesOptions & { refetchFrom?: (query: Query) => S | null | undefined }): $ByDirection<T, Pages<ReturnType<F>>, $PreviousPages<ReturnType<F>>>;
      } = $startPages as never;

      /**
       * Runs what \`startQuery()\` or \`startPages()\` returned again, keeping the data on screen
       * until the fresh data is in. Call it from an event handler or an effect.
       */
      export const refetch: (target: unknown, options?: $RefetchOptions) => globalThis.Promise<void> = $refetch as never;

      /**
       * The GraphQL errors of the result the data of a query (or the pages of a feed) came from, by field
       * names. Only for a query started with \`{ partial: true }\`: without it, a result with errors throws.
       */
      export const errorsOf: (target: unknown) => readonly $QueryErrorEntry[] = $errorsOf as never;

      /** Whether a query started with \`{ keepPrevious: true }\` shows the data of earlier arguments while new data loads. */
      export const isStale: (target: unknown) => boolean = $isStale as never;

      /**
       * Whether the network is being asked again for the arguments a query (or feed) shows, from the request
       * going out until its answer is in: after a mutation, \`refetch()\`, \`cache-and-network\`. Not for a poll,
       * a first load, \`loadMore()\`, nor while \`isStale\` shows data of earlier arguments.
       */
      export const isRefreshing: (target: unknown) => boolean = $isRefreshing as never;

      /** Runs definitions, ad-hoc queries, mutations and subscriptions on a urql client: \`connect(client)\`. */
      export interface $Api {
        readonly client: $Client;
        /**
         * Starts the definition's request unless the cache has it. Resolves when the result is
         * cached; rejects only when \`signal\` aborts. Call it from a loader or an event handler,
         * not while rendering.
         */
        preload<R, P extends $Params>(definition: $QueryDefinition<R, P> | $PagesDefinition<R, P>, ...rest: $Rest<P, Pick<$FetchOptions, 'signal'>>): globalThis.Promise<void>;
        /** Runs the definition (\`network-only\` unless \`requestPolicy\` says otherwise); rejects with \`CombinedError\` on any error, and with \`signal\`'s reason when it aborts. */
        fetch<R, P extends $Params>(definition: $QueryDefinition<R, P>, ...rest: $Rest<P, $FetchOptions>): globalThis.Promise<R>;
        /** An operation of its own, written inline: values it captures are variables, evaluated at the call. */
        query<R>(callback: (query: Query) => R, options?: $FetchOptions): globalThis.Promise<R>;
        /**
         * The pages of a feed definition, one request each (\`network-only\` unless \`requestPolicy\` says otherwise), as
         * \`for await (const page of api.pages(definition, arg))\` reads them. Stops after the last page or when the loop is
         * left; a failed page rejects with \`CombinedError\`, and \`signal\` aborting with its reason.
         */
        pages<R, P extends $Params>(definition: $PagesDefinition<R, P>, ...rest: $Rest<P, $FetchOptions>): globalThis.AsyncIterable<R>;
        /** Calls the listener with \`{ data, loading, error }\` as the definition's result changes; returns what stops it. */
        watch<R, P extends $Params>(definition: $QueryDefinition<R, P>, ...rest: $Listen<P, (state: $WatchState<R>) => void>): $Watching<P extends [] ? undefined : P[0]>;
        /** Applies a mutation result this client did not send (a server action returned it) to what is on screen. */
        accept(result: unknown, options?: { refetch?: readonly string[]; keyFields?: readonly string[]; keys?: Readonly<Record<string, readonly string[] | null>> }): void;
      }
      export type Api = $Api;

      /**
       * Binds definitions and operations to a urql client; the same client gives the same object.
       * Given options (\`connect({ url })\`), it makes the client: one \`<Hydrate>\` can send what it fetched from.
       */
      export const connect: (client: $Client | (typeof $connect extends (client: infer O) => unknown ? Exclude<O, $Client> : never)) => $Api = $connect as never;
      "
    `);
    // A schema type called `Pages` keeps its name.
    const clash = generate('type Query { pages: Pages } type Pages { count: Int }');
    expect(clash).not.toMatch(/export type Pages</);
    expect(clash).toMatch(/export type Pages = \{\n  readonly __typename: 'Pages';/);
    expect(clash).toMatch(/: \$ByDirection<T, \$Pages<ReturnType<F>>, \$PreviousPages<ReturnType<F>>>;/);
  });

  it('exports a type for each custom scalar the config types', () => {
    const code = generateSchemaModule(
      SchemaModel.fromSDL(`
        "A point on the map."
        scalar GeoPoint
        scalar DateTime
        scalar Date
        scalar Loose
        type Query { at: GeoPoint! when: DateTime day: Date loose: Loose id: ID }
      `),
      { runtime: '@tactiql/runtime/react', scalars: { GeoPoint: '{ readonly lat: number; readonly lng: number }', DateTime: 'string', Date: 'Date', ID: 'string' } },
    );
    expect(code).toContain('/** A point on the map. */\nexport type GeoPoint = { readonly lat: number; readonly lng: number };\n');
    expect(code).toContain('export type DateTime = string;\n');
    // Fields spell the type out, as before.
    expect(code).toContain('readonly when: string | null;');
    // An alias of itself would not compile; a scalar the config leaves out is typed unknown, without a name; built-in scalars keep none.
    expect(code).not.toMatch(/export type (Date|Loose|ID) =/);
  });

  it('generates definitions and connect without hooks for @tactiql/runtime', () => {
    const code = generateSchemaModule(
      SchemaModel.fromSDL('type Query { hello: String } type Mutation { touch: Int } type Subscription { tick: Int }'),
      { runtime: '@tactiql/runtime' },
    );
    expect(code.split('\n').slice(2, 4).join('\n')).toMatchInlineSnapshot(`
      "import { defineQuery as $defineQuery, definePages as $definePages, connect as $connect } from "@tactiql/runtime";
      import type { FetchOptions as $FetchOptions, WatchState as $WatchState, Watching as $Watching, Client as $Client, MutationOptions as $MutationOptions, EntityRef as $EntityRef, StreamOptions as $StreamOptions } from "@tactiql/runtime";"
    `);
    expect(code).toContain('export const defineQuery');
    expect(code).toContain('export const connect');
    expect(code).not.toMatch(/startQuery|startPages|startMutation|startSubscription|\brefetch\b(?!\?:)/);
    // The view-only exports need a component tree: none of them without a view library.
    expect(code).not.toMatch(/QueryBoundary|useAction|errorsOf|isStale|QueryOptions|PagesOptions/);
  });

  it('generates executors for mutation and subscription roots', () => {
    const code = generate(`
      type Query { hello: String }
      type Todo { id: ID! }
      type Mutation {
        "Adds a todo."
        addTodo(text: String!): Todo!
        clearCompleted: Int
        touch(id: ID): Todo
      }
      type Subscription {
        todoAdded(listId: ID!): Todo!
        tick: Int
        latest(listId: ID): [Todo!]
      }
    `);
    expect(code.split('\n').slice(2, 5).join('\n')).toMatchInlineSnapshot(`
      "import { defineQuery as $defineQuery, definePages as $definePages, connect as $connect } from "@tactiql/runtime";
      import { startQuery as $startQuery, useAction as $useAction, startPages as $startPages, refetch as $refetch, errorsOf as $errorsOf, isStale as $isStale, isRefreshing as $isRefreshing, startMutation as $startMutation, startSubscription as $startSubscription } from "@tactiql/runtime/react";
      import type { FetchOptions as $FetchOptions, WatchState as $WatchState, Watching as $Watching, Pages as $Pages, PreviousPages as $PreviousPages, PagesOptions as $PagesOptions, QueryErrorEntry as $QueryErrorEntry, QueryOptions as $QueryOptions, RefetchOptions as $RefetchOptions, Client as $Client, MutationOptions as $MutationOptions, EntityRef as $EntityRef, SubscriptionOptions as $SubscriptionOptions, StreamOptions as $StreamOptions } from "@tactiql/runtime/react";"
    `);
    expect(code.slice(code.indexOf('export interface $Mutation'))).toMatchInlineSnapshot(`
      "export interface $Mutation {
        /** Adds a todo. */
        addTodo(args: { text: string }, options?: $MutationOptions<$OptimisticTodo, $Typename, $Patch | readonly $Patch[], $Ref>): globalThis.Promise<Todo>;
        clearCompleted(options?: $MutationOptions<$OptimisticPatch | readonly $OptimisticPatch[], $Typename, $Patch | readonly $Patch[], $Ref>): globalThis.Promise<number | null>;
        touch(args?: { id?: string | null }, options?: $MutationOptions<$OptimisticTodo, $Typename, $Patch | readonly $Patch[], $Ref>): globalThis.Promise<Todo | null>;
      }

      /** What \`optimistic\` takes on a mutation that returns a scalar: objects that say their type. */
      type $OptimisticPatch = ($OptimisticTodo & { readonly __typename: 'Todo' });
      /** What \`patch\` takes on any mutation: objects that say their type, and the root's own values. */
      type $Patch = $OptimisticPatch | { readonly __typename: 'Query'; readonly hello?: string | null };
      /** What \`optimistic\` takes per object: its key fields, and the fields to show while the mutation runs. */
      type $OptimisticTodo = { readonly __typename?: 'Todo'; readonly id: string };

      /**
       * Returns the mutation executor. Call it while rendering and run mutations with it
       * later, e.g. in an event handler; every call site is one GraphQL mutation.
       */
      export const startMutation: () => $Mutation = $startMutation as never;

      /**
       * Subscribes while rendering: returns the latest event (\`undefined\` until the first one
       * arrives), or what a reducer folds the events into. Calls follow the rules of hooks.
       */
      export interface $Subscription {
        todoAdded<$R>(args: { listId: string }, reducer: (previous: $R | undefined, event: Todo) => $R, options?: $SubscriptionOptions<$Typename>): $R | undefined;
        todoAdded(args: { listId: string }, options?: $SubscriptionOptions<$Typename>): Todo | undefined;
        tick<$R>(reducer: (previous: $R | undefined, event: number | null) => $R, options?: $SubscriptionOptions<$Typename>): $R | undefined;
        tick(options?: $SubscriptionOptions<$Typename>): number | null | undefined;
        latest<$R>(args: { listId?: string | null } | undefined, reducer: (previous: $R | undefined, event: readonly Todo[] | null) => $R, options?: $SubscriptionOptions<$Typename>): $R | undefined;
        latest(args?: { listId?: string | null }, options?: $SubscriptionOptions<$Typename>): readonly Todo[] | null | undefined;
      }

      /** Returns the subscription executor; every call site is one GraphQL subscription. */
      export const startSubscription: () => $Subscription = $startSubscription as never;

      /**
       * Subscriptions of \`connect(client)\`: each call returns an async iterable of the events;
       * breaking out of \`for await\` unsubscribes. Every call site is one GraphQL subscription.
       */
      export interface $SubscriptionStream {
        todoAdded(args: { listId: string }, options?: $StreamOptions<$Typename>): AsyncIterable<Todo>;
        tick(options?: $StreamOptions<$Typename>): AsyncIterable<number | null>;
        latest(args?: { listId?: string | null }, options?: $StreamOptions<$Typename>): AsyncIterable<readonly Todo[] | null>;
      }
      "
    `);
  });

  it('types optimistic values per mutation: key fields required, the rest optional, scalar lists, a field with arguments as a value or a function of them, but no lists of objects with key fields', () => {
    const code = generateSchemaModule(
      SchemaModel.fromSDL(`
        type Query { hello: String }
        interface Node { id: ID! }
        type Todo implements Node { key: ID!, id: ID!, text: String!, tags: [String!]!, owner: User, comments(first: Int): [String!]!, related: [Todo!]! }
        type User implements Node { key: ID!, id: ID!, name: String }
        type Log { line: String! }
        type Mutation { toggle(id: ID!): Todo!, pin(id: ID!): Node, rename: [Todo!]!, log: Log, count: Int! }
      `),
      { runtime: '@tactiql/runtime/react', keyFields: ['key'] },
    );
    expect(code.slice(code.indexOf('export interface $Mutation'), code.indexOf('/**\n * Returns the mutation executor'))).toMatchInlineSnapshot(`
      "export interface $Mutation {
        toggle(args: { id: string }, options?: $MutationOptions<$OptimisticTodo, $Typename, $Patch | readonly $Patch[], $Ref>): globalThis.Promise<Todo>;
        pin(args: { id: string }, options?: $MutationOptions<$OptimisticNode, $Typename, $Patch | readonly $Patch[], $Ref>): globalThis.Promise<Node | null>;
        rename(options?: $MutationOptions<never, $Typename, $Patch | readonly $Patch[], $Ref>): globalThis.Promise<readonly Todo[]>;
        log(options?: $MutationOptions<never, $Typename, $Patch | readonly $Patch[], $Ref>): globalThis.Promise<Log | null>;
        count(options?: $MutationOptions<$OptimisticPatch | readonly $OptimisticPatch[], $Typename, $Patch | readonly $Patch[], $Ref>): globalThis.Promise<number>;
      }

      /** What \`optimistic\` takes on a mutation that returns a scalar: objects that say their type. */
      type $OptimisticPatch = ($OptimisticTodo & { readonly __typename: 'Todo' }) | ($OptimisticUser & { readonly __typename: 'User' });
      /** What \`patch\` takes on any mutation: objects that say their type, and the root's own values. */
      type $Patch = $OptimisticPatch | { readonly __typename: 'Query'; readonly hello?: string | null };
      /** What \`optimistic\` takes per object: its key fields, and the fields to show while the mutation runs. */
      type $OptimisticUser = { readonly __typename?: 'User'; readonly key: string; readonly id?: string; readonly name?: string | null };
      type $OptimisticTodo = { readonly __typename?: 'Todo'; readonly key: string; readonly id?: string; readonly text?: string; readonly tags?: readonly string[]; readonly owner?: $OptimisticUser | null; readonly comments?: readonly string[] | ((args: { first?: number | null }) => readonly string[]) };
      type $OptimisticNode = ($OptimisticTodo & { readonly __typename: 'Todo' }) | ($OptimisticUser & { readonly __typename: 'User' });

      "
    `);
  });

  it('types a non-null field whose arguments are all optional as its value and a method, and others as methods', () => {
    const code = generate(`
      type Query { country(code: ID!): Country }
      type Country { name(lang: String): String!, states(first: Int = 10): [State!]!, note(lang: String): String, flag(size: Int!): String! }
      type State { code: String! }
    `);
    expect(code).toContain('  readonly name: $Field<string, { lang?: string | null }>;');
    expect(code).toContain('  readonly states: $Field<readonly State[], { first?: number | null }>;');
    expect(code).toContain('  note(args?: { lang?: string | null }): string | null;');
    expect(code).toContain('  flag(args: { size: number }): string;');
    expect(code).toContain('type $Field<T, Args> = T & ((args?: Args) => T);');
  });

  it('names generated identifiers so that no schema type can shadow them', () => {
    const code = generate(`
      type Query { hello: String }
      enum R { RED }
      type Promise { id: ID! }
      type Mutation { promise: Promise! }
      type Subscription { stringEnum: R }
    `);
    expect(code).toContain('export type R = \'RED\';');
    expect(code).toContain('  promise(options?: $MutationOptions<$OptimisticPromise, $Typename, $Patch | readonly $Patch[], $Ref>): globalThis.Promise<Promise>;');
    expect(code).toContain(
      '  stringEnum<$R>(reducer: (previous: $R | undefined, event: R | null) => $R, options?: $SubscriptionOptions<$Typename>): $R | undefined;',
    );
  });
});
