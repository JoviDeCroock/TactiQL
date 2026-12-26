/** Mutation and subscription calls: what they select, optimistic values, reducers, and the call as it is written back. Run by `compiler.test.ts`. */
import { stripTypeScriptTypes } from 'node:module';
import { beforeAll, expect, it } from 'vitest';
import { resolveConfig, type Compiler } from '../../src/index.ts';
import { file, root, type Suite } from './suite.ts';

export function mutationsAndSubscriptions(suite: Suite): void {
  let compiler: Compiler;
  beforeAll(() => {
    compiler = suite.compiler;
  });
  const { documents, body } = suite;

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
        const clear = () => mutation($tactiql_mutations_clear_clearCompletedMutation, "clearCompleted", undefined, { refetch: false });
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
        const texts = subscription($tactiql_subscriptions_Feed_todoAddedSubscription, "todoAdded", { authorId: props.authorId }, (all: string[] = [], todo) => [...all, todo.text]);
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
    expect(
      diagnostics.map(
        (diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code}: ${diagnostic.message}`,
      ),
    ).toMatchInlineSnapshot(`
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
    expect(
      compiler
        .transform(file('executors/optimisticErrors.tsx'))!
        .diagnostics.map(
          (diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code}: ${diagnostic.message}`,
        ),
    ).toMatchInlineSnapshot(`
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
    compiler
      .transform(file(name))!
      .diagnostics.map(
        (diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code}: ${diagnostic.message}`,
      );

  it('picks an executor field by the value of a constant key, and rejects any other key', () => {
    const result = compiler.transform(file('executors/keys.ts'))!;
    // The two keys that name tick() are two calls of one field with the same arguments: one operation.
    expect(result.operations.map((operation) => operation.name)).toEqual([
      'keys_Ticks_tickSubscription',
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
          id
          text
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
    expect(body('executors/effects.ts')).toContain(
      'mutation($tactiql_effects_Effects_addTodoMutation, "addTodo", { text: next() }),',
    );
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
      const artifacts = compiler
        .transform(file(name))!
        .operations.map((operation) => `const $tactiql_${operation.name} = '${operation.name}';`);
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
    expect(result.code).toContain(
      'mutation($tactiql_fragmentArgs_addAndShow_addTodoMutation, "addTodo", { count: props.count })',
    );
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
    const executor = (_artifact: unknown, _field: unknown, variables: unknown) => (
      sent.push(variables),
      Promise.resolve({ comments_115ad97c: [] })
    );
    save!(executor, input);
    saveAndCount!(executor, input, 3);
    follow!(executor, undefined);
    expect(reads).toBe(2);
    expect(sent).toEqual([
      { text: 'milk', done: undefined },
      { text: 'milk', done: undefined, first: 3 },
      { authorId: undefined },
    ]);
    expect(sent.map((variables) => Object.keys(variables as object))).toEqual([
      ['text', 'done'],
      ['text', 'done', 'first'],
      ['authorId'],
    ]);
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
    expect(lines[1]).toMatch(
      /^const \$tactiql_transforms_shapes_todoCountQuery = .*; import \{ startQuery \} from '..\/graphql';$/,
    );
    expect(lines[3]).toMatch(
      /^export const todoCount = \(\) => \(startQuery\(\$tactiql_transforms_shapes_todoCountQuery\)\.todos_[0-9a-f]+\)\.length;$/,
    );
    expect(lines[5]).toMatch(
      /^export const avatar = \(\) => startQuery\(\$tactiql_transforms_shapes_avatarQuery\)\.viewer\?\.\["avatar_[0-9a-f]+"\];$/,
    );
  });

  it('reports a field call nested in arguments instead of failing to rewrite', () => {
    const result = compiler.transform(file('transforms/nested.ts'))!;
    expect(result.diagnostics.map((diagnostic) => diagnostic.code)).toEqual(['TACTIQL1004']);
    expect(result.code).toBeUndefined();
  });

  it('refuses an output path that would overwrite the schema', () => {
    expect(() => resolveConfig({ root, schema: 'schema.graphql', output: 'schema.graphql' })).toThrow(
      /"output" must be/,
    );
  });
}
