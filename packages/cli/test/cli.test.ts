import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { registry, SchemaModel, TOPIC_NAMES } from '@tactiql/compiler';
import { describe, expect, it } from 'vitest';
import { askFewer, nearestName, typenamesText } from '../dist/index.js';
import { compileLimit } from '../../../vitest.shared.ts';
import { linkRuntime } from '../../compiler/test/projectRuntime.ts';
import {
  answer,
  fixture,
  here,
  inProcess,
  runHere,
  runProcess,
  scratch,
  tactiql,
  tactiqlIn,
  tactiqlProcess,
} from './cli-run.ts';

const position = { line: expect.any(Number), column: expect.any(Number), offset: expect.any(Number) };

// The first test analyses the whole fixture app (13 s alone: 9 to 10 s of this process's CPU and 2.6 s of the checker's,
// whose requests it waits for; minutes beside other full runs); the others answer from the compiler it left, in about a
// second each, under the shared limit (vitest.shared.ts).
describe('tactiql CLI', () => {
  it(
    'check --json: one envelope, diagnostics with ranges, exit code 1 on errors',
    { timeout: compileLimit(13) },
    async () => {
      const { status, json } = await tactiql('check', '--json');
      expect(status).toBe(1);
      expect(json).toMatchObject({ version: 1, ok: false, durationMs: expect.any(Number) });
      // In the order of their places, as an editor lists them: by file, line and column.
      type Place = { file: string; range: { start: { line: number; column: number } } };
      const places = json.diagnostics.map(
        (diagnostic: Place) => [diagnostic.file, diagnostic.range.start.line, diagnostic.range.start.column] as const,
      );
      expect(places).toEqual(
        [...places].sort((a: readonly [string, number, number], b: readonly [string, number, number]) =>
          a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] - b[1] || a[2] - b[2],
        ),
      );
      const untraceable = json.diagnostics.find((diagnostic: { file: string }) => diagnostic.file === 'src/errors.ts');
      expect(untraceable).toEqual({
        code: 'TACTIQL1001',
        severity: 'error',
        title: 'Read cannot be traced to a query',
        message: expect.stringContaining('Cannot tell where "todo" comes from'),
        help: expect.stringContaining('Receive the data as a parameter'),
        // The recipe for this cause (data from a function whose code is out of sight), and its id.
        recipe: expect.objectContaining({
          id: 'pass-as-parameter',
          title: 'Receive the data as a parameter instead of loading it some other way',
        }),
        file: 'src/errors.ts',
        range: {
          start: { line: 7, column: 10, offset: expect.any(Number) },
          end: { line: 7, column: 14, offset: expect.any(Number) },
        },
        // The call the data comes from, which is what to change.
        related: [
          {
            file: 'src/errors.ts',
            message: 'the data comes from here: "loadTodo()"',
            range: { start: { ...position, line: 6, column: 16 }, end: position },
          },
        ],
      });
      const fixable = json.diagnostics.find(
        (diagnostic: { code: string; file: string; fix?: unknown }) =>
          diagnostic.fix && diagnostic.code === 'TACTIQL1002' && diagnostic.file === 'src/uncalled.ts',
      );
      expect(fixable).toMatchObject({
        code: 'TACTIQL1002',
        fix: {
          description: 'Call note() without arguments',
          edits: [{ file: 'src/uncalled.ts', range: { start: position, end: position }, text: '()' }],
        },
      });
      const conflict = json.diagnostics.find(
        (diagnostic: { code: string; file: string }) =>
          diagnostic.code === 'TACTIQL2005' && diagnostic.file === 'src/argErrors.tsx',
      );
      expect(conflict.related).toEqual([
        {
          file: 'src/argErrors.tsx',
          range: { start: { ...position, line: 18, column: 34 }, end: position },
          message: expect.any(String),
        },
      ]);
      expect(json.operations).toContainEqual({
        name: 'TodoListQuery',
        kind: 'query',
        id: expect.stringMatching(/^[0-9a-f]{64}$/),
        file: 'src/TodoList.tsx',
      });
      // The same from a process of its own: its exit code, and stdout as one JSON document.
      const errors = tactiqlProcess('check', 'src/errors.ts', '--json');
      expect(errors.status).toBe(1);
      expect(errors.json).toMatchObject({
        version: 1,
        ok: false,
        diagnostics: expect.arrayContaining([expect.objectContaining({ code: 'TACTIQL1001', file: 'src/errors.ts' })]),
      });
    },
  );

  it('check <files>: only those modules and what their queries spread, exit code 0 without errors', async () => {
    const { status, json, stderr } = tactiqlProcess('check', 'src/TodoList.tsx', '--json');
    expect(status).toBe(0);
    // Callers that merge the streams get one JSON document.
    expect(stderr).toBe('');
    expect((await tactiql('check', 'src/TodoList.tsx')).stderr).toMatch(/Checked 1 module\(s\) in \d+ms/);
    expect(json).toMatchObject({ version: 1, ok: true, diagnostics: [] });
    expect(json.operations.map((operation: { name: string }) => operation.name)).toEqual(['TodoListQuery']);
    expect(json.feeds).toEqual([]);
  });

  it("check <file>: also lists the operations elsewhere its reads are part of, a hook's query", async () => {
    const { status, json } = await tactiql('check', 'src/hooks/callers.tsx', '--json');
    expect(status).toBe(0);
    expect(json.operations).toEqual([]);
    expect(
      json.feeds.map((operation: { name: string; file: string }) => `${operation.name} ${operation.file}`),
    ).toEqual([
      'useTodosQuery src/hooks/useTodos.ts',
      'useTodos_useViewerQuery src/hooks/useTodos.ts',
      'useTodos_useDashboardQuery src/hooks/useTodos.ts',
    ]);
    expect((await tactiql('check', 'src/hooks/callers.tsx')).stdout).toBe(
      '0 operation(s) OK\nReads here are fetched by query useTodosQuery in src/hooks/useTodos.ts\n' +
        'Reads here are fetched by query useTodos_useViewerQuery in src/hooks/useTodos.ts\n' +
        'Reads here are fetched by query useTodos_useDashboardQuery in src/hooks/useTodos.ts\n',
    );
  });

  it('print --json: documents, variables with their source expressions, and included fragments', async () => {
    const { status, json } = await tactiql('print', 'src/variables.ts', 'src/TodoList.tsx', '--json');
    expect(status).toBe(0);
    const list = json.operations.find((operation: { name: string }) => operation.name === 'TodoListQuery');
    expect(list.fragments).toEqual([
      { name: 'TodoItem_Author_user', file: 'src/TodoItem.tsx', function: 'Author' },
      { name: 'TodoItem_todo', file: 'src/TodoItem.tsx', function: 'TodoItem' },
      { name: 'TodoList_countDone_todos', file: 'src/TodoList.tsx', function: 'countDone' },
    ]);
    expect(list.document).toContain('...TodoItem_todo');
    const filtered = json.operations.find(
      (operation: { name: string }) => operation.name === 'variables_filteredQuery',
    );
    expect(filtered.variables[0]).toEqual({
      name: expect.any(String),
      type: expect.any(String),
      expression: expect.any(String),
    });
    expect(json.fragments.map((fragment: { name: string }) => fragment.name)).toContain('TodoList_countDone_todos');
  });

  it('why: a traced read, the fragment it lands in, and every operation that includes it', async () => {
    // `user.name` in TodoItem.tsx's Author component.
    const { status, json } = await tactiql('why', 'src/TodoItem.tsx:4:22', '--json');
    expect(status).toBe(0);
    expect(json.read).toMatchObject({ field: 'name', text: 'user.name' });
    expect(json.kind).toBe('read');
    expect(json.landings).toEqual([
      {
        root: { kind: 'fragment', name: 'TodoItem_Author_user', file: 'src/TodoItem.tsx' },
        on: 'User',
        field: 'name',
        key: 'name',
        path: ['name'],
      },
    ]);
    expect(json.operations).toContainEqual({
      operation: { name: 'TodoListQuery', kind: 'query', id: expect.any(String), file: 'src/TodoList.tsx' },
      via: ['TodoItem_todo', 'TodoItem_Author_user'],
      path: [expect.stringMatching(/^todos_/), 'author', 'name'],
      conditions: [],
      bound: {
        steps: [
          {
            path: [expect.stringMatching(/^todos_/)],
            field: 'todos',
            label: 'todos(limit: 20, status: OPEN)',
            limit: 20,
            by: 'argument',
          },
        ],
        atMost: 20,
      },
      limits: 'up to 20 todos',
    });
    // TodoItem renders in a mutation result too.
    expect(json.operations).toContainEqual(expect.objectContaining({ path: ['addTodo', 'author', 'name'] }));
    const human = await tactiql('why', 'src/TodoItem.tsx:4:22');
    expect(human.stdout).toContain('in query TodoListQuery via TodoItem_todo → TodoItem_Author_user: data.todos_');
  });

  it('why: a read of a component loaded lazily names the lazy() call at that hop', async () => {
    // `todo.done` in pickedLazy.tsx, which pickedComponentErrors.tsx renders through lazy().
    const human = await tactiql('why', 'src/soundness/pickedLazy.tsx:5:23');
    expect(human.stdout).toContain(
      "in query pickedComponentErrors_FromLazyQuery via pickedLazy_LazyWidget_todo (through lazy(() => import('./pickedLazy').then((module) => ({ default: module.LazyWidget })))): data.todos_",
    );
  });

  it('why: the conditions an operation fetches a read under, with the guards they come from', async () => {
    const range = { start: position, end: position };
    const { json } = await tactiql('why', 'src/conditions.tsx:10:41', '--json');
    expect(json.operations).toEqual([
      expect.objectContaining({
        path: [expect.stringMatching(/^todos_/), 'author', 'name'],
        // Read under `props.showAuthor` here, and under `props.details` by TodoItem: either fetches it.
        conditions: [
          [
            {
              variable: 'showAuthor',
              include: true,
              expr: '!!(props.showAuthor)',
              sources: [{ file: 'src/conditions.tsx', text: 'props.showAuthor', range }],
            },
          ],
          [
            {
              variable: 'details',
              include: true,
              expr: '!!(props.details)',
              sources: [{ file: 'src/conditions.tsx', text: 'props.details', range }],
            },
          ],
        ],
      }),
    ]);
    expect(json.operations[0].conditions[0][0].sources[0].range.start).toMatchObject({ line: 10, column: 8 });
    expect((await tactiql('why', 'src/conditions.tsx:10:41')).stdout).toContain(
      '    fetched only when ($showAuthor) or ($details)\n' +
        '      $showAuthor = !!(props.showAuthor), from "props.showAuthor" (src/conditions.tsx:10:8)\n' +
        '      $details = !!(props.details), from "props.details" (src/conditions.tsx:11:8)',
    );
    expect((await tactiql('why', 'src/conditions.tsx:10', '--brief')).stdout).toContain(
      'author.name  when ($showAuthor) or ($details)',
    );
  });

  it('why: how many objects each operation fetches a read for, as a hover says it', async () => {
    // `todo.comments({ first: comments })` in ArgItem, spread under lists of each query.
    const text = (await tactiql('why', 'src/ArgItem.tsx:21:13')).stdout;
    expect(text).toContain(
      '  in query ArgListQuery via ArgItem_todo: data.todos_c05b16f7.comments_6f3bf6b4\n    up to 5 todos · up to 5 comments each · at most 25\n',
    );
    expect(text).toContain(
      '  in query ArgList_ArgRowsQuery via ArgItem_todo: data.todos.comments_6f3bf6b4\n    unbounded todos · up to 3 comments each\n',
    );
    expect(text).toContain('    up to 10 todos · up to $first comments each\n');
    const { json } = await tactiql('why', 'src/ArgItem.tsx:21:13', '--json');
    const limits = Object.fromEntries(
      json.operations.map((inclusion: { operation: { name: string }; limits?: string }) => [
        inclusion.operation.name,
        inclusion.limits,
      ]),
    );
    expect(limits).toMatchObject({
      ArgListQuery: 'up to 5 todos · up to 5 comments each · at most 25',
      ArgList_ArgSpreadQuery: 'up to 4 comments',
    });
    expect(
      json.operations.find((inclusion: { operation: { name: string } }) => inclusion.operation.name === 'ArgListQuery')
        .bound.atMost,
    ).toBe(25);
  });

  it("check warns of a read of a deprecated field, fails on it with diagnostics: 'error', and why Type.field says it first", async () => {
    // A copy of the compiler's fixture with deprecated fields, an argument and an interface's field.
    const root = join(scratch, 'deprecated');
    cpSync(join(here, '..', '..', 'compiler', 'test', 'fixtures', 'deprecated'), root, { recursive: true });
    const config = { schema: 'schema.graphql', snapshot: false, keys: { User: ['login'] } };
    writeFileSync(join(root, 'tactiql.config.json'), JSON.stringify(config));
    const warned = await runHere(root, ['check']);
    expect(warned.status).toBe(0);
    expect(warned.stdout + warned.stderr).toContain(
      'warning TACTIQL1372: Todo.title is deprecated: Use `text`. Every read of it: ',
    );
    expect(warned.stdout + warned.stderr).toContain('help: Send the argument the deprecation reason names');
    const why = await runHere(root, ['why', 'Todo.title']);
    expect(why.stdout.split('\n').slice(0, 3)).toEqual([
      'Todo.title is deprecated: Use `text`.',
      'src/reads.tsx:4:11  title  -> reads_PageQuery data.todos.title',
      'src/reads.tsx:7:13  todo.title  -> reads_PageQuery data.todos.title',
    ]);
    // A project of its own: the CLI keeps a project's compiler, with its config, for the commands after.
    const strict = join(scratch, 'deprecated-error');
    cpSync(join(here, '..', '..', 'compiler', 'test', 'fixtures', 'deprecated'), strict, { recursive: true });
    writeFileSync(
      join(strict, 'tactiql.config.json'),
      JSON.stringify({ ...config, diagnostics: { TACTIQL1372: 'error' } }),
    );
    const failed = await runHere(strict, ['check', '--json']);
    expect(failed.status).toBe(1);
    const codes = (
      JSON.parse(failed.stdout) as { diagnostics: { code: string; severity: string }[] }
    ).diagnostics.filter((diagnostic) => diagnostic.code === 'TACTIQL1372');
    expect(codes.map((diagnostic) => diagnostic.severity)).toEqual(Array(6).fill('error'));
  });

  it('usage: each field the app fetches, the unused ones, the deprecated ones, and where it cannot tell', async () => {
    const copy = (name: string) => {
      const root = join(scratch, name);
      cpSync(join(here, '..', '..', 'compiler', 'test', 'fixtures', 'deprecated'), root, { recursive: true });
      writeFileSync(
        join(root, 'tactiql.config.json'),
        JSON.stringify({ schema: 'schema.graphql', snapshot: false, keys: { User: ['login'] } }),
      );
      return root;
    };
    const root = copy('usage');
    const user = await runHere(root, ['usage', 'User']);
    expect(user.status).toBe(0);
    expect(user.stdout).toBe(
      [
        "Fields fetched by this app's operations (1 type; other clients of the API are not seen):",
        '',
        'User',
        '  login  key, no read · 1 operation · deprecated',
        '  name   1 read in 1 module · 1 operation',
        '',
      ].join('\n'),
    );
    const deprecated = await runHere(root, ['usage', 'Todo', '--deprecated']);
    expect(deprecated.stdout).toContain(
      'Todo.title: Use `text`. (1 operation)\n  src/reads.tsx:4:11  title\n  src/reads.tsx:7:13  todo.title\n',
    );
    expect((await runHere(root, ['usage', 'Usr'])).status).toBe(2);
    expect((await runHere(root, ['usage', '--unused', '--deprecated'])).status).toBe(2);
    // With data handed to JSON.stringify whole: the list of unused fields is incomplete, and says so.
    const dumped = copy('usage-dump');
    writeFileSync(
      join(dumped, 'src', 'dump.tsx'),
      "import { startQuery } from './graphql';\n\nexport function Dump() {\n  const query = startQuery();\n  return <pre>{JSON.stringify(query.viewer)}</pre>;\n}\n",
    );
    const unused = await runHere(dumped, ['usage', '--unused']);
    expect(unused.status).toBe(1);
    expect(unused.stdout).toMatch(
      /^Incomplete: 1 place the compiler cannot follow may read fields of these types \(Not known, below\)\.\n/,
    );
    expect(unused.stdout).toContain('User\n  id      may be read at src/dump.tsx:5:');
    expect(unused.stdout).toContain(
      '\nNot known: 1 place where schema data goes that the compiler cannot follow; any field of these types may be read there:\n  src/dump.tsx:5:',
    );
    const json = await runHere(dumped, ['usage', '--unused', '--json']);
    expect(json.status).toBe(1);
    const answer = JSON.parse(json.stdout);
    expect(answer).toMatchObject({
      ok: false,
      scope: "fetched by this app's operations",
      incomplete: true,
      unused: [
        { type: 'Todo', field: 'author' },
        { type: 'User', field: 'id', mayBeReadAt: [0] },
      ],
    });
    expect(answer.notKnown).toEqual([
      expect.objectContaining({ file: 'src/dump.tsx', line: 5, code: 'TACTIQL1351', types: ['User'] }),
    ]);
    expect(
      answer.fetched.find((entry: { type: string; field: string }) => entry.type === 'User' && entry.field === 'login'),
    ).toEqual({
      // Dump's own query fetches the key too.
      type: 'User',
      field: 'login',
      reads: 0,
      modules: 0,
      operations: ['dump_DumpQuery', 'reads_PageQuery'],
      key: true,
      deprecated: 'No longer supported',
    });
  });

  it('why: a guard inside a fragment is named where the fragment tests it', async () => {
    const { json } = await tactiql('why', 'src/ArgItem.tsx:19:37', '--json');
    const query = json.operations.find(
      (inclusion: { operation: { name: string } }) => inclusion.operation.name === 'ArgListQuery',
    );
    expect(query.conditions).toEqual([
      [
        {
          variable: 'detailed',
          include: true,
          expr: '!!(props.detailed)',
          sources: [{ file: 'src/ArgItem.tsx', text: 'showAuthor', range: { start: position, end: position } }],
        },
      ],
    ]);
    expect(query.conditions[0][0].sources[0].range.start).toMatchObject({ line: 19, column: 8 });
    // The caller passes `todo.done`, which is known only once the data is in: always fetched.
    const rows = json.operations.find(
      (inclusion: { operation: { name: string } }) => inclusion.operation.name === 'ArgList_ArgRowsQuery',
    );
    expect(rows.conditions).toEqual([]);
  });

  it('why and print: what a callback reads lands where the component it is passed to calls it', async () => {
    // `t.done` in the callback List passes to Row as onSelect.
    const { status, json } = await tactiql('why', 'src/callbacks/List.tsx:10:82', '--json');
    expect(status).toBe(0);
    expect(json.read).toMatchObject({ field: 'done', text: 't.done' });
    expect(json.landings).toEqual([
      {
        root: { kind: 'fragment', name: 'callbacks_List_onSelect_t', file: 'src/callbacks/List.tsx' },
        on: 'Todo',
        field: 'done',
        key: 'done',
        path: ['done'],
      },
    ]);
    expect(json.operations).toEqual([
      {
        operation: {
          name: 'callbacks_ListQuery',
          kind: 'query',
          id: expect.any(String),
          file: 'src/callbacks/List.tsx',
        },
        via: ['callbacks_Row_todo', 'callbacks_List_onSelect_t'],
        path: [expect.stringMatching(/^todos_/), 'done'],
        conditions: [],
        bound: {
          steps: [
            {
              path: [expect.stringMatching(/^todos_/)],
              field: 'todos',
              label: 'todos(limit: 10)',
              limit: 10,
              by: 'argument',
            },
          ],
          atMost: 10,
        },
        limits: 'up to 10 todos',
      },
    ]);
    // Callers' callbacks are merged into the query of the component that calls them.
    const { stdout } = await tactiql('print', 'src/callbacks/Picker.tsx', 'src/callbacks/pickers.tsx');
    expect(stdout).toContain(
      '# merges pickers_PickDone_onPick_todo from src/callbacks/pickers.tsx (PickDone, what Picker passes to onPick) into PickerQuery',
    );
    expect(stdout).toContain(
      '# pickers_PickDone_onPick_todo in src/callbacks/pickers.tsx (merged where Picker calls onPick: its fields are in PickerQuery; not sent as a fragment)',
    );
    const printed = (await tactiql('print', 'src/callbacks/pickers.tsx', '--json')).json;
    expect(printed.fragments[0]).toMatchObject({
      name: 'pickers_PickDone_onPick_todo',
      calledBy: { function: 'Picker', as: 'onPick' },
      into: ['PickerQuery'],
      sent: [],
    });
  });

  it('print and why: what readers of a context read, merged into the query of every provider', async () => {
    const { stdout } = await tactiql('print', 'src/context/App.tsx');
    expect(stdout).toContain(
      '# merges Header_ViewerContext_viewer from src/context/Header.tsx (Header, read through ViewerContext) into AppQuery\n',
    );
    expect(stdout).toContain(
      '# merges Menu_Badge_ViewerContext_viewer from src/context/Menu.tsx (Badge, read through ViewerContext) into AppQuery\n',
    );
    // A reader's ambient argument, computed where the provider's query starts.
    expect(stdout).toContain(
      "# $size: Int! = locale.value === 'en' ? 32 : 48 (ambient, read in src/context/Header.tsx)\n",
    );
    // As the query computes it, by the names the modules export; the reader's own text too, when it differs.
    expect((await tactiql('print', 'src/context/renamed/renamed.tsx')).stdout).toContain(
      '# $locale: String = useContext(Locale) (ambient, read as `locale` in src/context/renamed/renamed.tsx)\n',
    );
    const reader = await tactiql('print', 'src/context/Header.tsx');
    expect(reader.stdout).toContain(
      '(read through ViewerContext, merged into the query of every provider: its fields are in AppQuery; not sent as a fragment)',
    );
    expect((await tactiql('print', 'src/context/Header.tsx', '--json')).json.fragments[0]).toMatchObject({
      context: 'ViewerContext',
      into: ['AppQuery'],
    });
    // why names the provider's operation.
    const why = (await tactiql('why', 'src/context/Header.tsx:9:25', '--json')).json;
    expect(why.operations).toEqual([
      expect.objectContaining({
        operation: expect.objectContaining({ name: 'AppQuery', file: 'src/context/App.tsx' }),
      }),
    ]);
  });

  it('print and why: a nested feed read again by the path each parent took', async () => {
    const { stdout } = await tactiql('print', 'src/derived/derived.tsx');
    // The feed's own pages operation is never sent; each query that selects page one has its own.
    expect(stdout).toContain(
      '# derived_DerivedTodos_feedPagesQuery (query) in src/derived/derived.tsx\n# never sent\n',
    );
    expect(stdout).toContain(
      '# its pages operations: derived_AfterBoard_DerivedTodos_feedPagesQuery, derived_NamedBoard_DerivedTodos_feedPagesQuery, ',
    );
    expect(stdout).toContain(
      '# page one comes with derived_NamedBoardQuery; Board through the path board(name: $name)\n',
    );
    expect(stdout).toContain(
      '# page one comes with derived_PinnedBoardQuery; Board through the path pinned on Board\n',
    );
    // A variable of the parent's, renamed: its value is the one the parent's request was sent with.
    expect(stdout).toContain('# $after_: String! = $after of derived_AfterBoardQuery\n');
    const { json } = await tactiql('print', 'src/derived/derived.tsx', '--json');
    const named = (name: string) => json.operations.find((operation: { name: string }) => operation.name === name);
    expect(named('derived_DerivedTodos_feedPagesQuery')).toMatchObject({
      sent: false,
      routes: expect.arrayContaining(['derived_NamedBoard_DerivedTodos_feedPagesQuery']),
    });
    expect(named('derived_NamedBoard_DerivedTodos_feedPagesQuery')).toMatchObject({
      firstPageWith: 'derived_NamedBoardQuery',
      refetch: { type: 'Board', via: 'path', path: 'board(name: $name)' },
    });
    // why names the pages operation of every route, at the path to its entity.
    const why = (await tactiql('why', 'src/derived/derived.tsx:10:75', '--json')).json;
    expect(why.operations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          operation: expect.objectContaining({ name: 'derived_ViewerBoard_DerivedTodos_feedPagesQuery' }),
          path: ['viewer', 'board', 'todoPages_2e050dfb', 'edges', 'node', 'text'],
        }),
      ]),
    );
  });

  it("print: what modules read from a live query, merged into its definition's query", async () => {
    const live = join(here, '..', '..', 'compiler', 'test', 'fixtures', 'live');
    const liveConfig = join(scratch, 'tactiql.live.config.json');
    writeFileSync(
      liveConfig,
      JSON.stringify({ root: live, schema: 'schema.graphql', backend: 'typescript', signals: true }),
    );
    const run = async (...args: string[]) => {
      const full = [...args, '--config', liveConfig];
      return answer(full, inProcess ? await runHere(live, full) : runProcess(live, full));
    };
    const { stdout } = await run('print', 'src/queries.ts');
    expect(stdout).toContain(
      '# merges Detail_todo from src/Detail.tsx (Detail, what it reads from todo, a live query of the definition todoQuery) into queries_todoQueryQuery\n',
    );
    expect(stdout).toContain(
      '# merges Header_current from src/Header.tsx (Header, what it reads from todo, a live query of the definition todoQuery) into queries_todoQueryQuery\n',
    );
    const reader = await run('print', 'src/Header.tsx', '--json');
    expect(reader.json.fragments[0]).toMatchObject({
      name: 'Header_current',
      live: 'todo',
      definition: true,
      mergedInto: 'todoQuery',
    });
    const why = (await run('why', 'src/Header.tsx:5:77', '--json')).json;
    expect(why.operations).toEqual([
      expect.objectContaining({
        operation: expect.objectContaining({ name: 'queries_todoQueryQuery', file: 'src/queries.ts' }),
      }),
    ]);
    // A component that reads the live query itself: the fixture to put in it, for a test.
    expect((await run('print', '--fixture', 'Header')).stdout).toBe(
      "// Header_current in src/Header.tsx\nmockLive(current, mock<Todo>({ id: '1' }))\n",
    );
    // A definition that returns an object: a mock of each member, with what the components it renders read of it themselves.
    expect((await run('print', '--fixture', 'Dashboard')).stdout).toBe(
      '// dashboard_Dashboard_dashboard_todo in src/dashboard.tsx, with what Greeting (src/dashboard.tsx), Done (src/dashboard.tsx) read of it itself\n' +
        "mockLive(dashboard, { todo: mock<Todo>({ text: 'text', done: false }), me: mock<User>({ name: 'name' }) })\n",
    );
  });

  it('print --fixture: a screen whose queries run on a module-level connect(client), and how a test gives that client the fixture, as code', async () => {
    const live = join(here, '..', '..', 'compiler', 'test', 'fixtures', 'live');
    const liveConfig = join(scratch, 'tactiql.live.config.json');
    writeFileSync(
      liveConfig,
      JSON.stringify({ root: live, schema: 'schema.graphql', backend: 'typescript', signals: true }),
    );
    const run = async (...args: string[]) => {
      const full = [...args, '--config', liveConfig];
      return answer(full, inProcess ? await runHere(live, full) : runProcess(live, full));
    };
    // A client made once: no Provider reaches it, so it becomes a signal the test sets.
    expect((await run('print', 'src/liveErrors.tsx', '--fixture', 'Inside')).stdout).toContain(
      '// src/liveErrors.tsx runs on api = connect(client), made once, which no Provider reaches: hold the client in a signal ' +
        "(in src/client.ts: export const client = signal(new Client({ ... }))), and the test sets it\n// import { client } from './client';\n// client.value = mockClient(fixture);\n",
    );
    // A computed client: a test cannot set it, and no code says it can.
    const computed = (await run('print', 'src/session.tsx', '--fixture', 'Inside')).stdout;
    expect(computed).toContain(
      '// src/session.tsx runs on api = connect(session), computed from other signals, which a test cannot set: the test sets what session computes from, or session becomes a signal it sets\n',
    );
    expect(computed).not.toContain('session.value =');
    const { json } = await run('print', 'src/liveErrors.tsx', '--fixture', 'Inside', '--json');
    expect(json.screen.clients).toEqual([
      { file: 'src/liveErrors.tsx', api: 'api', client: 'client', declaredIn: 'src/client.ts', holds: 'value' },
    ]);
    // A signal (examples/rick-and-morty): the test sets it.
    const rick = join(here, '..', '..', '..', 'examples', 'rick-and-morty');
    const args = ['print', '--fixture', 'App'];
    const signal = answer(args, inProcess ? await runHere(rick, args) : runProcess(rick, args)).stdout;
    expect(signal).toContain(
      "// src/queries.ts runs on api = connect(client), a signal of the client: the test sets it\n// import { client } from './client';\n// client.value = mockClient(fixture);\n",
    );
    // A screen whose queries run on the api of its Provider: no such line.
    expect((await tactiql('print', 'src/context/consumers/Named.tsx', '--fixture', 'App')).stdout).not.toContain(
      ' runs on ',
    );
  });

  it('print <mutation>: which mounted queries the document cache asks again after it, one line per query, and the same as data', async () => {
    const { stdout } = await tactiql('print', 'src/mutations.tsx');
    expect(stdout).toContain("# after addTodo, with urql's document cache (mounted queries):\n");
    // A User is in the result only where its data has one (QA9 #10): the request log lists the query under skipped otherwise.
    expect(stdout).toContain(
      '#   TodoListQuery: asked again: list of Todo; when the result names a User: link to User from Todo\n',
    );
    expect(stdout).toContain('#   ArgEdge_EdgeQuery: updated from the result\n');
    expect(stdout).toMatch(/#   \(\d+ other queries hold none of its types: never asked again\)\n/);
    // One run for both files: each run analyses the whole fixture app.
    const { json } = await tactiql('print', 'src/mutations.tsx', 'src/TodoList.tsx', '--json');
    const named = (name: string) => json.operations.find((operation: { name: string }) => operation.name === name);
    const mutation = named('mutations_onSubmit_addTodoMutation');
    expect(mutation.afterMutation).toMatchObject({ cache: 'document', others: expect.any(Number) });
    expect(mutation.afterMutation.queries).toContainEqual({
      query: 'TodoListQuery',
      outcome: 'asked',
      why: [
        { rule: 'list of Todo', type: 'Todo' },
        { rule: 'link to User from Todo', type: 'User', when: 'when the result names a User' },
      ],
    });
    expect(named('TodoListQuery')).toMatchObject({ open: ['[Todo]', 'User from Todo.author'] });
  });

  it('print <mutation>: the fields its patch writes, and the queries that read each', async () => {
    // The optimistic values' fixtures (packages/compiler/test/fixtures/optimistic): patch beside any mutation.
    const optimistic = join(here, '..', '..', 'compiler', 'test', 'fixtures', 'optimistic');
    const own = join(scratch, 'optimistic.config.json');
    writeFileSync(
      own,
      JSON.stringify({ root: optimistic, schema: 'schema.graphql', backend: 'typescript', mutationResults: 'shared' }),
    );
    const args = ['print', 'PatchOption_updateTodoMutation2', 'PatchOption_clearCompleted', '--config', own];
    const { stdout } = answer(args, inProcess ? await runHere(optimistic, args) : runProcess(optimistic, args));
    expect(stdout).toContain(
      '# patch of updateTodo: shown while it runs, taken back if it fails; on success the queries that show a field it writes are asked again\n' +
        // ChoicesQuery is asked again for its list whatever the result carries: the result does not carry done for it.
        '#   Todo.done: read by ChoicesQuery\n' +
        '#   Query.openCount: read by PatchOptionQuery, PatchRefetchQuery, PatchSpreadQuery, PatchUndefinedQuery\n',
    );
    expect(stdout).toContain('#   Todo.commentCount: read by no query, so it changes nothing on screen\n');
    // A query mounted later: older per type for the result's objects, per field for what patch writes beside it.
    expect(stdout).toContain(
      '# a query not mounted when it succeeds that can hold Team or Todo or User, or reads Query.openCount asks once when it next mounts ' +
        'with a cached result from before it\n',
    );
    const json = answer(
      [...args, '--json'],
      inProcess ? await runHere(optimistic, [...args, '--json']) : runProcess(optimistic, [...args, '--json']),
    ).json;
    const mutation = json.operations.find(
      (operation: { name: string }) => operation.name === 'PatchOption_updateTodoMutation2',
    );
    // Team and User the result names by key alone: print counts them when there are more than a few.
    expect(mutation.laterMount).toEqual({
      types: ['Team', 'Todo', 'User'],
      fields: ['Query.openCount'],
      keyOnly: ['Team', 'User'],
    });
    // A field no query reads makes nothing older.
    expect(
      json.operations.find((operation: { name: string }) => operation.name === 'PatchOption_clearCompletedMutation')
        .laterMount,
    ).toBeUndefined();
    expect(mutation.patch).toEqual([
      expect.objectContaining({ field: 'Todo.done', queries: ['ChoicesQuery'], carried: false }),
      expect.objectContaining({
        field: 'Query.openCount',
        queries: ['PatchOptionQuery', 'PatchRefetchQuery', 'PatchSpreadQuery', 'PatchUndefinedQuery'],
        carried: false,
      }),
    ]);
    // Each reader, and whether it is asked again.
    expect(mutation.patch.map((reach: { asks: { asked: string }[] }) => reach.asks.map((ask) => ask.asked))).toEqual([
      ['yes'],
      ['yes', 'yes', 'yes', 'yes'],
    ]);
  });

  it("print <subscription> --fields: a field the list's rows read is there for the list an insert puts each event into", async () => {
    const optimistic = join(here, '..', '..', 'compiler', 'test', 'fixtures', 'optimistic');
    const own = join(scratch, 'optimistic.config.json');
    writeFileSync(own, JSON.stringify({ root: optimistic, schema: 'schema.graphql', backend: 'typescript' }));
    const args = ['print', 'Events_todoAddedSubscription', '--json', '--fields', '--config', own];
    const { json } = answer(args, inProcess ? await runHere(optimistic, args) : runProcess(optimistic, args));
    const rows = json.operations[0].fields as { path: string; because: unknown[] }[];
    expect(rows.find((row) => row.path === 'todoAdded.author.name')?.because).toEqual([
      { kind: 'optimistic', list: 'query.todos({ limit: 1361 })' },
    ]);
    const text = answer(
      ['print', 'Events_todoAddedSubscription', '--fields', '--config', own],
      inProcess
        ? await runHere(optimistic, ['print', 'Events_todoAddedSubscription', '--fields', '--config', own])
        : runProcess(optimistic, ['print', 'Events_todoAddedSubscription', '--fields', '--config', own]),
    ).stdout;
    expect(text).toMatch(/\bname  # selected for query\.todos\(\{ limit: 1361 \}\)/);
  });

  it("print <mutation>: a patch's nested object with key fields reaches the queries that read it (QA #18)", async () => {
    const optimistic = join(here, '..', '..', 'compiler', 'test', 'fixtures', 'optimistic');
    const own = join(scratch, 'optimistic.config.json');
    writeFileSync(own, JSON.stringify({ root: optimistic, schema: 'schema.graphql', backend: 'typescript' }));
    const args = ['print', 'NestedPatch_updateTodoMutation', '--json', '--config', own];
    const { json } = answer(args, inProcess ? await runHere(optimistic, args) : runProcess(optimistic, args));
    const patches = Object.fromEntries(
      json.operations.map((operation: { name: string; patch: unknown }) => [operation.name, operation.patch]),
    );
    // The author is the viewer: NestedPatchQuery reads its name, though it reads no todo's author.
    const reaches = (name: string) =>
      Object.fromEntries(
        (patches[name] as { field: string; queries: string[] }[]).map((reach) => [reach.field, reach.queries]),
      );
    expect(Object.keys(reaches('NestedPatch_updateTodoMutation'))).toEqual(['Todo.author', 'User.name']);
    expect(reaches('NestedPatch_updateTodoMutation')['User.name']).toContain('NestedPatchQuery');
    expect(reaches('NestedPatch_updateTodoMutation')['Todo.author']).not.toContain('NestedPatchQuery');
    // Two deep, and a list of patches with one nested.
    expect(Object.keys(reaches('NestedPatch_updateTodoMutation2'))).toEqual([
      'Todo.related',
      'Todo.author',
      'User.name',
    ]);
    expect(reaches('NestedPatch_updateTodoMutation2')['User.name']).toContain('NestedPatchQuery');
    expect(Object.keys(reaches('NestedPatch_updateTodoMutation3'))).toEqual(['Todo.done', 'Todo.author', 'User.email']);
  });

  it('print <mutation>: what refetch says is asked again after a patch, false, [], a type, or a variable (QA #19)', async () => {
    const optimistic = join(here, '..', '..', 'compiler', 'test', 'fixtures', 'optimistic');
    const own = join(scratch, 'optimistic.config.json');
    writeFileSync(own, JSON.stringify({ root: optimistic, schema: 'schema.graphql', backend: 'typescript' }));
    const args = ['print', 'PatchRefetch_clearCompleted', '--config', own];
    const { stdout } = answer(args, inProcess ? await runHere(optimistic, args) : runProcess(optimistic, args));
    const readers = 'PatchOptionQuery, PatchRefetchQuery, PatchSpreadQuery, PatchUndefinedQuery';
    // refetch: false: nothing, and the patch stays until a later request answers.
    expect(stdout).toContain(
      '# after clearCompleted: refetch: false, so no query is asked again\n' +
        '# patch of clearCompleted: shown while it runs, taken back if it fails; refetch: false, so none is asked again: what it writes shows ' +
        'until a request sent after the mutation answers for each query (refetch(query), a poll, new variables)\n' +
        `#   Query.openCount: read by ${readers}\n`,
    );
    expect(stdout).toContain('# after clearCompleted: refetch: [], so no query is asked again\n');
    // A type: the queries that can hold one, each reader by what it holds.
    expect(stdout).toContain(
      "#   Query.openCount: read by PatchOptionQuery (asked again: refetch: ['Todo'] names Todo), " +
        "PatchRefetchQuery (not asked again: it holds none of the types refetch: ['Todo'] names), ",
    );
    // A variable: may be, and on what it depends.
    expect(stdout).toContain(
      `#   Query.openCount: read by ${readers} (may be asked again: refetch is \`refetch\`, decided when the call runs: ` +
        'asked unless it is false or a list of types the query cannot hold)\n',
    );
    const json = answer(
      [...args, '--json'],
      inProcess ? await runHere(optimistic, [...args, '--json']) : runProcess(optimistic, [...args, '--json']),
    ).json;
    const first = json.operations.find(
      (operation: { name: string }) => operation.name === 'PatchRefetch_clearCompletedMutation',
    );
    expect(first.refetch).toEqual({ kind: 'false' });
    expect(first.patch[0].asks.map((ask: { asked: string }) => ask.asked)).toEqual(['no', 'no', 'no', 'no']);
  });

  it("print <mutation>: a call with remove says the queries that hold the removed object may be asked again, in the request log's words", async () => {
    const optimistic = join(here, '..', '..', 'compiler', 'test', 'fixtures', 'optimistic');
    const own = join(scratch, 'optimistic.config.json');
    writeFileSync(own, JSON.stringify({ root: optimistic, schema: 'schema.graphql', backend: 'typescript' }));
    const args = ['print', 'PatchOption_deleteTodoMutation', '--config', own];
    const { stdout } = answer(args, inProcess ? await runHere(optimistic, args) : runProcess(optimistic, args));
    expect(stdout).toContain(
      "# the call removes Todo: a query that holds the removed object is asked again (request log: 'Todo removed')\n",
    );
    const json = answer(
      [...args, '--json'],
      inProcess ? await runHere(optimistic, [...args, '--json']) : runProcess(optimistic, [...args, '--json']),
    ).json;
    const [operation] = json.operations;
    expect(operation.removes).toEqual(['Todo']);
    // Whether it holds the removed todo is the data's: may. A reader of the patched count: yes.
    expect(operation.asks.find((ask: { query: string }) => ask.query === 'ThreadQuery')).toEqual({
      query: 'ThreadQuery',
      asked: 'may',
      why: ['Todo removed (when it holds the todo the call removes)'],
    });
    expect(operation.asks.find((ask: { query: string }) => ask.query === 'PatchOptionQuery')).toEqual({
      query: 'PatchOptionQuery',
      asked: 'yes',
      why: ['patch writes Query.openCount'],
    });
  });

  it('print: comments why each field no read selected is there, which is never sent', async () => {
    const { stdout } = await tactiql('print', 'src/executors/lists.tsx');
    expect(stdout).toContain(
      'mutation lists_Plain_saveTodoMutation($id: ID!) {\n  saveTodo(input: {id: $id, text: "a"}) {  # the call\n    __typename\n    todo {  # for the cache\n',
    );
    expect(stdout).toContain('      done  # in an optimistic value\n');
    expect(stdout).toContain(
      '}\n# why each field: pnpm exec tactiql print lists_Plain_saveTodoMutation --json --fields\n',
    );
    const { json } = await tactiql('print', 'src/executors/lists.tsx', '--json');
    expect(JSON.stringify(json)).not.toContain('# for other queries');
    expect(json.operations[0].fields).toBeUndefined();
  });

  it('print --json --fields: why each field is there, joined to why --brief rows on operation, path and when', async () => {
    // By name, the modules that can make the name are analysed: errors elsewhere in the fixture app are not its business.
    const { status, json } = await tactiql('print', 'conditions_ConditionalQuery', '--json', '--fields');
    expect(status).toBe(0);
    expect(json.ok).toBe(true);
    expect(json.errors).toEqual(expect.any(Number));
    expect(json.operations.map((operation: { name: string }) => operation.name)).toEqual([
      'conditions_ConditionalQuery',
    ]);
    const [operation] = json.operations;
    type Row = {
      path: string;
      on: string;
      field: string;
      when?: string;
      because: { kind: string; file?: string; line?: number; column?: number }[];
    };
    const rows: Row[] = operation.fields;
    for (const row of rows) {
      expect(Object.keys(row).filter((key) => key !== 'when')).toEqual(['path', 'on', 'field', 'because']);
      expect(row.because.length).toBeGreaterThan(0);
    }
    // Every `why --brief` row of the operation is a field row: same path and when, the read among its reasons.
    let joined = 0;
    for (const line of [9, 10, 11]) {
      for (const read of (await tactiql('why', `src/conditions.tsx:${line}`, '--brief', '--json')).json.reads) {
        if (read.operation !== 'conditions_ConditionalQuery') continue;
        const row = rows.find((each) => each.path === read.path);
        expect(row, read.path).toBeDefined();
        expect(row!.when).toBe(read.when);
        expect(row!.because).toContainEqual(
          expect.objectContaining({ kind: 'read', file: 'src/conditions.tsx', line, column: read.column }),
        );
        joined++;
      }
    }
    expect(joined).toBeGreaterThanOrEqual(3);
    expect(rows.find((row) => row.field === '__typename')!.because).toEqual([{ kind: 'typename' }]);
    // A guard the query could not keep: fetched whatever it says, and the text says how many.
    const guarded = (await tactiql('print', 'policy_UndecidedQuery', '--json', '--fields')).json.operations[0]
      .fields as Row[];
    expect(guarded.find((row) => row.path === 'viewer')!.because).toContainEqual(
      expect.objectContaining({
        kind: 'read',
        ignoredGuard: { text: 'isTokenValid()', file: 'src/policy.tsx', line: 36, column: 10, why: 'a call' },
      }),
    );
    expect((await tactiql('print', 'policy_UndecidedQuery')).stdout).toContain(
      '# 2 fields are fetched whatever their guard says:\n#   fetched whatever "isTokenValid()" says (a call, src/policy.tsx:36): 2 fields\n',
    );
  });

  it('print --fields: exits 1 only when the operation asked for could not be built', async () => {
    // An error in the operation's own module: the answer would be about a document that is not right.
    const broken = await tactiql('print', 'argBindingErrors_ReassignedQuery', '--json', '--fields');
    expect(broken.status).toBe(1);
    expect(broken.json.ok).toBe(false);
    expect(
      broken.json.diagnostics.some(
        (diagnostic: { file: string; severity: string }) =>
          diagnostic.file === 'src/argBindingErrors.tsx' && diagnostic.severity === 'error',
      ),
    ).toBe(true);
    // A name no operation's contains is a usage error, as a path that is not there (exit 2), with or without --fields.
    expect(await tactiql('print', 'noSuchOperationAnywhere', '--json', '--fields')).toMatchObject({
      status: 2,
      json: { ok: false, operations: [], diagnostics: [{ code: 'usage' }] },
    });
    // Text, the same rule: the document and why.
    const text = await tactiql('print', 'conditions_ConditionalQuery', '--fields');
    expect(text.status).toBe(0);
    expect(text.stdout).toContain(
      '# why each field: pnpm exec tactiql print conditions_ConditionalQuery --json --fields\n',
    );
    // Without --fields the rule is the same since a name is answered from the modules that can make it:
    // the fixture app's errors in other modules do not fail it, an error in its own module does.
    expect((await tactiql('print', 'conditions_ConditionalQuery', '--json')).status).toBe(0);
    expect((await tactiql('print', 'argBindingErrors_ReassignedQuery', '--json')).status).toBe(1);
  });

  it('print: a fragment as its operations send it, and where each merged fragment landed', async () => {
    // callbacks_Row_todo spreads what List's callback reads (`t.done`); the spread is merged into it.
    const { stdout } = await tactiql('print', 'src/callbacks/Row.tsx', 'src/callbacks/List.tsx');
    expect(stdout).toContain(
      '# merges callbacks_List_onSelect_t from src/callbacks/List.tsx (List, what Row passes to onSelect) into callbacks_Row_todo\n',
    );
    expect(stdout).toContain(
      '# callbacks_Row_todo in src/callbacks/Row.tsx, as callbacks_ListQuery sends it\nfragment callbacks_Row_todo on Todo {\n  __typename\n  done\n  id\n  text\n}',
    );
    expect(stdout).not.toContain('...callbacks_List_onSelect_t');
    const { json } = await tactiql('print', 'src/callbacks/Row.tsx', '--json');
    const row = json.fragments.find((fragment: { name: string }) => fragment.name === 'callbacks_Row_todo');
    expect(row.document).toContain('...callbacks_List_onSelect_t');
    expect(row.sent).toEqual([{ document: expect.stringContaining('  done\n'), operations: ['callbacks_ListQuery'] }]);
    const list = (await tactiql('print', 'src/callbacks/List.tsx', '--json')).json.operations.find(
      (operation: { name: string }) => operation.name === 'callbacks_ListQuery',
    );
    expect(list.fragments).toContainEqual(
      expect.objectContaining({ name: 'callbacks_List_onSelect_t', merged: true, into: ['callbacks_Row_todo'] }),
    );
  });

  it('print: when a query is not sent, in the terms of the source', async () => {
    const { stdout } = await tactiql('print', 'src/policy.tsx');
    expect(stdout).toContain('# not sent when !signedIn\nquery policy_SignedQuery($signedIn: Boolean!) {');
    expect(stdout).toContain('# not sent when !a && !b\nquery policy_EitherQuery(');
    expect(stdout).toContain('# not sent when !enabled\nquery policy_Feed_feedPagesQuery(');
    const { json } = await tactiql('print', 'src/policy.tsx', '--json');
    const sent = Object.fromEntries(
      json.operations.map((operation: { name: string; notSentWhen?: string }) => [
        operation.name,
        operation.notSentWhen,
      ]),
    );
    expect(sent).toMatchObject({
      policy_SignedQuery: '!signedIn',
      policy_SpreadQuery: '!show',
      policy_AlwaysQuery: undefined,
      policy_UndecidedQuery: undefined,
    });
  });

  it('why: an untraceable read says which hop could not be followed', async () => {
    const { status, json } = await tactiql('why', 'src/errors.ts:7:15', '--json');
    expect(status).toBe(1);
    expect(json.kind).toBe('untraced');
    expect(json.read).toMatchObject({ field: 'text', text: 'todo.text' });
    expect(json.untraced).toEqual({ text: 'todo', line: 7, column: 10 });
    expect(json.landings).toEqual([]);
    expect(json.diagnostics.map((diagnostic: { code: string }) => diagnostic.code)).toEqual(['TACTIQL1001']);
  });

  it('why: a read through a value typed any says it is not followed and names the diagnostic; a line past the end is a usage error', async () => {
    const untyped = await tactiql('why', 'src/definitions/anyErrors.tsx:25');
    expect(untyped.stdout).toContain(
      'src/definitions/anyErrors.tsx:25:13: todo.text: not followed: "todo" is typed any where it is declared (TACTIQL1160 at 24:25), ' +
        'so the fields read from it are not fetched. Type it as that diagnostic says: pnpm exec tactiql check shows it.\n',
    );
    expect(untyped.stdout).toContain(
      'src/definitions/anyErrors.tsx:25:27: todo.done: not followed: "todo" is typed any where it is declared (TACTIQL1160 at 24:25)',
    );
    expect((await tactiql('why', 'src/definitions/anyErrors.tsx:25', '--json')).json.untyped).toEqual([
      { line: 25, column: 13, text: 'todo.text', name: 'todo', code: 'TACTIQL1160', at: { line: 24, column: 25 } },
      { line: 25, column: 27, text: 'todo.done', name: 'todo', code: 'TACTIQL1160', at: { line: 24, column: 25 } },
    ]);
    const past = await tactiql('why', 'src/errors.ts:99');
    expect(past.status).toBe(2);
    expect(past.stderr).toContain('src/errors.ts has 18 lines: line 99 is past its end.');
  });

  it('why --brief: one row per read and operation; an untraced read names where the data was lost', async () => {
    const { status, json } = await tactiql('why', 'src/TodoItem.tsx:4', '--brief', '--json');
    expect(status).toBe(0);
    expect(json.reads).toContainEqual({
      line: 4,
      column: 22,
      text: 'user.name',
      kind: 'read',
      operation: 'TodoListQuery',
      path: expect.stringMatching(/^todos_[0-9a-f]+\.author\.name$/),
    });
    // `when`: in an operation that spreads TodoItem under a condition (conditions.tsx).
    for (const row of json.reads)
      expect(
        Object.keys(row)
          .filter((key) => key !== 'when')
          .sort(),
      ).toEqual(['column', 'kind', 'line', 'operation', 'path', 'text']);
    expect(json.reads).toContainEqual(
      expect.objectContaining({ operation: 'conditions_ConditionalQuery', when: '($showAuthor) or ($details)' }),
    );
    const lost = await tactiql('why', 'src/soundness/lossErrors.ts:26', '--brief', '--json');
    expect(lost.status).toBe(1);
    expect(lost.json.reads).toEqual([
      {
        line: 26,
        column: 21,
        text: 'ranked[0]!.done',
        kind: 'untraced',
        operation: null,
        path: null,
        lost: { file: 'src/soundness/lossSource.ts', text: 'rank(todos)', line: 8, column: 20 },
      },
    ]);
    const human = await tactiql('why', 'src/soundness/lossErrors.ts:11', '--brief');
    expect(human.stdout).toBe("11:21  sorted[0]!.text  untraced  lost at 10:18 sortBy(todos, 'text')\n");
    expect((await tactiql('why', 'src/soundness/lossErrors.ts:11')).stdout).toContain(
      `It is lost at "sortBy(todos, 'text')" (10:18)`,
    );
    // Through several variables after the call that lost it: the call, not the last of them.
    expect((await tactiql('why', 'src/cascade/hops.ts:12', '--brief')).stdout).toBe(
      "12:17  picked.text  untraced  lost at 8:18 bucket(todos, (todo) => (todo.done ? 'done' : 'open'))\n",
    );
  });

  it('why: an argument expression says which variable of which operation it is, and what computes it', async () => {
    const { json } = await tactiql('why', 'src/variables.ts:29:58', '--json');
    expect(json.arguments).toEqual([
      {
        text: 'props.done ?? false',
        line: 29,
        column: 53,
        root: { kind: 'operation', name: 'variables_namedQuery' },
        argument: 'filter.done',
        variable: { name: 'filter_done', type: 'Boolean', expr: 'props.done ?? false' },
      },
    ]);
    // On a line, every argument of each read; constants are folded into the document.
    expect((await tactiql('why', 'src/variables.ts:29')).stdout).toContain(
      '29:27 PAGE + 1 (argument offset): a constant, written into the document of operation variables_namedQuery as 6',
    );
    expect((await tactiql('why', 'src/variables.ts:32', '--brief')).stdout).toBe(
      '32:11  query.search  read  variables_namedQuery data.search_1a8b33e9\n' +
        '32:26  `${PREFIX}-${props.size}`  argument  variables_namedQuery $text = `${PREFIX}-${props.size}`\n',
    );
  });

  it('print --fixture: the object a component reads, with the fragments of its children, as a mock() call', async () => {
    expect((await tactiql('print', '--fixture', 'Shell')).stdout).toBe(
      "// Card_Shell_todo in src/testing/Card.tsx\nmock<Todo>({ text: 'text', comments: [{ body: 'body' }] })\n",
    );
    const { json } = await tactiql('print', '--fixture', 'TodoItem', '--json');
    expect(json.fixtures).toEqual([
      {
        component: 'TodoItem',
        fragment: 'TodoItem_todo',
        file: 'src/TodoItem.tsx',
        on: 'Todo',
        code: "mock<Todo>({ author: { name: 'name' }, text: 'text', done: false })",
        parameter: { index: 0, property: 'todo' },
      },
    ]);
    expect((await tactiql('print', '--fixture', 'Nothing')).status).toBe(2);
  });

  it('print --fixture: a list prop as a list, with a callback written in the component folded into it', async () => {
    expect((await tactiql('print', '--fixture', 'Rows')).stdout).toBe(
      "// printed_Rows_todos in src/testing/printed.tsx, todos is a list\n[mock<Todo>({ text: 'text', author: { name: 'name' } })]\n",
    );
    expect((await tactiql('print', '--fixture', 'Rows', '--json')).json.fixtures).toEqual([
      expect.objectContaining({ parameter: { index: 0, property: 'todos' }, list: 1 }),
    ]);
  });

  it('print --fixture: a screen that starts queries, there and in what it renders, as the mockClient() call that answers them', async () => {
    const { stdout } = await tactiql('print', 'src/context/consumers/Named.tsx', '--fixture', 'App');
    expect(stdout).toMatchInlineSnapshot(`
      "// App in src/context/consumers/Named.tsx starts Named_AppQuery: <Provider value={mockClient(fixture)}><App /></Provider>, or connect(mockClient(fixture)) where it gets its api
      // import { mockClient, type ClientFixture } from '../../graphql.testing';
      const fixture = { query: { viewer: { avatar: 'avatar', id: '1', todos: [{ id: '1' }], name: 'name' } } } satisfies ClientFixture;
      "
    `);
    const { json } = await tactiql('print', 'src/context/narrowed/narrowed.tsx', '--fixture', 'Abstract', '--json');
    expect(json.fixtures).toEqual([]);
    expect(json.screen).toEqual(
      expect.objectContaining({
        component: 'Abstract',
        file: 'src/context/narrowed/narrowed.tsx',
        import: "import { mockClient } from '../../graphql.testing';",
      }),
    );
    expect(json.screen.code).toContain("__typename: '");
    // The same object as a const: satisfies keeps its literal types (the `__typename` above).
    expect(json.screen.const).toBe(
      `const fixture = ${json.screen.code.slice('mockClient('.length, -1)} satisfies ClientFixture;`,
    );
    // Another module's function of the same name is another screen: the first is printed, the others named; files choose.
    expect((await tactiql('print', '--fixture', 'App')).stdout).toContain('// also a screen of this name in ');
    expect((await tactiql('print', '--fixture', 'App', '--json')).json.screen.others).toContain(
      'src/context/consumers/Named.tsx',
    );
    expect((await tactiql('print', 'src/TodoItem.tsx', '--fixture', 'App')).status).toBe(2);
  });

  it('print --fixture --type: a value of an interface or union printed as the object type asked for', async () => {
    expect((await tactiql('print', '--fixture', 'Union')).stdout).toBe(
      "// printedFixtures_Union_item in src/soundness/printedFixtures.ts\nmock<SearchResult>({ __typename: 'Todo' /* or User: --type User */, text: 'text' })\n",
    );
    expect((await tactiql('print', '--fixture', 'Union', '--type', 'User')).stdout).toBe(
      "// printedFixtures_Union_item in src/soundness/printedFixtures.ts\nmock<SearchResult>({ __typename: 'User' /* or Todo: --type Todo */, name: 'name' })\n",
    );
    expect((await tactiql('print', '--fixture', 'Union', '--json')).json.fixtures[0].types).toEqual(['Todo', 'User']);
    const wrong = await tactiql('print', '--fixture', 'Union', '--type', 'Comment');
    expect([wrong.status, wrong.stderr]).toEqual([
      2,
      expect.stringContaining('no interface or union value Union reads can be a Comment. It can be: Todo, User.'),
    ]);
    const near = await tactiql('print', '--fixture', 'Union', '--type', 'Usr');
    expect([near.status, near.stderr]).toEqual([
      2,
      '--type Usr: no interface or union value Union reads can be a Usr. Did you mean "User"? It can be: Todo, User.\n',
    ]);
    expect((await tactiql('print', '--fixture', 'Union', '--type', 'Usr', '--json')).json.nearest).toEqual(['User']);
    // A misspelt function: the nearest that receives schema data or starts a query.
    const named = await tactiql('print', '--fixture', 'Unoin');
    expect(named.status).toBe(2);
    expect(named.stderr).toMatch(
      /^No function named "Unoin" receives schema data or starts a query\. Did you mean "Union"\? Name a component /,
    );
    expect((await tactiql('print', '--fixture', 'Unoin', '--json')).json.nearest).toEqual(['Union']);
    expect((await tactiql('print', '--fixture', 'Shell', '--type', 'User')).status).toBe(2);
  });

  it('why: a line without reads lists its calls and what each does with schema data', async () => {
    const { json } = await tactiql('why', 'src/soundness/lossErrors.ts:10', '--json');
    expect(json.reads).toEqual([]);
    expect(json.calls).toEqual([
      {
        line: 10,
        column: 18,
        text: "sortBy(todos, 'text')",
        kind: 'library',
        data: true,
        traced: false,
        note: expect.stringContaining(
          'returns schema data the compiler cannot follow: "sortBy" is code the compiler does not see into',
        ),
      },
    ]);
    // An array method on a hook's pages: followed, its elements' reads explained where they are read.
    const { stdout } = await tactiql('why', 'src/soundness/pagesHooksSource.ts:21', '--brief');
    expect(stdout).toBe(
      'src/soundness/pagesHooksSource.ts:21: no read of schema data on this line. Its calls:\n' +
        '  21:21 .flatMap((page) => page.slice(0, 3)): .flatMap() returns schema data the compiler follows: ' +
        'reads of what it returns are explained where they are read.\n' +
        '  21:44 .slice(0, 3): .slice() returns schema data the compiler follows: reads of what it returns are explained where they are read.\n',
    );
  });

  it('why inside a structurally typed function: selected at the call sites that pass schema data', async () => {
    // `user.name` in `Avatar({ user }: { user: { name: string } })`, rendered with `todo.author`.
    const { status, json } = await tactiql('why', 'src/sinks.tsx:6:19', '--json');
    expect(status).toBe(0);
    expect(json).toMatchObject({ kind: 'structural', read: { field: 'name', text: 'user.name' }, landings: [] });
    expect(json.selectedAt).toEqual([
      {
        file: 'src/sinks.tsx',
        text: 'todo.author',
        line: 12,
        column: 40,
        root: { kind: 'operation', name: 'sinks_StructuralQuery', file: 'src/sinks.tsx' },
        on: 'User',
        field: 'name',
        key: 'name',
        path: [expect.stringMatching(/^todo_/), 'author', 'name'],
        structural: true,
      },
    ]);
    expect(json.operations).toEqual([
      expect.objectContaining({ path: [expect.stringMatching(/^todo_/), 'author', 'name'] }),
    ]);
    const human = (await tactiql('why', 'src/sinks.tsx:6:19')).stdout;
    expect(human).toContain('not schema-typed here');
    expect(human).toContain('src/sinks.tsx:12:40 todo.author: selects User.name in operation sinks_StructuralQuery');
  });

  it('why at the call site names each field the structural type selects', async () => {
    const { json } = await tactiql('why', 'src/sinks.tsx:12:45', '--json');
    expect(json.kind).toBe('read');
    expect(
      json.landings.map((landing: { on: string; field: string; structural?: boolean }) => [
        landing.on,
        landing.field,
        landing.structural ?? false,
      ]),
    ).toEqual([
      ['Todo', 'author', false],
      ['User', 'name', true],
    ]);
    expect((await tactiql('why', 'src/sinks.tsx:12:45')).stdout).toContain(
      'selects User.name (named by the type it is passed to)',
    );
  });

  it('why file:line lists every read on the line with the column of its name', async () => {
    // `return todo?.author && <Avatar user={todo.author} />;`
    const { status, json } = await tactiql('why', 'src/sinks.tsx:12', '--json');
    expect(status).toBe(0);
    expect(json).toMatchObject({ file: 'src/sinks.tsx', line: 12 });
    expect(
      json.reads.map((read: { column: number; kind: string; read: { text: string } }) => [
        read.column,
        read.kind,
        read.read.text,
      ]),
    ).toEqual([
      [16, 'read', 'todo?.author'],
      [45, 'read', 'todo.author'],
    ]);
    // Each column leads back to the same answer.
    expect((await tactiql('why', 'src/sinks.tsx:12:16', '--json')).json.read.text).toBe('todo?.author');
    expect((await tactiql('why', 'src/sinks.tsx:12')).stdout).toContain('src/sinks.tsx:12:45: todo.author');
    expect((await tactiql('why', 'src/sinks.tsx:1')).stdout).toContain('no read of schema data on this line');
  });

  it('why in the argument list of a field means that field; nothing at the position names the nearest read', async () => {
    // `  return limit ? todo.comments({ first: limit }).length : 0;` in ArgBoth.tsx.
    const line = 5;
    const text = readFileSync(join(fixture, 'src', 'ArgBoth.tsx'), 'utf8').split('\n')[line - 1]!;
    expect(text).toContain('todo.comments({ first: limit })');
    const inArguments = text.indexOf('first') + 1;
    const { json } = await tactiql('why', `src/ArgBoth.tsx:${line}:${inArguments}`, '--json');
    expect(json).toMatchObject({ kind: 'read', read: { field: 'comments' } });

    const none = (await tactiql('why', `src/ArgBoth.tsx:${line}:1`, '--json')).json;
    expect(none).toMatchObject({ kind: 'none', landings: [], selectedAt: [] });
    expect(none.read).toBeUndefined();
    expect(none.nearest).toEqual({ line, column: expect.any(Number), text: expect.stringMatching(/\./) });
    expect((await tactiql('why', `src/ArgBoth.tsx:${line}:1`)).stdout).toMatch(
      /no read of schema data at this position\. The nearest read on line \d+ is ".+" at column \d+/,
    );
  });

  it('why Type.field lists every read of the field, with the operations that fetch it; a field the schema lacks is a usage error naming the nearest', async () => {
    const { status, json } = await tactiql('why', 'User.name', '--json');
    expect(status).toBe(0);
    expect(json.coordinate).toBe('User.name');
    const read = json.reads.find(
      (each: { file: string; line: number }) => each.file === 'src/TodoItem.tsx' && each.line === 4,
    );
    expect(read).toMatchObject({
      column: 22,
      text: 'user.name',
      kind: 'read',
      on: 'User',
      field: 'name',
      arguments: [],
    });
    expect(read.operations).toContainEqual(
      expect.objectContaining({
        name: 'TodoListQuery',
        file: 'src/TodoList.tsx',
        via: ['TodoItem_todo', 'TodoItem_Author_user'],
      }),
    );
    // Where it lands, its file as the CLI shows files.
    expect(read.landsIn).toEqual({ kind: 'fragment', name: 'TodoItem_Author_user', file: 'src/TodoItem.tsx' });
    expect((await tactiql('why', 'User.name')).stdout).toMatch(
      /^src\/TodoItem\.tsx:4:22 {2}user\.name {2}-> (.+, )?TodoListQuery data\.todos_\w+\.author\.name/m,
    );
    const unknown = await tactiql('why', 'User.nmae', '--json');
    expect(unknown.status).toBe(2);
    expect(unknown.json.diagnostics[0].message).toBe('User has no field "nmae". Did you mean "User.name"?');
    expect(unknown.json.nearest).toEqual(['User.name']);
  });

  // Alone it makes the whole check the file shares (13 s), and 3 s more.
  it(
    'every command what it prints names is written as the project runs it, never bare and never plain npx',
    { timeout: compileLimit(16) },
    async () => {
      // The fixture is in this repository, a pnpm workspace: its form is `pnpm exec tactiql`.
      const bare =
        /(?<![\w@/.-]|exec |yarn |-- |install )(?:npx )?tactiql (?:init|codegen|diff|check|print|why|transform|persist|agents|explain|<command>)(?![\w-])(?! (?:against|stopped) )/;
      // `print` of two modules, not of the whole app (10 MB, 17 s of CPU after the check): its lines that name a command,
      // "why each field" under a request and "to ask fewer" under a mutation, are the whole app's, for other names.
      const runs: string[][] = [
        ['--help'],
        ['print', '--help'],
        ['check', '--json'],
        ['check'],
        ['print', 'src/mutations.tsx', 'src/TodoList.tsx'],
        ['print', 'NoSuchOperationName'],
        ['why', 'src/errors.ts:1'],
        ['explain'],
        ...Object.keys(registry).map((code) => ['explain', code]),
        ['agents'],
        ['agents', '--all'],
        ['agents', '--topics'],
        ['agents', 'no such topic'],
        ...TOPIC_NAMES.map((topic) => ['agents', topic]),
      ];
      const lines: string[] = [];
      let named = 0;
      for (const args of runs) {
        const { stdout, stderr } = await tactiql(...args);
        named += (stdout + stderr).split('pnpm exec tactiql ').length - 1;
        for (const line of `${stdout}\n${stderr}`.split('\n'))
          if (bare.test(line)) lines.push(`${args.join(' ')}: ${line.trim().slice(0, 160)}`);
      }
      expect(lines).toEqual([]);
      expect(named).toBeGreaterThan(100);
      // The guide says where and how to run them, first, also before a topic printed alone.
      const sentence =
        "Run the commands below as written, in the package that has `tactiql.config.*` (a monorepo's app, not its root): `pnpm exec tactiql <command>` runs the installed CLI and never downloads one.";
      expect((await tactiql('agents')).stdout.split('\n').slice(0, 5).join('\n')).toContain(sentence);
      expect((await tactiql('agents', 'mutations')).stdout.split('\n').slice(0, 3).join('\n')).toContain(sentence);
      // What it prints differs from the shipped files only by that sentence and the form, so the sections the guide
      // mirrors (Patterns, the part that may come later) are compared as the files hold them.
      const written = (text: string) =>
        text
          .replace(
            / Run the commands below as written[^\n]*?of that name\.|Run the commands below as written[^\n]*?of that name\. /,
            '',
          )
          .replaceAll('pnpm exec tactiql ', 'tactiql ')
          .trimEnd();
      const shipped = (name: string) => readFileSync(new URL(`../${name}`, import.meta.url), 'utf8');
      for (const topic of TOPIC_NAMES)
        expect(written((await tactiql('agents', topic)).stdout), topic).toBe(shipped(`topics/${topic}.md`).trimEnd());
      const printed = written((await tactiql('agents')).stdout);
      for (const line of shipped('agents.md')
        .replace(' <!-- tactiql:run -->', '')
        .split('\n')
        .filter((line) => !line.startsWith('<!-- tactiql:')))
        expect(printed).toContain(line);
    },
  );

  it('explain prints the registry; usage problems exit with 2', async () => {
    const explained = await tactiql('explain', 'tactiql1003', '--json');
    expect(explained.status).toBe(0);
    expect(explained.json.codes[0]).toMatchObject({
      code: 'TACTIQL1003',
      title: 'Arguments are not an object literal',
    });
    expect((await tactiql('explain')).stdout).toContain(
      'TACTIQL2005  One field read with two sets of arguments on one object',
    );
    // By code, as the guide's table.
    const listed = (await tactiql('explain')).stdout
      .trim()
      .split('\n')
      .map((line) => line.split('  ')[0]!);
    expect(listed).toEqual([...listed].sort());
    expect(listed).toEqual(Object.keys(registry).sort());
    // The number alone, as a reader types it.
    const bare = await tactiql('explain', '1349');
    expect(bare.status).toBe(0);
    expect(bare.stdout).toBe((await tactiql('explain', 'TACTIQL1349')).stdout);
    expect(bare.stdout).toMatch(/^TACTIQL1349: /);
    // An O typed for a 0, as a code read off a screen.
    expect((await tactiql('explain', 'TACTIQL1O19')).stdout).toBe((await tactiql('explain', 'TACTIQL1019')).stdout);
    expect((await tactiql('explain', '1O19')).stdout).toMatch(/^TACTIQL1019: /);
    // A code tactiql does not have: the nearest named before the list, and in --json.
    const unknown = await tactiql('explain', 'TACTIQL1324');
    expect([unknown.status, unknown.stderr]).toEqual([
      2,
      'Unknown code "TACTIQL1324". Did you mean "TACTIQL1342"? Run "pnpm exec tactiql explain" for the list.\n',
    ]);
    expect((await tactiql('explain', 'TACTIQL1910')).stderr).toContain('Did you mean "TACTIQL1010" or "TACTIQL1110"?');
    const unknownJson = await tactiql('explain', 'TACTIQL1324', '--json');
    expect([unknownJson.status, unknownJson.json.nearest]).toEqual([2, ['TACTIQL1342']]);
    // A code by the name it had before the rename: explained by the name it has now, and said so.
    const renamed = await tactiql('explain', 'nogql1342');
    expect([renamed.status, renamed.stdout, renamed.stderr]).toEqual([
      0,
      (await tactiql('explain', 'TACTIQL1342')).stdout,
      "nogql1342 is TACTIQL1342 now: tactiql's codes are named TACTIQL.\n",
    ]);
    expect((await tactiql('explain', 'NOGQL1342', '--json')).json.codes[0].code).toBe('TACTIQL1342');
    const renamedUnknown = await tactiql('explain', 'NOGQL1999');
    expect([renamedUnknown.status, renamedUnknown.stderr]).toEqual([
      2,
      'Unknown code "NOGQL1999". Did you mean "TACTIQL1099"? Run "pnpm exec tactiql explain" for the list.\n',
    ]);
    expect((await tactiql('explain', 'TACTIQL9999')).stderr).toBe(
      'Unknown code "TACTIQL9999". Run "pnpm exec tactiql explain" for the list.\n',
    );

    const usage = tactiqlProcess('why', 'src/errors.ts', '--json');
    expect(usage.status).toBe(2);
    // The envelope of every answer, with the problem as a diagnostic.
    expect(usage.json).toEqual({
      version: 1,
      ok: false,
      error: expect.stringContaining('<file>:<line>:<column>'),
      diagnostics: [
        {
          code: 'usage',
          severity: 'error',
          title: 'Usage problem',
          message: expect.stringContaining('<file>:<line>:<column>'),
          help: 'Run "pnpm exec tactiql <command> --help" for the options.',
          file: null,
          range: null,
          related: [],
        },
      ],
      operations: [],
      durationMs: expect.any(Number),
    });
    expect((await tactiql('check', 'src/nope.ts')).status).toBe(2);
    expect((await tactiql('frobnicate')).status).toBe(2);
    // A misspelt command: the nearest named before the help.
    const misspelt = await tactiql('chek');
    expect(misspelt.status).toBe(2);
    expect(misspelt.stderr).toMatch(/^Unknown command "chek"\. Did you mean "check"\?\n\n/);
    expect((await tactiql('frobnicate')).stderr).toMatch(/^Unknown command "frobnicate"\.\n\n/);
    const misspeltJson = await tactiql('chek', '--json');
    expect([misspeltJson.status, misspeltJson.json.nearest]).toEqual([2, ['check']]);
    expect((await tactiql('frobnicate', '--json')).json).not.toHaveProperty('nearest');
  });

  it('print and why say whether they needed the whole project: scope, and a note on stderr', async () => {
    // Answered by the modules that can reach what is asked about.
    expect((await tactiql('print', 'conditions_ConditionalQuery', '--json')).json.scope).toBe('callers');
    expect((await tactiql('why', 'src/conditions.tsx:10', '--brief', '--json')).json.scope).toBe('callers');
    expect((await tactiql('print', '--fixture', 'Rows', '--json')).json.scope).toBe('callers');
    // No module's text can make the name: looked for in the whole project, then a usage error (none has it), which says it once.
    const missing = await tactiql('print', 'NoSuchOperationAnywhere');
    expect(missing.stderr).not.toContain('analysed the whole project');
    expect(missing.stderr).toMatch(
      /^No operation's name contains "NoSuchOperationAnywhere"\. The project has \d+ operations: pnpm exec tactiql print --json lists them\. /m,
    );
    // A typo: the name it most likely meant.
    expect((await tactiql('print', 'conditions_ConditinalQuery')).stderr).toMatch(
      /^No operation's name contains "conditions_ConditinalQuery"\. Did you mean "conditions_ConditionalQuery"\? The project has \d+ operations: /m,
    );
    expect((await tactiql('print', 'conditions_ConditinalQuery', '--json')).json.nearest).toEqual([
      'conditions_ConditionalQuery',
    ]);
    expect((await tactiql('print', 'NoSuchOperationAnywhere', '--json')).json).not.toHaveProperty('nearest');
    expect(missing.stdout).toBe('');
    expect(missing.status).toBe(2);
    expect((await tactiql('print', 'NoSuchOperationAnywhere', '--json')).json).toMatchObject({
      ok: false,
      operations: [],
      diagnostics: [{ code: 'usage' }],
    });
    // A module that declares globals is seen without an import: the walk up from it cannot be complete. The compiler
    // these tests share holds a whole check, which answers which operations include a fragment without a walk: the
    // scope says what the code needs all the same, as a fresh process does.
    expect((await tactiql('print', 'src/soundness/declaredGlobalImpl.ts', '--json')).json.scope).toBe('project');
  });

  it('reports the installed CLI version without a project, separately from the JSON format version', async () => {
    const installed = JSON.parse(readFileSync(join(here, '..', 'package.json'), 'utf8')).version;
    const empty = mkdtempSync(join(scratch, 'no-config-'));
    const plain = await tactiqlIn(empty, '--version');
    expect(plain.status).toBe(0);
    expect(plain.stdout.trim()).toBe(installed);
    const result = await tactiqlIn(empty, '-v', '--json');
    expect(result.json).toMatchObject({ version: 1, ok: true, cliVersion: installed, diagnostics: [] });
    expect((await tactiqlIn(empty, 'check', '--version')).status).toBe(2);
  });

  it('has help with an example for each command', async () => {
    const { stdout, status } = await tactiql('why', '--help');
    expect(status).toBe(0);
    expect(stdout).toContain('Example:\n  pnpm exec tactiql why src/TodoItem.tsx:5');
  });
});

describe('tactiql print', () => {
  it('lists the response key of each root field and the typenames; no fragment that nothing can include', async () => {
    const { status, json } = await tactiql('print', 'src/print/flatPages.ts', '--json');
    expect(status).toBe(0);
    const [operation] = json.operations;
    expect(operation).toMatchObject({
      name: 'flatPages_Feed_feedPagesQuery',
      variables: [{ name: 'after', type: 'String', expression: expect.any(String) }],
      rootFields: [
        { responseKey: 'todoPages_adc87858', field: 'todoPages' },
        { responseKey: 'viewer', field: 'viewer' },
      ],
      typenames: ['PageInfo', 'Todo', 'TodoConnection', 'TodoEdge', 'User'],
    });
    // `feed.pages.flatMap((page) => page.connection.edges)` reads in the page query: not a fragment of its own.
    expect(json.fragments).toEqual([]);
    const text = (await tactiql('print', 'src/print/flatPages.ts')).stdout;
    expect(text).toContain('# typenames: PageInfo, Todo, TodoConnection, TodoEdge, User\n');
    expect(text).not.toContain('no operation includes it');
  });

  it('says a feed is read from its end ({ previous }); --json gives its direction', async () => {
    const dir = mkdtempSync(join(scratch, 'previous-'));
    mkdirSync(join(dir, 'src'));
    cpSync(join(fixture, 'tsconfig.json'), join(dir, 'tsconfig.json'));
    for (const file of ['jsx.d.ts', 'modules.d.ts', 'react.d.ts', 'runtime.d.ts', 'signals.d.ts'])
      cpSync(join(fixture, 'src', file), join(dir, 'src', file));
    writeFileSync(
      join(dir, 'tactiql.config.json'),
      JSON.stringify({ schema: 'schema.graphql', backend: 'typescript' }),
    );
    writeFileSync(
      join(dir, 'schema.graphql'),
      'type Query { messages(channel: ID!, last: Int!, before: String): MessageConnection! }\n' +
        'type Message { id: ID! text: String! }\ntype MessageConnection { edges: [MessageEdge!]! pageInfo: PageInfo! }\n' +
        'type MessageEdge { cursor: String! node: Message! }\ntype PageInfo { hasPreviousPage: Boolean! startCursor: String }\n',
    );
    writeFileSync(
      join(dir, 'src', 'Chat.tsx'),
      `import { startPages } from './graphql';

export function Chat({ channel }: { channel: string }) {
  const feed = startPages(
    (query, before: string | null = null) => query.messages({ channel, last: 20, before }),
    { previous: (page) => (page.pageInfo.hasPreviousPage ? page.pageInfo.startCursor : null) },
  );
  return <ul>{feed.pages.flatMap((page) => page.edges).map((edge) => <li key={edge.node.id}>{edge.node.text}</li>)}</ul>;
}
`,
    );
    const text = await tactiqlIn(dir, 'print', 'src/Chat.tsx');
    expect(text.status).toBe(0);
    expect(text.stdout).toContain(
      '# typenames: Message, MessageConnection, MessageEdge, PageInfo\n' +
        '# a feed read from its end ({ previous }): page one is the newest, loadPrevious() asks the page before the first loaded\n',
    );
    const { json } = await tactiqlIn(dir, 'print', 'src/Chat.tsx', '--json');
    expect(json.operations).toMatchObject([{ name: 'Chat_feedPagesQuery', direction: 'previous' }]);
  });

  it(
    'nothing to print and no error is exit 0, ok: true and empty lists, with --fields, --opportunities and --json in any combination',
    async () => {
      const dir = mkdtempSync(join(scratch, 'empty-'));
      mkdirSync(join(dir, 'src'));
      cpSync(join(fixture, 'tsconfig.json'), join(dir, 'tsconfig.json'));
      for (const file of ['jsx.d.ts', 'modules.d.ts', 'react.d.ts', 'runtime.d.ts', 'signals.d.ts'])
        cpSync(join(fixture, 'src', file), join(dir, 'src', file));
      writeFileSync(
        join(dir, 'tactiql.config.json'),
        JSON.stringify({ schema: 'schema.graphql', backend: 'typescript' }),
      );
      writeFileSync(join(dir, 'schema.graphql'), 'type Query { hello: String }\n');
      writeFileSync(join(dir, 'src', 'page.ts'), "export const content = 'static route';\n");
      const seen: string[] = [];
      for (const selector of [[], ['src/page.ts']])
        for (const fields of [[], ['--fields']])
          for (const opportunities of [[], ['--opportunities']])
            for (const json of [[], ['--json']]) {
              const args = ['print', ...selector, ...fields, ...opportunities, ...json];
              const run = answer(args, inProcess ? await runHere(dir, args) : runProcess(dir, args));
              const shown = run.json
                ? {
                    ok: run.json.ok,
                    operations: run.json.operations,
                    diagnostics: run.json.diagnostics,
                    fragments: run.json.fragments,
                    opportunities: run.json.opportunities,
                    ...(fields.length ? { errors: run.json.errors } : {}),
                  }
                : { stderr: run.stderr.includes('No operations or fragments match.') };
              seen.push(`${args.join(' ')}: ${run.status} ${JSON.stringify(shown)}`);
              expect(run.status, args.join(' ')).toBe(0);
              expect(shown, args.join(' ')).toEqual(
                run.json
                  ? {
                      ok: true,
                      operations: [],
                      diagnostics: [],
                      fragments: [],
                      opportunities: opportunities.length ? { sharedRoots: [], readerLists: [] } : undefined,
                      ...(fields.length ? { errors: 0 } : {}),
                    }
                  : { stderr: true },
              );
            }
      expect(seen).toHaveLength(16);
    },
    compileLimit(6),
  );
});

describe("tactiql print: a <Later>'s retry", () => {
  it(
    "says for each part what its retry asks: the part alone by its object's key, persisted with the query, or the whole query and why",
    async () => {
      const root = join(scratch, 'later-retry');
      cpSync(join(here, '..', '..', 'compiler', 'test', 'fixtures', 'later'), root, { recursive: true });
      writeFileSync(
        join(root, 'tactiql.config.json'),
        JSON.stringify({ schema: 'schema.graphql', refetch: { Todo: 'todo' } }),
      );
      const page = await tactiqlIn(root, 'print', 'src/later/page.tsx');
      expect(page.status).toBe(0);
      expect(page.stdout).toMatch(
        /\n# <Later> page_TodoPage_Comments: a retry asks the part alone, by todo\(id:\): page_TodoPage_Comments_retry · id [0-9a-f]{12}\n/,
      );
      const { json } = await tactiqlIn(root, 'print', 'src/later/page.tsx', '--json');
      expect(json.operations[0].retries).toEqual([
        {
          label: 'page_TodoPage_Comments',
          alone: {
            operation: 'page_TodoPage_Comments_retry',
            id: expect.stringMatching(/^[0-9a-f]{64}$/),
            by: 'todo',
            document: expect.stringContaining('todo(id: $key_id)'),
          },
        },
      ]);
      expect((await tactiqlIn(root, 'print', 'src/later/list.tsx')).stdout).toContain(
        '# <Later> list_Row_Comments: a retry asks the whole query: the part is in each item of todos\n',
      );
    },
    compileLimit(2),
  );
});

describe('why Type.field in an app with no operations', () => {
  it(
    'exits 0 with an empty list',
    async () => {
      const root = mkdtempSync(join(scratch, 'no-operations-'));
      cpSync(join(fixture, 'schema.graphql'), join(root, 'schema.graphql'));
      mkdirSync(join(root, 'src'));
      writeFileSync(join(root, 'src', 'main.ts'), 'export const answer = 42;\n');
      writeFileSync(
        join(root, 'tsconfig.json'),
        JSON.stringify({ compilerOptions: { strict: true, module: 'preserve', target: 'es2022' }, include: ['src'] }),
      );
      writeFileSync(
        join(root, 'tactiql.config.json'),
        JSON.stringify({ schema: 'schema.graphql', backend: 'typescript' }),
      );
      linkRuntime(root);
      const { status, json } = await tactiqlIn(root, 'why', 'Todo.text', '--json');
      expect([status, json.ok, json.reads]).toEqual([0, true, []]);
      expect((await tactiqlIn(root, 'why', 'Todo.text')).stdout).toBe('Nothing in the project reads Todo.text.\n');
    },
    compileLimit(5),
  );
});

describe('a guard the query cannot keep (fixtures/guards)', () => {
  const guards = join(here, '..', '..', 'compiler', 'test', 'fixtures', 'guards');
  const guardsConfig = join(scratch, 'tactiql.guards.config.json');
  writeFileSync(guardsConfig, JSON.stringify({ root: guards, schema: 'schema.graphql', backend: 'typescript' }));
  const run = async (...args: string[]) => {
    const full = [...args, '--config', guardsConfig];
    return answer(full, inProcess ? await runHere(guards, full) : runProcess(guards, full));
  };

  it('check --json: the notes, with the recipe for their cause, and exit code 0', async () => {
    const { status, json } = await run('check', '--json');
    expect(status).toBe(0);
    expect(json.ok).toBe(true);
    const notes = json.diagnostics.filter((diagnostic: { severity: string }) => diagnostic.severity === 'note');
    expect(
      notes.map(
        (note: { code: string; file: string; range: { start: { line: number } }; recipe: { id: string } }) =>
          `${note.code} ${note.file}:${note.range.start.line} ${note.recipe.id}`,
      ),
    ).toEqual([
      'TACTIQL1342 src/guards/Details.tsx:21 own-query',
      'TACTIQL1342 src/guards/rows.tsx:26 compute-before',
      'TACTIQL1342 src/guards/rows.tsx:35 compute-before',
      'TACTIQL1342 src/guards/rows.tsx:47 own-query',
      'TACTIQL1342 src/guards/rows.tsx:61 own-query',
      'TACTIQL1342 src/guards/rows.tsx:80 own-query',
      'TACTIQL1342 src/guards/rows.tsx:99 own-query',
      'TACTIQL1342 src/guards/rows.tsx:110 compute-before',
    ]);
    // `detailed={todo.done}`: where it is passed, and the guard it decides.
    expect(notes[5]).toMatchObject({
      message: expect.stringContaining('"todo.done", passed for "detailed", is query data'),
      related: [
        expect.objectContaining({ file: 'src/guards/Details.tsx', message: 'the guard "detailed" it decides' }),
      ],
    });
    // A call that could move before the query starts: the note writes the const to declare.
    expect(notes[2]).toMatchObject({
      message: expect.stringMatching(
        /^"isAdmin\(\)" is a call, which the query does not make where it starts, so the query cannot keep it as a condition: what <Details todo=\{todo\} \/> reads \(text, comments\) is fetched for every item of todos whatever it says\. .*\(const ok = isAdmin\(\);\)/,
      ),
    });
    expect(json.diagnostics.filter((diagnostic: { code: string }) => diagnostic.code === 'TACTIQL1101')).toEqual([]);
  });

  it('check: prints the notes and counts them', async () => {
    const { status, stderr, stdout } = await run('check');
    expect(status).toBe(0);
    // (A read by a wide key serialized, `String(comment[k])`, is TACTIQL1343's alone: its fix ends the serialization too.)
    expect(stdout + stderr).toContain('0 error(s), 4 warning(s), 8 note(s)');
    expect(stdout + stderr).toMatch(
      /rows\.tsx:26:24 - note TACTIQL1342: "open" is declared at line 24, after startQuery\(\)/,
    );
  });

  it('print: lists each guard under the count; why on the read and on the guard', async () => {
    expect((await run('print', 'rows_ArgFromDataQuery')).stdout).toContain(
      '# 3 fields are fetched whatever their guard says:\n' +
        '#   fetched for every item of todos whatever "detailed" says (src/guards/Details.tsx:15, given todo.done at src/guards/rows.tsx:80: query data), around <Details todo={todo} />: 3 fields\n',
    );
    const read = (await run('why', 'src/guards/Details.tsx:7:17')).stdout;
    expect(read).toContain(
      '  in query rows_StateAfterQuery via Details_todo: data.todo_58c353e4.text\n' +
        '    fetched whatever "open" says (declared at line 24, after startQuery(), src/guards/rows.tsx:26), around <Details todo={todo} /> ' +
        'Declared before startQuery(), it would be @include: fetched only while it holds, and the query asked again when it changes.\n',
    );
    expect(read).toContain(
      '    fetched for every item of todos whatever "todo.done" says (query data, src/guards/rows.tsx:47), around <Details todo={todo} />\n',
    );
    const guard = await run('why', 'src/guards/rows.tsx:47:13', '--json');
    expect(guard.json.guarded).toEqual([
      expect.objectContaining({
        operation: 'rows_OfDataQuery',
        guard: expect.objectContaining({
          text: 'todo.done',
          file: 'src/guards/rows.tsx',
          why: 'query data',
          list: 'todos',
        }),
        fields: [
          expect.objectContaining({ path: 'todos_eae30699.comments_253c1bf9' }),
          expect.objectContaining({ path: 'todos_eae30699.comments_253c1bf9.body' }),
        ],
      }),
    ]);
    expect((await run('why', 'src/guards/rows.tsx:26:25')).stdout).toBe(
      'src/guards/rows.tsx:26:24: "open" is a guard the query cannot compute where it starts (declared at line 24, after startQuery()). ' +
        'Declared before startQuery(), it would be @include: fetched only while it holds, and the query asked again when it changes.\n' +
        '  query rows_StateAfterQuery fetches, whatever it says: todo_58c353e4.text, todo_58c353e4.comments_253c1bf9, todo_58c353e4.comments_253c1bf9.body\n',
    );
  });

  it('print --json --fields: the guard of a spread on every field it brings, with the site and the list', async () => {
    const fields = (await run('print', 'rows_CalledQuery', '--json', '--fields')).json.operations[0].fields;
    expect(
      fields.find((row: { path: string }) => row.path === 'todos_eae30699.comments_253c1bf9').because,
    ).toContainEqual(
      expect.objectContaining({
        kind: 'read',
        file: 'src/guards/Details.tsx',
        ignoredGuard: {
          text: 'isAdmin()',
          file: 'src/guards/rows.tsx',
          line: 35,
          column: 28,
          why: 'a call',
          site: {
            text: '<Details todo={todo} />',
            file: 'src/guards/rows.tsx',
            line: 35,
            column: 41,
            fragment: 'Details_todo',
          },
          list: 'todos',
        },
      }),
    );
  });
});

describe('print, in words an agent acts on', () => {
  it('names an interface or union whose every type an operation can hold, when they are many, and lists the rest', () => {
    const members = Array.from({ length: 14 }, (_, index) => `Kind${index}`);
    const schema = SchemaModel.fromSDL(
      `interface Node { id: ID! }\n${members.map((name) => `type ${name} implements Node { id: ID! }`).join('\n')}\n` +
        'type Payload { node: Node }\ntype Query { node(id: ID!): Node }\ntype Mutation { touch: Payload }\n',
    );
    expect(typenamesText(schema, [...members, 'Payload'].sort(), 'touchMutation')).toBe(
      'any Node (14 types), Payload; every one: tactiql print touchMutation --json',
    );
    expect(typenamesText(schema, ['Kind0', 'Payload'], 'touchMutation')).toBe('Kind0, Payload');
  });

  it('suggests the operation a mistyped name most likely meant, and none for a name far from all', () => {
    const names = ['IssueListQuery', 'IssuePageQuery', 'ViewerQuery', 'CommentBox_addCommentMutation'];
    expect(nearestName('IssueLst', names)).toBe('IssueListQuery');
    expect(nearestName('vewer', names)).toBe('ViewerQuery');
    expect(nearestName('Veiw', names)).toBe('ViewerQuery');
    expect(nearestName('addComent', names)).toBe('CommentBox_addCommentMutation');
    expect(nearestName('Billing', names)).toBeUndefined();
  });

  it('ends what a mutation asks again with what the code can do about it', () => {
    expect(askFewer([{ outcome: 'patched' }])).toEqual([]);
    expect(askFewer([{ outcome: 'patched' }, { outcome: 'asked' }])).toEqual([
      "# to ask fewer: carry in the result what they read, put what the call adds into its list with insert ({ into }), or give the call refetch: false (asks none) or refetch: ['Type'] (only the queries that can hold those types): tactiql agents mutations",
    ]);
  });
});
