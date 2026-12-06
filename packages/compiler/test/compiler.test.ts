import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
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

      mutation mutations_save_addTodoMutation($text: String!, $done: Boolean) {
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
        const save = () => mutation($nogql_mutations_save_addTodoMutation, "addTodo", input).then((todo) => todo.text);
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
          done
          ...subscriptions_appendTodo_all
          ...subscriptions_appendTodo_todo
        }
      }

      fragment subscriptions_appendTodo_all on Todo {
        __typename
      }

      fragment subscriptions_appendTodo_todo on Todo {
        __typename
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

  it('reports colliding fragment names and response keys, unknown keys and guards it cannot hoist', () => {
    const { diagnostics } = compiler.transform(file('reviewErrors.tsx'))!;
    expect(diagnostics.map((diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code}`)).toEqual([
      '13:45 NOGQL1014',
      '19:10 NOGQL1013',
      '25:45 NOGQL1015',
      '8:28 NOGQL2001',
    ]);
    const [collision, key, guard, name] = diagnostics.map((diagnostic) => diagnostic.message);
    expect(collision).toContain('todos(limit: 67493) and todos(limit: 48275) get the same response key "todos_02babecf"');
    expect(key).toContain('the key "props.key as any" is not a string literal');
    expect(guard).toContain('"p.opts.limit" is only safe to evaluate when "ready && p.opts" holds');
    expect(name).toContain('Two different fragments are named "Row_t"');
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
          "9:18 NOGQL1007: Cannot see what reads the Todo data passed as "todo": "save" is declared without a body the compiler can see. Pass it to a component or function defined in this project, or type the parameter as only the fields it needs.",
          "16:19 NOGQL1007: Cannot see what reads the Todo data passed as "todo": "C" is a value of a function type, so the compiler cannot see which function runs. Pass it to a component or function defined in this project, or type the parameter as only the fields it needs.",
          "22:24 NOGQL1007: Cannot see what "props.extra" passes as "todo" here, so the fields read from it cannot be added to the query. Pass "todo" explicitly after the spread.",
          "39:27 NOGQL1016: "todo" is passed where "comments" is read as a plain property, but comments takes arguments. Call comments({ ... }) here and pass the result instead.",
          "39:42 NOGQL1017: The type "todo" is passed as nests deeper than the compiler follows (it may be recursive). Pass it to a function or component that takes the schema type itself (it gets a fragment), or use a type that stops nesting.",
          "38:17 NOGQL1007: Cannot see what reads the Todo data assigned here: "holder.todo" is a property, and reads of a property cannot be followed back to what is assigned to it. Keep the id instead (in state, a ref or a store) and look the object up in the current query data, e.g. todos.find((todo) => todo.id === selectedId), which the compiler can follow.",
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
      '9:10 NOGQL1001',
      '21:21 NOGQL1004',
      '21:55 NOGQL1004',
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
          ...helpers_useData_todos
        }
        viewer {
          __typename
          name
          ...helpers_useData_viewer
        }
      }

      fragment helpers_useData_todos on Todo {
        __typename
      }

      fragment helpers_useData_viewer on User {
        __typename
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
          "22:23 NOGQL1018: Cannot tell which query the data in "todo" comes from: "forEachTodo" declares "todo" as Todo, so it may call this function with such data from anywhere. Make "forEachTodo" generic in it (<T>(items: T[], render: (item: T) => ...)) so it can only pass on data given to it here, or pass a component instead.",
          "26:22 NOGQL1018: Cannot tell which query the data in "todo" comes from: nothing passed to "Lone" alongside this function carries that data. Pass the data to the same call.",
          "46:14 NOGQL1001: Cannot tell where "picked" comes from: the code of "props.pick" is out of sight (a function-typed value, say), so it may return data from anywhere. Schema data has to be read from startQuery() or from a parameter of the function it is used in, so the compiler knows which query to add the fields to.",
          "46:41 NOGQL1001: Cannot tell where "limited(todos[0], props.first)[0]" comes from: "limited" returns a field read with arguments that depend on its parameters. Schema data has to be read from startQuery() or from a parameter of the function it is used in, so the compiler knows which query to add the fields to.",
          "12:54 NOGQL1007: Cannot see what reads the Todo data passed as "todo": "props.render" is a value of a function type, so the compiler cannot see which function runs. Pass it to a component or function defined in this project, or type the parameter as only the fields it needs.",
          "25:36 NOGQL1018: Cannot tell which query the data in "todo" comes from: "Rows" declares "todo" as Todo, so it may call this function with such data from anywhere. Make "Rows" generic in it (<T>(items: T[], render: (item: T) => ...)) so it can only pass on data given to it here, or pass a component instead.",
          "35:36 NOGQL1018: Nothing passed to "withBorder" alongside "TodoItem" carries the Todo data it reads, so the compiler cannot tell which query to add its fields to. Render "TodoItem" where the data is passed to it (<TodoItem todo={...} />) instead of wrapping it, or pass the data to the same call.",
          "45:29 NOGQL1007: Cannot see what reads the Todo data passed as "todos": "props.pick" is a value of a function type, so the compiler cannot see which function runs. Pass it to a component or function defined in this project, or type the parameter as only the fields it needs.",
        ]
      `);
  });

  it('adds what callers read of a hook\'s own query data to that query, through consumer fragments', () => {
    expect(documents('hooks/useTodos.ts')).toMatchInlineSnapshot(`
      "query useTodosQuery($limit: Int) {
        todos_10fafee0: todos(limit: $limit) {
          __typename
          ...callers_TodoCount_useAliased
          ...callers_TodoCount_useTodos
          ...callers_TodoCount_useTodos_2
          ...hookErrors_Indirect_useTodos
          ...useTodos_useOpen_useTodos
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

      fragment callers_TodoCount_useAliased on Todo {
        __typename
        author {
          __typename
          name
        }
        text
      }

      fragment callers_TodoCount_useOpen on Todo {
        __typename
        text
      }

      fragment callers_TodoCount_useTodos on Todo {
        __typename
        done
      }

      fragment callers_TodoCount_useTodos_2 on Todo {
        __typename
        ...TodoItem_todo
      }

      fragment hookErrors_Indirect_useTodos on Todo {
        __typename
        comments {
          __typename
        }
      }

      fragment useTodos_useOpen_useTodos on Todo {
        __typename
        done
        ...callers_TodoCount_useOpen
      }

      query useTodos_useViewerQuery {
        viewer {
          __typename
          ...callers_TodoCount_useViewer
        }
      }

      fragment callers_TodoCount_useViewer on User {
        __typename
        id
      }

      query useTodos_useDashboardQuery {
        todos_63f06fd0: todos(limit: 3) {
          __typename
          ...callers_TodoCount_useDashboard_todos
        }
        viewer {
          __typename
          ...callers_TodoCount_useDashboard_viewer
        }
      }

      fragment callers_TodoCount_useDashboard_todos on Todo {
        __typename
        id
      }

      fragment callers_TodoCount_useDashboard_viewer on User {
        __typename
        name
      }
      "
    `);
    const { dependencies } = compiler.transform(file('hooks/useTodos.ts'))!;
    expect(dependencies.map((dependency) => dependency.slice(root.length))).toEqual([
      '/src/TodoItem.tsx',
      '/src/hooks/callers.tsx',
      '/src/hooks/hookErrors.tsx',
    ]);
    expect(compiler.dependentsOf(file('hooks/callers.tsx'))).toEqual([file('hooks/useTodos.ts')]);
    expect(compiler.transform(file('hooks/callers.tsx'))!.diagnostics).toEqual([]);
  });

  it('reports hook data read through indirect calls, and dynamic arguments in consumer fragments', () => {
    const { diagnostics } = compiler.transform(file('hooks/hookErrors.tsx'))!;
    expect(diagnostics.map((diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code}: ${diagnostic.message}`))
      .toMatchInlineSnapshot(`
        [
          "7:11 NOGQL1001: Cannot tell where "todos[0]" comes from: "load" runs "useTodos", which returns data of its own query, and only calls that name it directly (useTodos(...)) get their reads added to that query. Schema data has to be read from startQuery() or from a parameter of the function it is used in, so the compiler knows which query to add the fields to.",
          "7:56 NOGQL1005: "props.first" is not a constant, and "useTodos" starts the query this data comes from before it is known. Move the argument into "useTodos" (read the field there, with the value passed to it as a parameter) and return the result.",
        ]
      `);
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
      expect(hook.operations.find((operation) => operation.name === 'useTodos_useViewerQuery')!.document).toContain(
        'fragment later_Later_useViewer on User {\n  __typename\n  name\n}',
      );
    } finally {
      compiler.update({ overlay: { [later]: original } });
    }
    expect(compiler.transform(file('hooks/useTodos.ts'))!.dependencies).not.toContain(later);
  });

  it('does not trace values kept across renders, and says how to keep a selection instead', () => {
    const { diagnostics } = compiler.transform(file('state.tsx'))!;
    expect(diagnostics.map((diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code}`)).toEqual([
      '16:11 NOGQL1001',
      '16:27 NOGQL1001',
      '16:47 NOGQL1001',
      '16:66 NOGQL1001',
    ]);
    expect(diagnostics[0]!.message).toMatchInlineSnapshot(`"Cannot tell where "selected" comes from: "useState" keeps its value across renders, so it may hold data of a query that has changed since. Keep the id instead (in state, a ref or a store) and look the object up in the current data, e.g. todos.find((todo) => todo.id === selectedId), which the compiler can follow. Schema data has to be read from startQuery() or from a parameter of the function it is used in, so the compiler knows which query to add the fields to."`);
    expect(diagnostics.map((diagnostic) => /"(use\w+)" keeps its value across renders/.exec(diagnostic.message)?.[1])).toEqual([
      'useState',
      'useRef',
      'useContext',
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
      'bindingErrors_ChangingQuery',
      'bindingErrors_UnfollowedQuery',
      'bindings_ReboundQuery',
      'byId_ByIdQuery',
      'conditions_ConditionalQuery',
      'conditions_DeferredQuery',
      'errors_lateVariableQuery',
      'executorErrors_addAndCount_addTodoMutation',
      'mutations_clear_clearCompletedMutation',
      'mutations_onSubmit_addTodoMutation',
      'mutations_rename_updateTodoMutation',
      'mutations_save_addTodoMutation',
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
      'useTodosQuery',
      'useTodos_useDashboardQuery',
      'useTodos_useViewerQuery',
      'variables_filteredQuery',
    ]);
    const kinds = Object.groupBy(operations, (operation) => operation.kind);
    expect([kinds.query?.length, kinds.mutation?.length, kinds.subscription?.length]).toEqual([50, 5, 4]);
    for (const operation of operations) expect(manifest[operation.id]).toBe(operation.document);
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
        addTodo(args: { text: string }, options?: $MutationOptions): Promise<Todo>;
        clearCompleted(options?: $MutationOptions): Promise<number | null>;
        touch(args?: { id?: string | null }, options?: $MutationOptions): Promise<Todo | null>;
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
        todoAdded<R>(args: { listId: string }, reducer: (previous: R | undefined, event: Todo) => R, options?: $SubscriptionOptions): R | undefined;
        todoAdded(args: { listId: string }, options?: $SubscriptionOptions): Todo | undefined;
        tick<R>(reducer: (previous: R | undefined, event: number | null) => R, options?: $SubscriptionOptions): R | undefined;
        tick(options?: $SubscriptionOptions): number | null | undefined;
        latest<R>(args: { listId?: string | null } | undefined, reducer: (previous: R | undefined, event: readonly Todo[] | null) => R, options?: $SubscriptionOptions): R | undefined;
        latest(args?: { listId?: string | null }, options?: $SubscriptionOptions): readonly Todo[] | null | undefined;
      }

      /** Returns the subscription executor; every call site is one GraphQL subscription. */
      export const startSubscription: () => $Subscription = $startSubscription as never;
      "
    `);
  });
});
