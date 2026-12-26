/** Query definitions: defineQuery and its fragments, in hooks, loaders and other modules. Run by `compiler.test.ts`. */
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { beforeAll, describe, expect, it } from 'vitest';
import { Compiler, resolveConfig, why } from '../../src/index.ts';
import { file, root, type Suite } from './suite.ts';

export function definitions(suite: Suite): void {
  let compiler: Compiler;
  beforeAll(() => {
    compiler = suite.compiler;
  });
  const { backend, checkProject } = suite;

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
      expect(module.todos.variables(undefined)).toEqual([
        { status: null, offset: 0 },
        { status: null, page: 0 },
      ]);
      expect(module.todos.variables({ status: 'OPEN', page: 2 })).toEqual([
        { status: 'OPEN', offset: 20 },
        { status: 'OPEN', page: 2 },
      ]);
      expect(module.viewer.variables(undefined)).toEqual([{}, undefined]);
      expect([module.todo.arity, module.todos.arity, module.viewer.arity]).toEqual([1, 1, 0]);
    });

    it("evaluates a definition's defaults once per run, and hands an ad-hoc read the values its call captured", async () => {
      const { code, diagnostics } = compiler.transform(file('definitions/evaluated.ts'))!;
      expect(diagnostics).toEqual([]);
      expect(code).toContain('read: (query, { limit }) =>');
      expect(code).toContain(
        'api.query($tactiql_evaluated_startQuery, () => [{ limit: limit }, { limit }], (query, { limit }) =>',
      );
      const sent: unknown[] = [];
      (globalThis as { tactiqlConnect?: unknown }).tactiqlConnect = () => ({
        query: (
          _artifact: unknown,
          variables: () => [Record<string, unknown>, unknown],
          read: (data: unknown, captured: unknown) => unknown,
        ) => {
          const [values, captured] = variables();
          sent.push(values);
          // Answered later, after the code around the call changed what it captured.
          return () => read({ todos_10fafee0: Array.from({ length: values.limit as number }, () => ({})) }, captured);
        },
      });
      const source = stripTypeScriptTypes(
        // connect comes from the framework-free core in compiled code.
        code!.replace(
          'import { connect } from "@tactiql/runtime";',
          'const connect = (client) => globalThis.tactiqlConnect(client);',
        ),
        { mode: 'strip' },
      );
      const module = await import(`data:text/javascript,${encodeURIComponent(source)}`);
      const [first, second, calls] = module.launch(undefined) as [() => unknown, () => unknown, number];
      expect([first(), second()]).toEqual([
        { count: 1, limit: 1 },
        { count: 2, limit: 2 },
      ]);
      expect(sent).toEqual([{ limit: 1 }, { limit: 2 }]);
      // The default runs once, for the variables; the read gets the value they were computed from.
      const [variables, param] = module.counted.variables(undefined);
      expect(variables).toEqual({ limit: calls + 1 });
      expect(module.counted.read({ todos_10fafee0: [] }, param).limit).toBe(calls + 1);
      expect(module.launch(undefined)[2]).toBe(calls + 1);

      // An object it captures: the properties the callback reads, copied at the call.
      expect(code).toContain(
        '() => [{ limit: settings.limit }, { settings: settings == null ? settings : { limit: settings.limit, nested: (settings.nested == null ? settings.nested : { size: settings.nested.size }) } }]',
      );
      sent.length = 0;
      const [one, two] = module.launchObject(undefined, { limit: 1, nested: { size: 3 } }) as [
        () => unknown,
        () => unknown,
      ];
      expect([one(), two()]).toEqual([
        { count: 1, limit: 1, size: 3 },
        { count: 2, limit: 2, size: 4 },
      ]);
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
      const documents = [
        'definitions_returned_pairQuery',
        'definitions_returned_eitherQuery',
        'definitions_returned_rowsQuery',
      ].map((name) => operation(name).document.replace(/\s+/g, ' ').trim());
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
      expect(owner.ownerOf(owner.fragments.get('TodoPage_todo')!)).toEqual({
        function: 'TodoPage',
        readsFrom: 'todo',
        definition: true,
      });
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
      const caller = compiler
        .transform(file('definitions/anyOtherModule.tsx'))!
        .diagnostics.filter((diagnostic) => diagnostic.severity === 'error');
      expect(caller.map((diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code}`)).toEqual([
        '8:23 TACTIQL1160',
      ]);
      expect(caller[0]!.message).toContain('passed to "todo" of describeAny, which is typed any');
      expect(
        caller[0]!.related?.map(
          (related) => `${related.file.split('/src/')[1]}:${related.line}:${related.column} ${related.message}`,
        ),
      ).toEqual(['definitions/anyHelpers.ts:4:35 "todo" typed any, which to type as Todo']);
      const helpers = compiler.transform(file('definitions/anyHelpers.ts'))!.diagnostics;
      expect(helpers.map((diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code}`)).toEqual([
        '10:10 TACTIQL1215',
        '19:25 TACTIQL1215',
      ]);
      expect(helpers[0]!.message).toContain(
        '"todo" is typed unknown where it is declared, and cast to Todo here: that tells the type checker what it is, but fetches nothing',
      );
      expect(helpers[1]!.message).toContain('narrowed back to its type here');
      expect(helpers[1]!.message).toContain('Type "todo" as Todo (or with the fields read here, Pick<Todo, ...>)');
    });

    it('reports a helper given a definition result that may not be an object, away from its call', () => {
      const { diagnostics } = compiler.transform(file('definitions/scalarErrors.tsx'))!;
      expect(
        diagnostics.map(
          (diagnostic) =>
            `${diagnostic.line}:${diagnostic.column} ${diagnostic.code} ${diagnostic.message.slice(0, 40)}`,
        ),
      ).toEqual([
        '11:36 TACTIQL1066 refetch() takes what startQuery() or sta',
        '18:36 TACTIQL1161 refetch() finds what it asks about by th',
        '18:66 TACTIQL1161 isStale() finds what it asks about by th',
      ]);
      expect(diagnostics[1]!.message).toContain('or make the definition return an object');
    });

    it('reports schema data typed any (an annotation, a cast, a parameter that gets it), and not a library function typed any', () => {
      const { diagnostics } = compiler.transform(file('definitions/anyErrors.tsx'))!;
      expect(
        diagnostics
          .map((diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.severity} ${diagnostic.code}`)
          .sort(),
      ).toEqual([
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
      expect(compiler.analyze(file('definitions/anyErrors.tsx'))!.sourceText.slice(fixed(5).start, fixed(5).end)).toBe(
        ': any',
      );
      expect(
        compiler.analyze(file('definitions/anyErrors.tsx'))!.sourceText.slice(fixed(20).start, fixed(20).end),
      ).toBe(' as any');
    });

    it('reports a signal read in a definition, as an argument or a guard: signals are state, and a definition runs outside components', () => {
      const { diagnostics } = compiler.transform(file('definitions/signalReads.ts'))!;
      expect(
        diagnostics.map(
          (diagnostic) =>
            `${diagnostic.line}:${diagnostic.column} ${diagnostic.code} ${diagnostic.message.slice(1, diagnostic.message.indexOf('" must'))}`,
        ),
      ).toEqual([
        '10:68 TACTIQL1092 limit.value',
        '11:67 TACTIQL1092 doubled.peek()',
        '13:87 TACTIQL1092 limit.value * page',
        '12:48 TACTIQL1092 shown.value',
      ]);
      // Named after the signal, with the help of TACTIQL1092.
      expect(diagnostics[1]!.message).toContain('pass the value as the argument, (query, { doubled }) => ...');
      expect(diagnostics[2]!.message).toContain('and "limit.value" is neither');
      expect(diagnostics[2]!.message).toContain('(query, { limit }) => ...');
      expect(
        diagnostics.every((diagnostic) =>
          diagnostic.help?.startsWith('Make the value the argument, and pass it where the definition runs'),
        ),
      ).toBe(true);
    });

    it('reports what a definition, api.query() and api.watch() cannot compile', () => {
      const { diagnostics } = compiler.transform(file('definitions/definitionErrors.tsx'))!;
      expect(diagnostics.map((diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code}`).sort())
        .toMatchInlineSnapshot(`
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
      expect(message('TACTIQL1092')).toMatchInlineSnapshot(
        `""status" must be known when the definition "fromLet" runs, from an argument and module constants alone, and "status" is neither. A definition runs outside components, so state, signals and stores are not there to read: pass the value as the argument, (query, { status }) => ..., and give it where the definition is run: startQuery(definition, { status }), api.preload(definition, { status }). Of calls, only the language's conversions of primitives (Number(x), text.trim())."`,
      );
      expect(message('TACTIQL1095')).toMatchInlineSnapshot(
        `"api.fetch() runs a definition, and the compiler cannot tell which one "def" is, so what is read from its result would not be fetched. Pass a definition by its name, as it is declared or imported: export const todo = defineQuery(...), then api.fetch(todo, id)."`,
      );
      // A method taken off connect(client): reported where it is taken; reads of what it returns stay quiet.
      expect(message('TACTIQL1120')).toMatchInlineSnapshot(
        `"Call watch() on what connect(client) returned, api.watch(...), instead of taking it off the object: the compiler finds what api.watch() runs at that call, and what is read from its result would not be fetched otherwise."`,
      );
      // The same query defined twice: project-wide, so in check().
      // (Those of node(id) definitions: the test after this one.)
      const duplicates = checkProject().diagnostics.filter(
        (diagnostic) =>
          diagnostic.code === 'TACTIQL1094' &&
          // Each pair there is compared on purpose (see below).
          diagnostic.file !== file('definitions/nodeDefinitions.tsx') &&
          diagnostic.file !== file('definitions/guardedObjects.tsx'),
      );
      expect(
        duplicates.map((diagnostic) => `${diagnostic.file.split('/src/')[1]}:${diagnostic.line} ${diagnostic.message}`),
      ).toMatchInlineSnapshot(`
        [
          "definitions/queries.ts:6 The definition "todo" asks the server for the same root fields, with the same arguments computed the same way from its argument, as "sameTodo": one query written twice, two requests and two cache entries. Keep "sameTodo": run it where "todo" runs (startQuery(sameTodo, arg), api.preload(sameTodo, arg)), compute what "todo" returns from its result there, and delete "todo".",
        ]
      `);
    });

    it('reads `viewer && { ... }` in a definition as the object, like `viewer ? { ... } : null` (no TACTIQL1016)', () => {
      const { diagnostics, operations } = compiler.transform(file('definitions/guardedObjects.tsx'))!;
      expect(diagnostics).toEqual([]);
      const [and, ternary, flag, flagTernary, moduleFlag] = operations.map((operation) =>
        operation.document.replace(operation.name, 'Q'),
      );
      expect(and).toBe(ternary);
      expect(and).toContain('avatar_8958ccf1: avatar(size: $size)');
      // With a flag first (`arg.on && viewer && { ... }`, review F15): the same as the ternary, and as without the flag.
      expect(flag).toBe(flagTernary);
      expect(moduleFlag).toBe(and);
    });

    it('takes two definitions of node(id) whose readers read different things, or of different types, as two queries (TACTIQL1094)', () => {
      const found = checkProject().diagnostics.filter(
        (diagnostic) => diagnostic.file === file('definitions/nodeDefinitions.tsx'),
      );
      // todoNode and userNode: a card of each type; userOnly: narrowed in the definition. sameNode reads what todoNode's readers read.
      expect(
        found.map((diagnostic) => `${diagnostic.line} ${diagnostic.code} ${diagnostic.message.split(' asks')[0]}`),
      ).toEqual(['24 TACTIQL1094 The definition "sameNode"']);
      expect(found[0]!.message).toContain('as "todoNode"');
    });

    it("says, where a reader of a definition passes its own value on as a field argument, to make it part of the definition's argument", () => {
      const found = checkProject().diagnostics.filter(
        (diagnostic) => diagnostic.file === file('definitions/readerArguments.tsx'),
      );
      expect(found.map((diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code}`)).toEqual([
        '12:34 TACTIQL1012',
      ]);
      expect(found[0]!.message).toBe(
        '"first" of readerArguments_Comments_todo is a field argument, so its value must be known when the query starts, but "first" is not: ' +
          'this data comes from the definition "todoQuery", whose query starts with its argument and nothing else, not with this component\'s props or state. ' +
          'Make "first" part of the argument ((query, { ..., first }) => ...), read the field with it in the definition, and pass it where the definition runs: ' +
          'startQuery(todoQuery, { ..., first: first }).',
      );
    });

    it("takes an object whose type is the field's arguments as those arguments, one variable per member, and shows the call to write otherwise", () => {
      const { code, diagnostics, operations } = compiler.transform(file('definitions/argumentObjects.tsx'), undefined, {
        verify: true,
      })!;
      expect(diagnostics).toEqual([]);
      const document = (part: string) =>
        operations.find((operation) => operation.name.includes(part))!.document.split('\n')[0];
      expect(document('byId')).toBe('query definitions_argumentObjects_byIdQuery($id: ID!) {');
      expect(document('page')).toBe('query definitions_argumentObjects_pageQuery($first: Int!, $after: String) {');
      expect(document('someTodos')).toBe(
        'query definitions_argumentObjects_someTodosQuery($limit: Int, $status: Status) {',
      );
      // Each variable is read from the member where the query starts, and the check compares each member at the read.
      expect(code).toContain(
        'variables: ($tactiql_param: { id: string }) => [{ id: $tactiql_param.id }, $tactiql_param]',
      );
      expect(code).toContain(
        'startQuery($tactiql_definitions_argumentObjects_RowsQuery, { limit: filter.limit, offset: filter.offset })',
      );
      expect(code).toContain('["limit","limit","offset","offset"], filter)');
      // In a fragment, a member of a parameter is a fragment argument, bound where the caller passes the object.
      expect(operations.find((operation) => operation.name.includes('ListQuery'))!.document).toContain(
        'comments_656db218: comments(first: 1)',
      );
      const errors = compiler.transform(file('definitions/argumentObjectErrors.ts'))!.diagnostics;
      expect(errors.map((diagnostic) => `${diagnostic.line} ${diagnostic.code}`)).toEqual([
        '4 TACTIQL1003',
        '5 TACTIQL1003',
        '6 TACTIQL1003',
      ]);
      expect(errors[0]!.message).toBe(
        'Arguments of "todo" must be an object literal, or a value whose type has only the arguments of "todo" as properties (id: ID!), ' +
          'the required ones not optional, so the compiler can see each argument. "args" is { id: string; locale: string; }. Write them out: query.todo({ id: args.id }).',
      );
      expect(errors[1]!.message).toContain(
        '"args" is { id?: string | undefined; }. Write them out: query.todo({ id: args.id }).',
      );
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
        expect(diagnostics[1]!.message).toContain(
          'load() cannot run inside the function of api.query(): it runs api.fetch(), which starts another operation',
        );
      } finally {
        own.close();
      }
    });

    it('reports two definitions as one query only when combining them keeps what each fetches', async () => {
      const own = await Compiler.create(resolveConfig({ root, schema: 'schema.graphql', backend }));
      const head = "import { defineQuery, startQuery, type Todo } from '../graphql';\n";
      const sources: Record<string, string> = {
        // The same text, two module constants of other values.
        'twins/a.ts':
          head +
          'const size = Math.max(1);\nexport const a = defineQuery((query) => query.todos({ limit: size }).length);\n',
        'twins/b.ts':
          head +
          'const size = Math.max(2);\nexport const b = defineQuery((query) => query.todos({ limit: size }).length);\n',
        // Readers that spread one fragment with other arguments: one operation cannot hold both.
        'twins/readers.ts':
          head +
          'function count(todo: Todo, first: number) {\n  return todo.comments({ first }).length;\n}\n' +
          'export const c = defineQuery((query) => query.todos());\nexport const d = defineQuery((query) => query.todos());\n' +
          'export const readC = () => count(startQuery(c)[0]!, 1);\nexport const readD = () => count(startQuery(d)[0]!, 3);\n',
        // One constant, read alike, and readers that agree: the same query.
        'twins/same.ts':
          head +
          'const size = 2;\nexport const e = defineQuery((query) => query.todos({ limit: size }).length);\n' +
          'export const f = defineQuery((query) => query.todos({ limit: size }).length);\n',
        // One name in two files of one name (feature folders): each is named by its path from the project's root.
        'twins/inbox/load.ts':
          head.replace("'../", "'../../") +
          'export const open = defineQuery((query) => query.todos({ limit: 3 }).map((todo) => todo.id));\n',
        'twins/archive/load.ts':
          head.replace("'../", "'../../") +
          'export const open = defineQuery((query) => query.todos({ limit: 3 }).map((todo) => todo.id));\n',
      };
      const paths = Object.keys(sources).map((name) => file(name));
      try {
        own.update({
          created: paths,
          overlay: Object.fromEntries(Object.entries(sources).map(([name, text]) => [file(name), text])),
        });
        const reported = own
          .check(paths)
          .diagnostics.filter((diagnostic) => diagnostic.code === 'TACTIQL1094' && diagnostic.file.includes('/twins/'))
          .map(
            (diagnostic) =>
              `${diagnostic.file.split('/twins/')[1]}:${diagnostic.line} ${diagnostic.message.slice(0, diagnostic.message.indexOf(' asks'))}`,
          );
        expect(reported).toEqual([
          'inbox/load.ts:2 The definition "open" of src/twins/inbox/load.ts',
          'same.ts:4 The definition "f"',
        ]);
        const named = own
          .check(paths)
          .diagnostics.find((diagnostic) => diagnostic.file.endsWith('/twins/inbox/load.ts'))!.message;
        expect(named).toContain(
          'Keep "open" of src/twins/archive/load.ts: run it where "open" of src/twins/inbox/load.ts runs',
        );
      } finally {
        own.close();
      }
    });

    it('warns when data whose fields nothing reads is logged, and refuses it handed whole to a function that reads every field', () => {
      const { diagnostics } = compiler.transform(file('definitions/serialize.ts'))!;
      // Logging data that is read anyway (read.map) stays quiet. Response.json() and JSON.stringify() read every field the
      // object has, whatever else reads it: TACTIQL1351 (QA13 #10), where they were TACTIQL1096 warnings.
      expect(
        diagnostics
          .map((diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.severity} ${diagnostic.code}`)
          .sort(),
      ).toMatchInlineSnapshot(`
        [
          "11:24 error TACTIQL1351",
          "15:25 error TACTIQL1351",
          "19:15 warning TACTIQL1096",
          "7:15 warning TACTIQL1096",
        ]
      `);
      expect(diagnostics.find((diagnostic) => diagnostic.line === 11)!.message).toContain(
        'Name the fields: Response.json({ todo: { <field>: one.<field> } }).',
      );
      // A definition's data: other readers decide what is sent, so the message does not claim only keys are.
      expect(diagnostics.find((diagnostic) => diagnostic.line === 19)!.message).toMatchInlineSnapshot(
        `"Nothing here reads a field of "await connect(client).fetch(todo, 'z')", and code that serializes or copies it (console.log) reads none the compiler can see: what is sent depends on what the other readers of the definition "todo" read (only its key fields when none reads one). Send the fields you mean, { <field>: (await connect(client).fetch(todo, 'z')).<field> }, or pass it where it is typed with the fields it needs. Write each field you mean in place of <field>: the compiler cannot see which they are."`,
      );
      expect(diagnostics.find((diagnostic) => diagnostic.line === 7)!.message).toMatchInlineSnapshot(
        `"Nothing is read from "all", so only its key fields are fetched: code that serializes or copies it (console.log) reads no field the compiler can see. Send the fields you mean, all.map((item) => ({ <field>: item.<field> })), or pass it where it is typed with the fields it needs. Write each field you mean in place of <field>: the compiler cannot see which they are."`,
      );
    });

    it('sends the same document for every runner, and a reader that reads nothing new changes nothing', async () => {
      const own = await Compiler.create(resolveConfig({ root, schema: 'schema.graphql', backend, keyFields: false }));
      try {
        const todoQuery = () =>
          own
            .check([file('definitions/queries.ts')])
            .operations.find((candidate) => candidate.name === 'queries_todoQuery')!;
        const before = todoQuery();
        const extra = file('definitions/extraReader.ts');
        own.update({
          created: [extra],
          overlay: {
            [extra]:
              "import { connect, type Client } from '../graphql';\nimport { todo } from './queries';\n" +
              "export async function title(client: Client) {\n  const api = connect(client);\n  await api.preload(todo, 'b');\n  return (await api.fetch(todo, 'b'))?.text;\n}\n",
          },
        });
        const after = todoQuery();
        expect(after.id).toBe(before.id);
        expect(after.document).toBe(before.document);
        own.update({
          overlay: { [extra]: own.analyze(extra)!.sourceText.replace('?.text', '?.comments({ first: 2 }).length') },
        });
        const more = todoQuery();
        expect(more.id).not.toBe(before.id);
        expect(more.document).toContain('comments(first: 2)');
      } finally {
        own.close();
      }
    });
  });
}
