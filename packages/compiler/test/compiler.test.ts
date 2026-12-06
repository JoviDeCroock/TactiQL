import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildSchema, executeSync, parse } from 'graphql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Compiler, resolveConfig, type BackendName, type LinkedOperation } from '../src/index.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'app');
const file = (name: string) => join(root, 'src', name);

describe.each<BackendName>(['typescript', 'tsrs'])('compiler on %s', (backend) => {
  let compiler: Compiler;
  let native: Compiler;

  beforeAll(async () => {
    compiler = await Compiler.create(resolveConfig({ root, schema: 'schema.graphql', backend }));
    native = await Compiler.create(resolveConfig({ root, schema: 'schema.graphql', backend, fragmentArguments: 'native' }));
  });
  afterAll(() => {
    compiler.close();
    native.close();
  });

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
    expect(declaration).toMatch(/^const \$nogql_basic_ComponentQuery = \{"kind":"query","name":"basic_ComponentQuery","id":"[0-9a-f]{64}","document":"query basic_ComponentQuery .*"\}; import \{ startQuery \} from '.\/graphql';$/);
    expect(rest.join('\n')).toMatchInlineSnapshot(`
      "
      export const Component = () => {
        const x = startQuery($nogql_basic_ComponentQuery);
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
    expect(dependencies).toEqual([file('TodoItem.tsx')]);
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
            id
          }
          ... on Todo {
            text
          }
          ... on User {
            name
          }
        }
      }

      query abstract_searchLabelsQuery($text: String!) {
        search_1a8b33e9: search(text: $text) {
          __typename
          ... on Todo {
            text
          }
          ... on User {
            name
          }
        }
      }
      "
    `);
  });

  it('inlines constant arguments and hoists the rest into variables', () => {
    expect(documents('variables.ts')).toMatchInlineSnapshot(`
      "query variables_filteredQuery($done: Boolean, $authorIds: [ID!], $size: Int!) {
        todos {
          __typename
        }
        todos_a02f0fe8: todos(filter: {done: $done, authorIds: $authorIds}, limit: 5, status: DONE) {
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
      "
    `);
    const { code } = compiler.transform(file('variables.ts'))!;
    expect(code).toContain(
      'startQuery($nogql_variables_filteredQuery, { done: props.done, authorIds: props.authors, size: props.size })',
    );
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

  it('reports reads it cannot attribute to a query', () => {
    const { diagnostics } = compiler.transform(file('errors.ts'))!;
    expect(diagnostics.map((diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code}`)).toEqual([
      '7:10 NOGQL1001',
      '13:24 NOGQL1004',
      '17:33 NOGQL1005',
    ]);
    expect(diagnostics[2]!.message).toContain('Pass it in as a prop (a parameter of dynamicFragment)');
  });

  it('turns parameters of fragment functions into fragment arguments', () => {
    expect(documents('ArgList.tsx')).toMatchInlineSnapshot(`
      "query ArgListQuery($detailed: Boolean!) {
        todos_c05b16f7: todos(limit: 5) {
          __typename
          id
          ...ArgItem_todo_ae65e94f
        }
      }

      fragment ArgItem_todo_ae65e94f on Todo {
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
          ...ArgItem_todo_f358529a
        }
      }

      fragment ArgItem_todo_f358529a on Todo {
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

      query ArgList_ArgPageQuery($first: Int = 2, $expanded: Boolean!, $count: Int, $has_count: Boolean!) {
        todos_40b2a072: todos(limit: 10) {
          __typename
          id
          ...ArgBoth_todo_4c4b6615
          ...ArgProps_todo_9112f5af
          ...ArgSection_todos_2021c6fe
        }
      }

      fragment ArgBoth_todo_4c4b6615 on Todo {
        __typename
        comments_4b8075e8: comments(first: $count) @include(if: $has_count) {
          __typename
        }
      }

      fragment ArgItem_todo_7e27f486 on Todo {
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

      fragment ArgProps_todo_9112f5af on Todo {
        __typename
        author @include(if: $expanded) {
          __typename
          avatar_8958ccf1: avatar(size: 32)
        }
      }

      fragment ArgSection_todos_2021c6fe on Todo {
        __typename
        id
        ...ArgItem_todo_7e27f486
      }

      query ArgList_ArgSpreadQuery {
        todo_58c353e4: todo(id: "1") {
          __typename
          ...ArgItem_todo_d8b16860
        }
      }

      fragment ArgItem_todo_d8b16860 on Todo {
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
          ...ArgItem_todo_12fc9c8c
          ...ArgItem_todo_f358529a
        }
      }

      fragment ArgItem_todo_12fc9c8c on Todo {
        __typename
        comments_6f3bf6b4: comments(first: 3) {
          __typename
          body
        }
        done
        text
      }

      fragment ArgItem_todo_f358529a on Todo {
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
      "
    `);
    const { code } = compiler.transform(file('ArgList.tsx'))!;
    expect(code).toContain('startQuery($nogql_ArgListQuery, { detailed: !!(props.detailed) })');
    expect(code).toContain(
      'startQuery($nogql_ArgList_ArgPageQuery, { first: props.first, expanded: !!(props.expanded), count: props.count, has_count: !!(props.count) })',
    );
    // The child module compiles against the unsubstituted arguments: the alias is the
    // same whatever the callers pass.
    expect(compiler.transform(file('ArgItem.tsx'))!.code).toContain('todo.comments_6f3bf6b4.map(');
    expect(compiler.analyze(file('ArgBoth.tsx'))!.edits.map((edit) => edit.text)).toEqual(['comments_4b8075e8']);
  });

  it('widens guards that do not hold what the caller passed', () => {
    expect(documents('ArgEdge.tsx')).toMatchInlineSnapshot(`
      "query ArgEdge_EdgeQuery($expanded: Boolean!) {
        todo_8d3818bc: todo(id: "3") {
          __typename
          ...ArgEdge_Flipped_todo
          ...ArgEdge_Pair_todo_2ef7cf02
          ...ArgEdge_Whole_todo_7742b8c9
        }
      }

      fragment ArgEdge_Flag_todo_965de1fe on Todo {
        __typename
      }

      fragment ArgEdge_Flag_todo_f8569208 on Todo {
        __typename
        done @include(if: $expanded)
      }

      fragment ArgEdge_Flipped_todo on Todo {
        __typename
        text
      }

      fragment ArgEdge_Pair_todo_2ef7cf02 on Todo {
        __typename
        ...ArgEdge_Flag_todo_965de1fe
        ...ArgEdge_Flag_todo_f8569208
      }

      fragment ArgEdge_Whole_todo_7742b8c9 on Todo {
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
      '7:54 NOGQL1009',
      '12:66 NOGQL1010',
      '18:72 NOGQL2005',
      '24:39 NOGQL1010',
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
      "query ArgList_ArgPageQuery($first: Int = 2, $expanded: Boolean!, $count: Int, $has_count: Boolean!) {
        todos_40b2a072: todos(limit: 10) {
          __typename
          id
          ...ArgBoth_todo(limit: $count, has_limit: $has_count)
          ...ArgProps_todo(size: 32, withAvatar: $expanded)
          ...ArgSection_todos(first: $first, expanded: $expanded)
        }
      }

      fragment ArgBoth_todo($limit: Int, $has_limit: Boolean! = false) on Todo {
        __typename
        comments_4b8075e8: comments(first: $limit) @include(if: $has_limit) {
          __typename
        }
      }

      fragment ArgItem_todo($comments: Int = 3, $showAuthor: Boolean! = false, $not_compact: Boolean! = true) on Todo {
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

      fragment ArgSection_todos($first: Int = 2, $expanded: Boolean! = false) on Todo {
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
    expect(spread.persistedDocument).toContain('...ArgItem_todo(comments: 4, showAuthor: true, not_compact: true)');
    // GraphQL rejects one fragment spread twice with different arguments: guards widen.
    const twice = operations.find((operation) => operation.name === 'ArgList_ArgTwiceQuery')!;
    expect(twice.diagnostics).toEqual([]);
    expect(twice.persistedDocument).toContain('    ...ArgItem_todo(showAuthor: true)\n  }');
    expect(native.check().manifest[page.id]).toBe(page.persistedDocument);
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

  it('picks up edited files', () => {
    const source = compiler.analyze(file('basic.ts'))!.sourceText;
    const edited = source.replace('x.id', 'x.text');
    expect(compiler.transform(file('basic.ts'), edited)!.operations[0]!.document).toContain('text');
    expect(compiler.transform(file('basic.ts'), source)!.operations[0]!.document).not.toContain('text');
  });

  it('produces a persisted operation manifest for the project', () => {
    const { operations, manifest } = compiler.check();
    expect(operations.map((operation) => operation.name).sort()).toEqual([
      'ArgEdge_EdgeQuery',
      'ArgListQuery',
      'ArgList_ArgPageQuery',
      'ArgList_ArgRowsQuery',
      'ArgList_ArgSpreadQuery',
      'ArgList_ArgTwiceQuery',
      'TodoListQuery',
      'abstract_describeNodeQuery',
      'abstract_searchLabelsQuery',
      'argErrors_ConflictQuery',
      'argErrors_MissingSizeQuery',
      'argErrors_RowSizeQuery',
      'argErrors_SpreadAfterQuery',
      'basic_ComponentQuery',
      'conditions_ConditionalQuery',
      'conditions_DeferredQuery',
      'errors_lateVariableQuery',
      'variables_filteredQuery',
    ]);
    for (const operation of operations) expect(manifest[operation.id]).toBe(operation.document);
  });
});
