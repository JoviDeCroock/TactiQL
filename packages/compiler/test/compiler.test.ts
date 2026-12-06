import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildSchema, executeSync, parse } from 'graphql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  Compiler,
  SchemaModel,
  generateSchemaModule,
  resolveConfig,
  type BackendName,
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
    expect(declaration).toMatch(/^const \$nogql_basic_ComponentQuery = \{"kind":"query","name":"basic_ComponentQuery","id":"[0-9a-f]{64}","document":"query basic_ComponentQuery .*","typenames":\["Todo"\]\}; import \{ startQuery \} from '.\/graphql';$/);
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
    expect(compiler.analyze(file('ArgBoth.tsx'))!.edits.map((edit) => edit.text)).toEqual(['comments_4b8075e8', '']);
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
      '7:54 NOGQL1011',
      '12:66 NOGQL1012',
      '18:72 NOGQL2005',
      '24:39 NOGQL1012',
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
          const todo = await mutation($nogql_mutations_onSubmit_addTodoMutation, "addTodo", { text: text.trim(), first: props.first });
          console.log(todo.id, todo.comments_115ad97c.length);
          return <TodoItem todo={todo} />;
        }

        return <form onSubmit={() => onSubmit('new')} />;
      }

      export function EditTodo({ mutation, input }: { mutation: $Mutation; input: { text: string } }) {
        const save = () => mutation($nogql_mutations_save_addTodoMutation, "addTodo", (($nogql) => ({ text: $nogql.text, done: $nogql.done }))(input)).then((todo) => todo.text);
        const rename = (id: string) => mutation($nogql_mutations_rename_updateTodoMutation, "updateTodo", { id: id, text: input.text });
        const clear = () => mutation($nogql_mutations_clear_clearCompletedMutation, "clearCompleted");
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
        const latest = subscription($nogql_subscriptions_Feed_todoAddedSubscription, "todoAdded", { authorId: props.authorId });
        const texts = subscription($nogql_subscriptions_Feed_todoAddedSubscription2, "todoAdded", { authorId: props.authorId }, (all: string[] = [], todo) => [...all, todo.text]);
        const todos = subscription($nogql_subscriptions_Feed_todoAddedSubscription3, "todoAdded", undefined, appendTodo);
        const ticks = subscription($nogql_subscriptions_Feed_tickSubscription, "tick", undefined, { pause: props.paused });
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
          "14:15 NOGQL1010: Call "mutation.addTodo" directly, like mutation.addTodo({ ... }): each call of a mutation or subscription field is compiled into its own operation, so the field cannot be stored, passed around or picked at runtime.",
          "8:28 NOGQL1009: "first" must be known when the mutation is sent, because fields read from the result of addTodo() are part of the same request. Use values declared before the addTodo() call, without calling functions. If the value comes from the result itself, read the field in a follow-up query.",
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
        "11:18 NOGQL1030: "props.field" does not name one mutation or subscription field. Call the field by name, like executor.field({ ... }), or index with a constant (const field = 'name'): every call site is compiled into one operation.",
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
          ...reducers_pick__
        }
      }

      fragment reducers_pick__ on Todo {
        __typename
      }

      subscription reducers_Closure_todoAddedSubscription {
        todoAdded {
          __typename
          ...reducers_pick_event
        }
      }

      fragment reducers_pick__ on Todo {
        __typename
      }

      fragment reducers_pick_event on Todo {
        __typename
        author {
          __typename
        }
        done
        ...reducers_pick__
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
        "8:37 NOGQL1031: Cannot see which function "props.fold ? keep : drop" is, so the fields its events and its result are read with are unknown. Pass the reducer as a function literal, or as the name of a function declared in your code.",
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
    expect(body('executors/effects.ts')).toContain('mutation($nogql_effects_Effects_addTodoMutation, "addTodo", { text: next() }),');
  });

  it('reports spread arguments to an executor call', () => {
    expect(messages('executors/spread.ts')).toMatchInlineSnapshot(`
      [
        "5:39 NOGQL1032: Pass the arguments of addTodo() one by one instead of spreading "...pair": addTodo(args, options), leaving out what you do not need, so the compiler can see the arguments object and the options.",
        "11:28 NOGQL1032: Pass the arguments of tick() one by one instead of spreading "...rest": tick(reducer, options), leaving out what you do not need, so the compiler can see the arguments object and the options.",
      ]
    `);
  });

  it('drops type arguments of an executor call, leaving a valid call', () => {
    expect(body('executors/typeArguments.ts')).toMatchInlineSnapshot(`
      "
      export function Texts() {
        const subscription = startSubscription();
        return subscription($nogql_typeArguments_Texts_todoAddedSubscription, "todoAdded", undefined, (all = [], todo) => [...all, todo.text]);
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
      const artifacts = compiler.transform(file(name))!.operations.map((operation) => `const $nogql_${operation.name} = '${operation.name}';`);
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
          mutation?.($nogql_optional_Optional_addTodoMutation, "addTodo", { text: next() }),
          mutation?.($nogql_optional_Optional_addTodoMutation2, "addTodo", { text: next() }),
          holder?.mutation?.($nogql_optional_Optional_clearCompletedMutation, "clearCompleted"),
          holder?.mutation!($nogql_optional_Optional_addTodoMutation3, "addTodo", { text: next() }),
        ];
      }

      export function Present(mutation: $Mutation, next: () => string) {
        return [mutation($nogql_optional_Present_addTodoMutation, "addTodo", { text: next() }), mutation($nogql_optional_Present_addTodoMutation2, "addTodo", { text: next() })];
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
          ...fragmentArgs_Comments_todo_99682446
        }
      }

      fragment fragmentArgs_Comments_todo_99682446 on Todo {
        __typename
        comments_115ad97c: comments(first: $count) {
          __typename
          body
        }
      }
      "
    `);
    expect(result.code).toContain('mutation($nogql_fragmentArgs_addAndShow_addTodoMutation, "addTodo", { count: props.count })');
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
        return mutation($nogql_passthrough_save_addTodoMutation, "addTodo", (($nogql) => ({ text: $nogql.text, done: $nogql.done }))(input));
      }

      export function saveAndCount(mutation: $Mutation, input: { text: string }, first: number) {
        return mutation($nogql_passthrough_saveAndCount_addTodoMutation, "addTodo", { ...(($nogql) => ({ text: $nogql.text, done: $nogql.done }))(input), first: first }).then((todo) => todo.comments_115ad97c.length);
      }

      export function follow(subscription: $Subscription, filter: { authorId?: string } | undefined) {
        return subscription($nogql_passthrough_follow_todoAddedSubscription, "todoAdded", (($nogql) => ({ authorId: $nogql?.authorId }))(filter));
      }

      export function maybeDone(mutation: $Mutation, text: string, done: boolean | undefined) {
        return mutation($nogql_passthrough_maybeDone_addTodoMutation, "addTodo", { text: text, done: done });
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
        return mutation($nogql_nested_twice_addTodoMutation, "addTodo", { text: (await mutation($nogql_nested_twice_addTodoMutation2, "addTodo", { text: text })).text });
      }

      export function fromQuery() {
        const mutation = startMutation();
        return mutation($nogql_nested_fromQuery_addTodoMutation, "addTodo", { text: startQuery($nogql_nested_fromQueryQuery).todos_e398fa63[0]?.text ?? '' });
      }

      export function Feed() {
        const subscription = startSubscription();
        return subscription($nogql_nested_Feed_todoAddedSubscription, "todoAdded", { authorId: startQuery($nogql_nested_FeedQuery).viewer?.id }, (_: string | undefined, todo) => todo.comments_f42f3e5c[0]?.body);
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
      expect(result.diagnostics.map((diagnostic) => diagnostic.code)).toEqual(['NOGQL1033']);
    } finally {
      analysis.rewrites = rewrites;
    }
  });

  it('inserts the operation after a directive that has no semicolon', () => {
    const { code } = compiler.transform(file('transforms/directive.ts'))!;
    const lines = code!.split('\n');
    expect(lines[0]).toMatch(/^'use client'; const \$nogql_directive_viewerNameQuery = \{.*\};$/);
    expect(lines[1]).toBe("import { startQuery } from '../graphql';");
  });

  it('keeps a leading pragma first, and rewrites parenthesized and optional element calls', () => {
    const { code } = compiler.transform(file('transforms/shapes.ts'))!;
    const lines = code!.split('\n');
    expect(lines[0]).toBe('/** @jsxImportSource preact */');
    expect(lines[1]).toMatch(/^const \$nogql_shapes_todoCountQuery = .*; import \{ startQuery \} from '..\/graphql';$/);
    expect(lines[3]).toMatch(/^export const todoCount = \(\) => \(startQuery\(\$nogql_shapes_todoCountQuery\)\.todos_[0-9a-f]+\)\.length;$/);
    expect(lines[5]).toMatch(/^export const avatar = \(\) => startQuery\(\$nogql_shapes_avatarQuery\)\.viewer\?\.\["avatar_[0-9a-f]+"\];$/);
  });

  it('reports a field call nested in arguments instead of failing to rewrite', () => {
    const result = compiler.transform(file('transforms/nested.ts'))!;
    expect(result.diagnostics.map((diagnostic) => diagnostic.code)).toEqual(['NOGQL1004']);
    expect(result.code).toBeUndefined();
  });

  it('refuses an output path that would overwrite the schema', () => {
    expect(() => resolveConfig({ root, schema: 'schema.graphql', output: 'schema.graphql' })).toThrow(/"output" must be/);
  });

  it('produces a persisted operation manifest for the project', () => {
    const { operations: all, manifest } = compiler.check();
    for (const operation of all) expect(manifest[operation.id]).toBe(operation.document);
    // The defect fixtures under src/executors/ are covered by their own tests.
    const operations = all.filter((operation) => !operation.file.includes('/executors/'));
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
      'directive_viewerNameQuery',
      'errors_lateVariableQuery',
      'executorErrors_addAndCount_addTodoMutation',
      'mutations_clear_clearCompletedMutation',
      'mutations_onSubmit_addTodoMutation',
      'mutations_rename_updateTodoMutation',
      'mutations_save_addTodoMutation',
      'nestedQuery',
      'nestedQuery2',
      'shapes_avatarQuery',
      'shapes_todoCountQuery',
      'subscriptions_Feed_tickSubscription',
      'subscriptions_Feed_todoAddedSubscription',
      'subscriptions_Feed_todoAddedSubscription2',
      'subscriptions_Feed_todoAddedSubscription3',
      'variables_filteredQuery',
    ]);
    const kinds = Object.groupBy(operations, (operation) => operation.kind);
    expect([kinds.query?.length, kinds.mutation?.length, kinds.subscription?.length]).toEqual([23, 5, 4]);
  });
});

describe('schema module', () => {
  const generate = (sdl: string) => generateSchemaModule(SchemaModel.fromSDL(sdl), { runtime: '@nogql/runtime/react' });

  it('generates no executors for a query-only schema', () => {
    const code = generate('type Query { hello: String }');
    expect(code).not.toMatch(/Mutation|Subscription|import type/);
    expect(code.split('\n')[2]).toBe('import { startQuery as $startQuery } from "@nogql/runtime/react";');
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
    expect(code.split('\n').slice(2, 4).join('\n')).toMatchInlineSnapshot(`
      "import { startQuery as $startQuery, startMutation as $startMutation, startSubscription as $startSubscription } from "@nogql/runtime/react";
      import type { MutationOptions as $MutationOptions, SubscriptionOptions as $SubscriptionOptions } from "@nogql/runtime/react";"
    `);
    expect(code.slice(code.indexOf('export interface $Mutation'))).toMatchInlineSnapshot(`
      "export interface $Mutation {
        /** Adds a todo. */
        addTodo(args: { text: string }, options?: $MutationOptions): globalThis.Promise<Todo>;
        clearCompleted(options?: $MutationOptions): globalThis.Promise<number | null>;
        touch(args?: { id?: string | null }, options?: $MutationOptions): globalThis.Promise<Todo | null>;
      }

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
        todoAdded<$R>(args: { listId: string }, reducer: (previous: $R | undefined, event: Todo) => $R, options?: $SubscriptionOptions): $R | undefined;
        todoAdded(args: { listId: string }, options?: $SubscriptionOptions): Todo | undefined;
        tick<$R>(reducer: (previous: $R | undefined, event: number | null) => $R, options?: $SubscriptionOptions): $R | undefined;
        tick(options?: $SubscriptionOptions): number | null | undefined;
        latest<$R>(args: { listId?: string | null } | undefined, reducer: (previous: $R | undefined, event: readonly Todo[] | null) => $R, options?: $SubscriptionOptions): $R | undefined;
        latest(args?: { listId?: string | null }, options?: $SubscriptionOptions): readonly Todo[] | null | undefined;
      }

      /** Returns the subscription executor; every call site is one GraphQL subscription. */
      export const startSubscription: () => $Subscription = $startSubscription as never;
      "
    `);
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
    expect(code).toContain('  promise(options?: $MutationOptions): globalThis.Promise<Promise>;');
    expect(code).toContain(
      '  stringEnum<$R>(reducer: (previous: $R | undefined, event: R | null) => $R, options?: $SubscriptionOptions): $R | undefined;',
    );
  });
});
