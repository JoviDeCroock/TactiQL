/** A query from the fields a component reads: arguments, conditions (`@include`), narrowing, and reads no query is found for. Run by `compiler.test.ts`. */
import { beforeAll, expect, it } from 'vitest';
import { type Compiler } from '../../src/index.ts';
import { file, type Suite } from './suite.ts';

export function queries(suite: Suite): void {
  let compiler: Compiler;
  beforeAll(() => {
    compiler = suite.compiler;
  });
  const { documents } = suite;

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
    expect(declaration).toMatch(
      /^const \$tactiql_basic_ComponentQuery = \{"kind":"query","name":"basic_ComponentQuery","id":"[0-9a-f]{64}","document":"query basic_ComponentQuery .*","typenames":\["Todo"\],"open":\["\[Todo\]"\],"nullable":\{"todos_40b2a072":\{"__typename":0,"id":0\}\}\}; import \{ startQuery \} from '.\/graphql';$/,
    );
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
      name.startsWith('Always')
        ? 'text'
        : name.startsWith('Outer')
          ? 'text @include(if: $outer)'
          : 'text @include(if: $not_outer)';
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
      result.operations.map((operation) => [
        operation.name.replace(/^policy_/, ''),
        { skip: operation.skip, guards: operation.guards },
      ]),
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
    expect(
      result.diagnostics.map(
        (diagnostic) =>
          `${diagnostic.line}:${diagnostic.column} ${diagnostic.severity} ${diagnostic.code} ${diagnostic.message}`,
      ),
    ).toMatchInlineSnapshot(`
        [
          "67:10 warning TACTIQL1102 startQuery() is a hook, and "loadViewer" is neither a component (a capitalized name) nor a hook (a name that starts with use), and it is called outside of rendering (policy.tsx:70:33), where it fails at runtime with an invalid hook call. Rename it to useLoadViewer and call it while rendering; to load data outside of rendering, define the query with defineQuery() and run it with connect(client): api.fetch(definition, arg).",
          "36:10 warning TACTIQL1101 "isTokenValid()" cannot be decided when the query starts, so "viewer" is fetched regardless: policy_UndecidedQuery is sent even when it is false. Assign it to a const before startQuery() (const ok = isTokenValid();) and test that, so the query sends nothing when no root field is read.",
          "56:40 error TACTIQL1100 errorsOf() returns the errors of data shown in spite of them, and policy_NotPartialQuery is not started with { partial: true }: a result with errors throws to the error boundary, so there is never data with errors to ask about. Start it with startQuery({ partial: true }) to show partial data, or drop errorsOf() and handle the error in the boundary.",
          "62:33 error TACTIQL1066 isStale() takes what startQuery() or startPages() returned (or a hook returned of it), so that it knows which query's data it asks about, and "viewer as never" is something else: data read from a query, or data a component received. Pass the query itself, where it starts; a child component that needs to know takes it as a prop computed there.",
        ]
      `);
  });

  it('reads off the structure of a generic type of the project whether it holds data of its type argument', () => {
    // `Formatter<Todo>` takes a todo in `format` and holds none; `Getter<Todo>` returns one from `get()`.
    const generics = compiler.transform(file('registry/generics.ts'))!;
    // `holderText({ value: todo })`: the holder's fragment is spread on what it holds (was TACTIQL1007 "only named functions do").
    expect(generics.diagnostics).toEqual([]);
    expect(generics.operations.find((operation) => operation.name === 'generics_FormattedQuery')!.document).toContain(
      'text',
    );
    expect(generics.operations.find((operation) => operation.name === 'generics_HeldQuery')!.document).toContain(
      '...generics_holderText_holder',
    );
    // What a method of a generic interface returns is what the object was made with, not what the call passes (was: nothing fetched, no error).
    const got = compiler.transform(file('registry/genericsErrors.ts'))!;
    expect(got.diagnostics.map((diagnostic) => `${diagnostic.line} ${diagnostic.code}`)).toEqual(['10 TACTIQL1001']);
    expect(got.diagnostics[0]!.message).toContain(
      '"getter.get" is a method of a type of the project (get(): Row;), and the compiler does not follow which object\'s method runs to what it returns. Pass the data itself',
    );
    const formatters = compiler.transform(file('registry/formatters.tsx'))!;
    // A formatter a call makes is no data (was TACTIQL1001); one kept in state holds a function the compiler cannot see (was: nothing fetched, no error).
    expect(
      formatters.diagnostics.map((diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code}`),
    ).toEqual(['30:39 TACTIQL1055']);
    expect(formatters.diagnostics[0]!.message).toContain('Cannot see which function "formatter" puts in "format"');
    expect(formatters.operations.find((operation) => operation.name === 'formatters_CalledQuery')!.document).toContain(
      '...formatters_Show_todo',
    );
  });

  it('reports reads it cannot attribute to a query', () => {
    const { diagnostics } = compiler.transform(file('errors.ts'))!;
    expect(diagnostics.map((diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code}`)).toEqual([
      '7:10 TACTIQL1001',
      '13:24 TACTIQL1004',
      '17:33 TACTIQL1005',
    ]);
    expect(diagnostics[2]!.message).toContain(
      'Compute the value in the parent and pass the result as a prop of dynamicFragment.',
    );
  });

  it('picks up edited files', () => {
    const source = compiler.analyze(file('basic.ts'))!.sourceText;
    const edited = source.replace('x.id', 'x.text');
    expect(compiler.transform(file('basic.ts'), edited)!.operations[0]!.document).toContain('text');
    expect(compiler.transform(file('basic.ts'), source)!.operations[0]!.document).not.toContain('text');
  });
}
