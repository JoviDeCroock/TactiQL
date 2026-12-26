/** Arguments a fragment takes from the props of its component: inline and native documents, defaults, clashes, and the data both fetch. Run by `compiler.test.ts`. */
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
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
import { beforeAll, expect, it } from 'vitest';
import { type Compiler, type LinkedOperation } from '../../src/index.ts';
import { file, root, type Suite } from './suite.ts';

export function fragmentArguments(suite: Suite): void {
  let compiler: Compiler;
  let native: Compiler;
  beforeAll(() => {
    compiler = suite.compiler;
    native = suite.native;
  });
  const { documents, operation } = suite;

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
    expect(compiler.transform(file('ArgItem.tsx'))!.code).toContain(
      'todo[$tactiqlKeys?.comments_6f3bf6b4 ?? "comments_6f3bf6b4"].map(',
    );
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
    expect(
      fragment.arguments.map(
        (arg) => `${arg.name}: ${arg.use} ${arg.type} = ${arg.default?.kind === 'constant' ? arg.default.text : '-'}`,
      ),
    ).toEqual(['comments: value Int = 3', 'showAuthor: guard Boolean! = false', 'not_compact: not Boolean! = true']);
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

    const page = native
      .transform(file('ArgList.tsx'))!
      .operations.find((operation) => operation.name === 'ArgList_ArgPageQuery')!;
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
      backend
        .transform(file('argBindings.tsx'), text)!
        .operations.find((op) => op.name === 'argBindings_ReadOrderQuery')!;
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
    expect(document).toContain(
      'fragment argBindings_Page_todo_344429bef on Todo {\n  __typename\n  comments_193cb8ad: comments(first: 39145)',
    );
    expect(document).toContain(
      'fragment argBindings_Page_todo_344429bea on Todo {\n  __typename\n  comments_193cb8ad: comments(first: 61908)',
    );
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
    const variableValues = JSON.parse(
      JSON.stringify(
        Object.fromEntries(
          operation.variables.map((variable) => [
            variable.name,
            new Function('props', `return ${variable.expr}`)(props),
          ]),
        ),
      ),
    );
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
    const errors = bindingErrors()
      .filter((each) => each.line > 9 && each.line < 30)
      .sort((a, b) => a.start - b.start);
    expect(errors.map((each) => `${each.line}:${each.column} ${each.code}`)).toEqual([
      '16:39 TACTIQL1012',
      '22:33 TACTIQL1005',
    ]);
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
    expect(optional.variables.map((variable) => variable.expr)).toEqual([
      '!!(props?.show)',
      '!!(props) ? props?.size : 0',
    ]);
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
    expect(twice.persistedDocument).toContain(
      '...argNative_Child_todo_a61bedd2\n    ...argNative_Wrapper_todo_a61bedd2\n',
    );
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
    const variableValues = Object.fromEntries(
      linked.variables.map((variable) => {
        const type = typeFromAST(mockSchema, parseType(variable.type)) as GraphQLInputType;
        return [variable.name, variableValue(type, flag)];
      }),
    );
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
    return Object.entries(inner).every(
      ([key, value]) => key in outer && within(value, (outer as Record<string, unknown>)[key]),
    );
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
        expect(executeMock(other.persistedDocument, true, other, true), linked.name).toEqual(
          executeMock(linked.document, false, linked, true),
        );
        const [plain, widened] = [
          executeMock(linked.document, false, linked, false),
          executeMock(other.persistedDocument, true, other, false),
        ];
        expect(within(plain, widened), linked.name).toBe(true);
        executed++;
      }
    }
    expect(executed).toBeGreaterThan(20);
  });

  it('asks the checker for the type of a receiver that a predicate or an assertion narrows', () => {
    // Both reads narrow a `{}` to Todo; reusing the declared `{}` would select nothing, silently.
    const { diagnostics } = compiler.transform(file('narrowedReceivers.tsx'))!;
    expect(diagnostics.map((each) => `${each.line}:${each.column} ${each.code}`)).toEqual([
      '9:25 TACTIQL1001',
      '14:10 TACTIQL1001',
    ]);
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
    expect(overflow!.message).toContain(
      'argBindingErrors_Many_todo passes more than 32 props on to the components it renders',
    );
  });

  it('passes fragment arguments from render callbacks written in the component that starts the query', () => {
    const result = compiler.transform(file('flows/renderArgs.tsx'))!;
    expect(result.diagnostics).toEqual([]);
    const variables = Object.fromEntries(
      result.operations.map((operation) => [
        operation.name,
        operation.variables.map((variable) => `$${variable.name} = ${variable.expr}`),
      ]),
    );
    expect(variables).toEqual({
      renderArgs_HomeQuery: ['$first = first'],
      renderArgs_NamedQuery: ['$first = first'],
      renderArgs_SessionQuery: ['$first = first'],
    });
    // A function passed by the name of a const used once, its data from what is passed with it, reads like one written there.
    expect(result.operations.find((operation) => operation.name === 'renderArgs_NamedQuery')!.document).not.toContain(
      'renderArgs_render_todo',
    );
    // What stays an error points at the argument.
    const { diagnostics } = compiler.transform(file('flows/renderArgErrors.tsx'))!;
    expect(
      diagnostics.map(
        (diagnostic) =>
          `${diagnostic.line}:${diagnostic.column} ${diagnostic.code} ${diagnostic.end - diagnostic.start}`,
      ),
    ).toEqual(['14:81 TACTIQL1012 16', '25:41 TACTIQL1012 1']);
  });
}
