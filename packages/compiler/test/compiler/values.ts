/** The values data is followed through: assignments, copies, structural types, and state that is not followed. Run by `compiler.test.ts`. */
import { beforeAll, expect, it } from 'vitest';
import { manifestText, why, type Compiler, type LinkedOperation } from '../../src/index.ts';
import { file, type Suite } from './suite.ts';

export function values(suite: Suite): void {
  let compiler: Compiler;
  beforeAll(() => {
    compiler = suite.compiler;
  });
  const { documents } = suite;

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
    expect(collision).toContain(
      'todos(limit: 67493) and todos(limit: 48275) get the same response key "todos_02babecf"',
    );
    expect(key).toContain('the key "props.key as any" is not a string literal');
    expect(guard).toContain('"p.opts.limit" is only safe to evaluate when "ready && p.opts" holds');
    // a/Row.ts and b/Row.ts used to both make Row_t (TACTIQL2001); their directories now name them.
    const both = operations.find((operation) => operation.name === 'reviewErrors_BothRowsQuery')!;
    expect(both.fragments.map((fragment) => fragment.name).sort()).toEqual(['a_Row_t', 'b_Row_t']);
  });

  it('names the two files of operations that share a name from the root, when the manifest is asked with one', () => {
    const operation = (file: string, id: string) =>
      ({ name: 'Same', file, id, persistedDocument: 'query Same { a }' }) as unknown as LinkedOperation;
    expect(() => manifestText([operation('/app/src/a.ts', '1'), operation('/app/src/b.ts', '2')], '/app')).toThrow(
      'two operations are named "Same" (src/a.ts and src/b.ts)',
    );
  });

  it('explains a destructured read of a structurally typed value by where it is selected', () => {
    const at = (line: number, column: number) => {
      const result = why(compiler, file('whyDestructured.tsx'), line, column)!;
      return [
        result.kind,
        result.read?.field,
        result.selectedAt.map((site) => `${site.line}:${site.column} ${site.on}.${site.field}`),
      ];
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
    expect(
      diagnostics.map(
        (diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code}: ${diagnostic.message}`,
      ),
    ).toMatchInlineSnapshot(`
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

  it('does not trace values kept across renders, and says how to keep a selection instead', () => {
    const { diagnostics } = compiler.transform(file('state.tsx'))!;
    expect(diagnostics.map((diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code}`)).toEqual([
      // At the handoff, with where it is read as related.
      '11:44 TACTIQL1001',
      '16:27 TACTIQL1001',
      // A context made with createContext() at module level is followed (see context/): its reads go to its providers.
      '16:66 TACTIQL1001',
    ]);
    expect(diagnostics[0]!.message).toMatchInlineSnapshot(
      `""selected" keeps a Todo across renders (useState), and "setSelected" is handed on at state.tsx:16:98 (\`setSelected\`), where what it sets is out of sight. State is followed when this component is the only place it is set, with data of a query it starts or of its props; then a read of "selected" is fetched like a read of that data. Set it only here, or keep the id instead (setSelected(todo.id)) and look the todo up in the query's current data: todos.find((todo) => todo.id === selectedId). It is read or set in 1 other place (listed as related), which this fixes too."`,
    );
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
}
