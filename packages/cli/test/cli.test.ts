import { spawnSync } from 'node:child_process';
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { format } from 'node:util';
import { Compiler, registry, SchemaModel, TOPIC_NAMES, type Topic } from '@tactiql/compiler';
import { afterAll, describe, expect, it } from 'vitest';
import { askFewer, main, nearestName, typenamesText, useCompilerPool } from '../dist/index.js';
import { compileLimit } from '../../../vitest.shared.ts';
import { monorepo } from '../../compiler/test/monorepo-world.ts';
import { copyRuntime, linkRuntime } from '../../compiler/test/projectRuntime.ts';
import { oneAtATime } from './in-process.ts';

const here = dirname(fileURLToPath(import.meta.url));
const bin = join(here, '..', 'bin', 'tactiql.js');
const fixture = join(here, '..', '..', 'compiler', 'test', 'fixtures', 'app');
const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'tactiql-cli-')));
const config = join(scratch, 'tactiql.config.json');
writeFileSync(config, JSON.stringify({ root: fixture, schema: 'schema.graphql', backend: 'typescript' }));

/**
 * Commands run in this process, on the built CLI's entry (`main`). On the fixtures, with one
 * compiler per config kept between them: the projects they run in do not change while
 * these tests run. A test that writes files runs each command on a copy with a compiler of its
 * own, closed after it, as a process of its own would (`tactiqlIn`). The tests of what crosses
 * the process boundary run the CLI in a process of its own (`tactiqlProcess`: the exit code,
 * stdout as one JSON document, stderr). TACTIQL_CLI_TEST_PROCESS=1 runs every command in a
 * process of its own, as before; TACTIQL_CLI_TEST_LOG=<file> appends what each printed there,
 * to compare the two.
 */
const inProcess = process.env.TACTIQL_CLI_TEST_PROCESS !== '1';
const compilers = new Map<string, Compiler>();
/** Whether the command running has a compiler of its own (`tactiqlIn`). */
let ownCompiler = false;
useCompilerPool({
  take: async (resolved) => {
    if (ownCompiler) return Compiler.create(resolved);
    const key = JSON.stringify(resolved);
    let compiler = compilers.get(key);
    if (!compiler) compilers.set(key, (compiler = await Compiler.create(resolved)));
    return compiler;
  },
  give: (compiler) => {
    if (ownCompiler) compiler.close();
  },
});

afterAll(() => {
  for (const compiler of compilers.values()) compiler.close();
  rmSync(scratch, { recursive: true, force: true });
});

interface Run {
  status: number | null;
  stdout: string;
  stderr: string;
}

/**
 * Runs the CLI's entry here, in a directory, as `node bin/tactiql.js ...args` would there, capturing what it prints and its exit code;
 * on a compiler of its own with `own`.
 */
function runHere(cwd: string, args: string[], own = false): Promise<Run> {
  return oneAtATime(() => runCaptured(cwd, args, own));
}

async function runCaptured(cwd: string, args: string[], own: boolean): Promise<Run> {
  const out: string[] = [];
  const err: string[] = [];
  const saved = { log: console.log, error: console.error, warn: console.warn, write: process.stdout.write, exitCode: process.exitCode, color: process.env.NO_COLOR };
  console.log = (...values: unknown[]) => void out.push(`${format(...values)}\n`);
  console.error = console.warn = (...values: unknown[]) => void err.push(`${format(...values)}\n`);
  process.stdout.write = ((chunk: string | Uint8Array) => (out.push(String(chunk)), true)) as typeof process.stdout.write;
  process.env.NO_COLOR = '1';
  process.exitCode = undefined;
  ownCompiler = own;
  try {
    await main([...args, '--cwd', cwd]);
    return { status: typeof process.exitCode === 'number' ? process.exitCode : Number(process.exitCode ?? 0), stdout: out.join(''), stderr: err.join('') };
  } finally {
    ownCompiler = false;
    console.log = saved.log;
    console.error = saved.error;
    console.warn = saved.warn;
    process.stdout.write = saved.write;
    process.exitCode = saved.exitCode;
    if (saved.color === undefined) delete process.env.NO_COLOR;
    else process.env.NO_COLOR = saved.color;
  }
}

/** Runs the built CLI in a process of its own, in a directory. */
function runProcess(cwd: string, args: string[]): Run {
  const result = spawnSync(process.execPath, [bin, ...args], {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, NO_COLOR: '1' },
    // The diagnostics of the whole fixture app as JSON are over Node's default of 1 MB, at which the child is stopped.
    maxBuffer: 64 * 1024 * 1024,
  });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

/** With --json, stdout must be exactly one JSON document. */
function answer(args: string[], result: Run) {
  if (process.env.TACTIQL_CLI_TEST_LOG) {
    // Durations differ from run to run.
    const steady = (text: string) => text.replace(/"durationMs": \d+/g, '"durationMs": 0').replace(/ in \d+ms/g, ' in 0ms');
    appendFileSync(process.env.TACTIQL_CLI_TEST_LOG, `${JSON.stringify({ args, status: result.status, stdout: steady(result.stdout), stderr: steady(result.stderr) })}\n`);
  }
  return { ...result, json: args.includes('--json') ? JSON.parse(result.stdout) : undefined };
}

/** Runs the CLI in the fixture, with its config. */
async function tactiql(...args: string[]) {
  const full = [...args, '--config', config];
  return answer(full, inProcess ? await runHere(fixture, full) : runProcess(fixture, full));
}

/** Runs the built CLI in the fixture, with its config, in a process of its own: for what crosses the process boundary. */
function tactiqlProcess(...args: string[]) {
  const full = [...args, '--config', config];
  return answer(full, runProcess(fixture, full));
}

const position = { line: expect.any(Number), column: expect.any(Number), offset: expect.any(Number) };

// The first test analyses the whole fixture app (13 s alone: 9 to 10 s of this process's CPU and 2.6 s of the checker's,
// whose requests it waits for; minutes beside other full runs); the others answer from the compiler it left, in about a
// second each, under the shared limit (vitest.shared.ts).
describe('tactiql CLI', () => {
  it('check --json: one envelope, diagnostics with ranges, exit code 1 on errors', { timeout: compileLimit(13) }, async () => {
    const { status, json } = await tactiql('check', '--json');
    expect(status).toBe(1);
    expect(json).toMatchObject({ version: 1, ok: false, durationMs: expect.any(Number) });
    // In the order of their places, as an editor lists them: by file, line and column.
    type Place = { file: string; range: { start: { line: number; column: number } } };
    const places = json.diagnostics.map((diagnostic: Place) => [diagnostic.file, diagnostic.range.start.line, diagnostic.range.start.column] as const);
    expect(places).toEqual([...places].sort((a: readonly [string, number, number], b: readonly [string, number, number]) =>
      (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] - b[1] || a[2] - b[2])));
    const untraceable = json.diagnostics.find((diagnostic: { file: string }) => diagnostic.file === 'src/errors.ts');
    expect(untraceable).toEqual({
      code: 'TACTIQL1001',
      severity: 'error',
      title: 'Read cannot be traced to a query',
      message: expect.stringContaining('Cannot tell where "todo" comes from'),
      help: expect.stringContaining('Receive the data as a parameter'),
      // The recipe for this cause (data from a function whose code is out of sight), and its id.
      recipe: expect.objectContaining({ id: 'pass-as-parameter', title: 'Receive the data as a parameter instead of loading it some other way' }),
      file: 'src/errors.ts',
      range: { start: { line: 7, column: 10, offset: expect.any(Number) }, end: { line: 7, column: 14, offset: expect.any(Number) } },
      // The call the data comes from, which is what to change.
      related: [{ file: 'src/errors.ts', message: 'the data comes from here: "loadTodo()"', range: { start: { ...position, line: 6, column: 16 }, end: position } }],
    });
    const fixable = json.diagnostics.find((diagnostic: { code: string; file: string; fix?: unknown }) => diagnostic.fix && diagnostic.code === 'TACTIQL1002' && diagnostic.file === 'src/uncalled.ts');
    expect(fixable).toMatchObject({
      code: 'TACTIQL1002',
      fix: { description: 'Call note() without arguments', edits: [{ file: 'src/uncalled.ts', range: { start: position, end: position }, text: '()' }] },
    });
    const conflict = json.diagnostics.find(
      (diagnostic: { code: string; file: string }) => diagnostic.code === 'TACTIQL2005' && diagnostic.file === 'src/argErrors.tsx',
    );
    expect(conflict.related).toEqual([
      { file: 'src/argErrors.tsx', range: { start: { ...position, line: 18, column: 34 }, end: position }, message: expect.any(String) },
    ]);
    expect(json.operations).toContainEqual({ name: 'TodoListQuery', kind: 'query', id: expect.stringMatching(/^[0-9a-f]{64}$/), file: 'src/TodoList.tsx' });
    // The same from a process of its own: its exit code, and stdout as one JSON document.
    const errors = tactiqlProcess('check', 'src/errors.ts', '--json');
    expect(errors.status).toBe(1);
    expect(errors.json).toMatchObject({ version: 1, ok: false, diagnostics: expect.arrayContaining([expect.objectContaining({ code: 'TACTIQL1001', file: 'src/errors.ts' })]) });
  });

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

  it('check <file>: also lists the operations elsewhere its reads are part of, a hook\'s query', async () => {
    const { status, json } = await tactiql('check', 'src/hooks/callers.tsx', '--json');
    expect(status).toBe(0);
    expect(json.operations).toEqual([]);
    expect(json.feeds.map((operation: { name: string; file: string }) => `${operation.name} ${operation.file}`)).toEqual([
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
    const filtered = json.operations.find((operation: { name: string }) => operation.name === 'variables_filteredQuery');
    expect(filtered.variables[0]).toEqual({ name: expect.any(String), type: expect.any(String), expression: expect.any(String) });
    expect(json.fragments.map((fragment: { name: string }) => fragment.name)).toContain('TodoList_countDone_todos');
  });

  it('why: a traced read, the fragment it lands in, and every operation that includes it', async () => {
    // `user.name` in TodoItem.tsx's Author component.
    const { status, json } = await tactiql('why', 'src/TodoItem.tsx:4:22', '--json');
    expect(status).toBe(0);
    expect(json.read).toMatchObject({ field: 'name', text: 'user.name' });
    expect(json.kind).toBe('read');
    expect(json.landings).toEqual([
      { root: { kind: 'fragment', name: 'TodoItem_Author_user', file: 'src/TodoItem.tsx' }, on: 'User', field: 'name', key: 'name', path: ['name'] },
    ]);
    expect(json.operations).toContainEqual({
      operation: { name: 'TodoListQuery', kind: 'query', id: expect.any(String), file: 'src/TodoList.tsx' },
      via: ['TodoItem_todo', 'TodoItem_Author_user'],
      path: [expect.stringMatching(/^todos_/), 'author', 'name'],
      conditions: [],
      bound: { steps: [{ path: [expect.stringMatching(/^todos_/)], field: 'todos', label: 'todos(limit: 20, status: OPEN)', limit: 20, by: 'argument' }], atMost: 20 },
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
          [{ variable: 'showAuthor', include: true, expr: '!!(props.showAuthor)', sources: [{ file: 'src/conditions.tsx', text: 'props.showAuthor', range }] }],
          [{ variable: 'details', include: true, expr: '!!(props.details)', sources: [{ file: 'src/conditions.tsx', text: 'props.details', range }] }],
        ],
      }),
    ]);
    expect(json.operations[0].conditions[0][0].sources[0].range.start).toMatchObject({ line: 10, column: 8 });
    expect((await tactiql('why', 'src/conditions.tsx:10:41')).stdout).toContain(
      '    fetched only when ($showAuthor) or ($details)\n' +
        '      $showAuthor = !!(props.showAuthor), from "props.showAuthor" (src/conditions.tsx:10:8)\n' +
        '      $details = !!(props.details), from "props.details" (src/conditions.tsx:11:8)',
    );
    expect((await tactiql('why', 'src/conditions.tsx:10', '--brief')).stdout).toContain('author.name  when ($showAuthor) or ($details)');
  });

  it('why: how many objects each operation fetches a read for, as a hover says it', async () => {
    // `todo.comments({ first: comments })` in ArgItem, spread under lists of each query.
    const text = (await tactiql('why', 'src/ArgItem.tsx:21:13')).stdout;
    expect(text).toContain('  in query ArgListQuery via ArgItem_todo: data.todos_c05b16f7.comments_6f3bf6b4\n    up to 5 todos · up to 5 comments each · at most 25\n');
    expect(text).toContain('  in query ArgList_ArgRowsQuery via ArgItem_todo: data.todos.comments_6f3bf6b4\n    unbounded todos · up to 3 comments each\n');
    expect(text).toContain('    up to 10 todos · up to $first comments each\n');
    const { json } = await tactiql('why', 'src/ArgItem.tsx:21:13', '--json');
    const limits = Object.fromEntries(json.operations.map((inclusion: { operation: { name: string }; limits?: string }) => [inclusion.operation.name, inclusion.limits]));
    expect(limits).toMatchObject({ ArgListQuery: 'up to 5 todos · up to 5 comments each · at most 25', ArgList_ArgSpreadQuery: 'up to 4 comments' });
    expect(json.operations.find((inclusion: { operation: { name: string } }) => inclusion.operation.name === 'ArgListQuery').bound.atMost).toBe(25);
  });

  it("check warns of a read of a deprecated field, fails on it with diagnostics: 'error', and why Type.field says it first", async () => {
    // A copy of the compiler's fixture with deprecated fields, an argument and an interface's field.
    const root = join(scratch, 'deprecated');
    cpSync(join(here, '..', '..', 'compiler', 'test', 'fixtures', 'deprecated'), root, { recursive: true });
    const config = { schema: 'schema.graphql', snapshot: false, keys: { User: ['login'] } };
    writeFileSync(join(root, 'tactiql.config.json'), JSON.stringify(config));
    const warned = await runHere(root, ['check']);
    expect(warned.status).toBe(0);
    expect(warned.stdout + warned.stderr).toContain('warning TACTIQL1372: Todo.title is deprecated: Use `text`. Every read of it: ');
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
    writeFileSync(join(strict, 'tactiql.config.json'), JSON.stringify({ ...config, diagnostics: { TACTIQL1372: 'error' } }));
    const failed = await runHere(strict, ['check', '--json']);
    expect(failed.status).toBe(1);
    const codes = (JSON.parse(failed.stdout) as { diagnostics: { code: string; severity: string }[] }).diagnostics.filter((diagnostic) => diagnostic.code === 'TACTIQL1372');
    expect(codes.map((diagnostic) => diagnostic.severity)).toEqual(Array(6).fill('error'));
  });

  it('usage: each field the app fetches, the unused ones, the deprecated ones, and where it cannot tell', async () => {
    const copy = (name: string) => {
      const root = join(scratch, name);
      cpSync(join(here, '..', '..', 'compiler', 'test', 'fixtures', 'deprecated'), root, { recursive: true });
      writeFileSync(join(root, 'tactiql.config.json'), JSON.stringify({ schema: 'schema.graphql', snapshot: false, keys: { User: ['login'] } }));
      return root;
    };
    const root = copy('usage');
    const user = await runHere(root, ['usage', 'User']);
    expect(user.status).toBe(0);
    expect(user.stdout).toBe([
      "Fields fetched by this app's operations (1 type; other clients of the API are not seen):",
      '',
      'User',
      '  login  key, no read · 1 operation · deprecated',
      '  name   1 read in 1 module · 1 operation',
      '',
    ].join('\n'));
    const deprecated = await runHere(root, ['usage', 'Todo', '--deprecated']);
    expect(deprecated.stdout).toContain('Todo.title: Use `text`. (1 operation)\n  src/reads.tsx:4:11  title\n  src/reads.tsx:7:13  todo.title\n');
    expect((await runHere(root, ['usage', 'Usr'])).status).toBe(2);
    expect((await runHere(root, ['usage', '--unused', '--deprecated'])).status).toBe(2);
    // With data handed to JSON.stringify whole: the list of unused fields is incomplete, and says so.
    const dumped = copy('usage-dump');
    writeFileSync(join(dumped, 'src', 'dump.tsx'), "import { startQuery } from './graphql';\n\nexport function Dump() {\n  const query = startQuery();\n  return <pre>{JSON.stringify(query.viewer)}</pre>;\n}\n");
    const unused = await runHere(dumped, ['usage', '--unused']);
    expect(unused.status).toBe(1);
    expect(unused.stdout).toMatch(/^Incomplete: 1 place the compiler cannot follow may read fields of these types \(Not known, below\)\.\n/);
    expect(unused.stdout).toContain('User\n  id      may be read at src/dump.tsx:5:');
    expect(unused.stdout).toContain('\nNot known: 1 place where schema data goes that the compiler cannot follow; any field of these types may be read there:\n  src/dump.tsx:5:');
    const json = await runHere(dumped, ['usage', '--unused', '--json']);
    expect(json.status).toBe(1);
    const answer = JSON.parse(json.stdout);
    expect(answer).toMatchObject({ ok: false, scope: "fetched by this app's operations", incomplete: true, unused: [{ type: 'Todo', field: 'author' }, { type: 'User', field: 'id', mayBeReadAt: [0] }] });
    expect(answer.notKnown).toEqual([expect.objectContaining({ file: 'src/dump.tsx', line: 5, code: 'TACTIQL1351', types: ['User'] })]);
    expect(answer.fetched.find((entry: { type: string; field: string }) => entry.type === 'User' && entry.field === 'login')).toEqual({
      // Dump's own query fetches the key too.
      type: 'User', field: 'login', reads: 0, modules: 0, operations: ['dump_DumpQuery', 'reads_PageQuery'], key: true, deprecated: 'No longer supported',
    });
  });

  it('why: a guard inside a fragment is named where the fragment tests it', async () => {
    const { json } = await tactiql('why', 'src/ArgItem.tsx:19:37', '--json');
    const query = json.operations.find((inclusion: { operation: { name: string } }) => inclusion.operation.name === 'ArgListQuery');
    expect(query.conditions).toEqual([
      [{ variable: 'detailed', include: true, expr: '!!(props.detailed)', sources: [{ file: 'src/ArgItem.tsx', text: 'showAuthor', range: { start: position, end: position } }] }],
    ]);
    expect(query.conditions[0][0].sources[0].range.start).toMatchObject({ line: 19, column: 8 });
    // The caller passes `todo.done`, which is known only once the data is in: always fetched.
    const rows = json.operations.find((inclusion: { operation: { name: string } }) => inclusion.operation.name === 'ArgList_ArgRowsQuery');
    expect(rows.conditions).toEqual([]);
  });

  it('why and print: what a callback reads lands where the component it is passed to calls it', async () => {
    // `t.done` in the callback List passes to Row as onSelect.
    const { status, json } = await tactiql('why', 'src/callbacks/List.tsx:10:82', '--json');
    expect(status).toBe(0);
    expect(json.read).toMatchObject({ field: 'done', text: 't.done' });
    expect(json.landings).toEqual([
      { root: { kind: 'fragment', name: 'callbacks_List_onSelect_t', file: 'src/callbacks/List.tsx' }, on: 'Todo', field: 'done', key: 'done', path: ['done'] },
    ]);
    expect(json.operations).toEqual([{
      operation: { name: 'callbacks_ListQuery', kind: 'query', id: expect.any(String), file: 'src/callbacks/List.tsx' },
      via: ['callbacks_Row_todo', 'callbacks_List_onSelect_t'],
      path: [expect.stringMatching(/^todos_/), 'done'],
      conditions: [],
      bound: { steps: [{ path: [expect.stringMatching(/^todos_/)], field: 'todos', label: 'todos(limit: 10)', limit: 10, by: 'argument' }], atMost: 10 },
      limits: 'up to 10 todos',
    }]);
    // Callers' callbacks are merged into the query of the component that calls them.
    const { stdout } = await tactiql('print', 'src/callbacks/Picker.tsx', 'src/callbacks/pickers.tsx');
    expect(stdout).toContain('# merges pickers_PickDone_onPick_todo from src/callbacks/pickers.tsx (PickDone, what Picker passes to onPick) into PickerQuery');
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
    expect(stdout).toContain('# merges Header_ViewerContext_viewer from src/context/Header.tsx (Header, read through ViewerContext) into AppQuery\n');
    expect(stdout).toContain('# merges Menu_Badge_ViewerContext_viewer from src/context/Menu.tsx (Badge, read through ViewerContext) into AppQuery\n');
    // A reader's ambient argument, computed where the provider's query starts.
    expect(stdout).toContain("# $size: Int! = locale.value === 'en' ? 32 : 48 (ambient, read in src/context/Header.tsx)\n");
    // As the query computes it, by the names the modules export; the reader's own text too, when it differs.
    expect((await tactiql('print', 'src/context/renamed/renamed.tsx')).stdout)
      .toContain('# $locale: String = useContext(Locale) (ambient, read as `locale` in src/context/renamed/renamed.tsx)\n');
    const reader = await tactiql('print', 'src/context/Header.tsx');
    expect(reader.stdout).toContain('(read through ViewerContext, merged into the query of every provider: its fields are in AppQuery; not sent as a fragment)');
    expect((await tactiql('print', 'src/context/Header.tsx', '--json')).json.fragments[0]).toMatchObject({ context: 'ViewerContext', into: ['AppQuery'] });
    // why names the provider's operation.
    const why = (await tactiql('why', 'src/context/Header.tsx:9:25', '--json')).json;
    expect(why.operations).toEqual([expect.objectContaining({ operation: expect.objectContaining({ name: 'AppQuery', file: 'src/context/App.tsx' }) })]);
  });

  it('print and why: a nested feed read again by the path each parent took', async () => {
    const { stdout } = await tactiql('print', 'src/derived/derived.tsx');
    // The feed's own pages operation is never sent; each query that selects page one has its own.
    expect(stdout).toContain('# derived_DerivedTodos_feedPagesQuery (query) in src/derived/derived.tsx\n# never sent\n');
    expect(stdout).toContain('# its pages operations: derived_AfterBoard_DerivedTodos_feedPagesQuery, derived_NamedBoard_DerivedTodos_feedPagesQuery, ');
    expect(stdout).toContain('# page one comes with derived_NamedBoardQuery; Board through the path board(name: $name)\n');
    expect(stdout).toContain('# page one comes with derived_PinnedBoardQuery; Board through the path pinned on Board\n');
    // A variable of the parent's, renamed: its value is the one the parent's request was sent with.
    expect(stdout).toContain('# $after_: String! = $after of derived_AfterBoardQuery\n');
    const { json } = await tactiql('print', 'src/derived/derived.tsx', '--json');
    const named = (name: string) => json.operations.find((operation: { name: string }) => operation.name === name);
    expect(named('derived_DerivedTodos_feedPagesQuery')).toMatchObject({ sent: false, routes: expect.arrayContaining(['derived_NamedBoard_DerivedTodos_feedPagesQuery']) });
    expect(named('derived_NamedBoard_DerivedTodos_feedPagesQuery')).toMatchObject({
      firstPageWith: 'derived_NamedBoardQuery',
      refetch: { type: 'Board', via: 'path', path: 'board(name: $name)' },
    });
    // why names the pages operation of every route, at the path to its entity.
    const why = (await tactiql('why', 'src/derived/derived.tsx:10:75', '--json')).json;
    expect(why.operations).toEqual(expect.arrayContaining([
      expect.objectContaining({ operation: expect.objectContaining({ name: 'derived_ViewerBoard_DerivedTodos_feedPagesQuery' }), path: ['viewer', 'board', 'todoPages_2e050dfb', 'edges', 'node', 'text'] }),
    ]));
  });

  it('print: what modules read from a live query, merged into its definition\'s query', async () => {
    const live = join(here, '..', '..', 'compiler', 'test', 'fixtures', 'live');
    const liveConfig = join(scratch, 'tactiql.live.config.json');
    writeFileSync(liveConfig, JSON.stringify({ root: live, schema: 'schema.graphql', backend: 'typescript', signals: true }));
    const run = async (...args: string[]) => {
      const full = [...args, '--config', liveConfig];
      return answer(full, inProcess ? await runHere(live, full) : runProcess(live, full));
    };
    const { stdout } = await run('print', 'src/queries.ts');
    expect(stdout).toContain('# merges Detail_todo from src/Detail.tsx (Detail, what it reads from todo, a live query of the definition todoQuery) into queries_todoQueryQuery\n');
    expect(stdout).toContain('# merges Header_current from src/Header.tsx (Header, what it reads from todo, a live query of the definition todoQuery) into queries_todoQueryQuery\n');
    const reader = await run('print', 'src/Header.tsx', '--json');
    expect(reader.json.fragments[0]).toMatchObject({ name: 'Header_current', live: 'todo', definition: true, mergedInto: 'todoQuery' });
    const why = (await run('why', 'src/Header.tsx:5:77', '--json')).json;
    expect(why.operations).toEqual([expect.objectContaining({ operation: expect.objectContaining({ name: 'queries_todoQueryQuery', file: 'src/queries.ts' }) })]);
    // A component that reads the live query itself: the fixture to put in it, for a test.
    expect((await run('print', '--fixture', 'Header')).stdout).toBe("// Header_current in src/Header.tsx\nmockLive(current, mock<Todo>({ id: '1' }))\n");
    // A definition that returns an object: a mock of each member, with what the components it renders read of it themselves.
    expect((await run('print', '--fixture', 'Dashboard')).stdout).toBe(
      '// dashboard_Dashboard_dashboard_todo in src/dashboard.tsx, with what Greeting (src/dashboard.tsx), Done (src/dashboard.tsx) read of it itself\n' +
        "mockLive(dashboard, { todo: mock<Todo>({ text: 'text', done: false }), me: mock<User>({ name: 'name' }) })\n",
    );
  });

  it('print --fixture: a screen whose queries run on a module-level connect(client), and how a test gives that client the fixture, as code', async () => {
    const live = join(here, '..', '..', 'compiler', 'test', 'fixtures', 'live');
    const liveConfig = join(scratch, 'tactiql.live.config.json');
    writeFileSync(liveConfig, JSON.stringify({ root: live, schema: 'schema.graphql', backend: 'typescript', signals: true }));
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
    expect(computed).toContain('// src/session.tsx runs on api = connect(session), computed from other signals, which a test cannot set: the test sets what session computes from, or session becomes a signal it sets\n');
    expect(computed).not.toContain('session.value =');
    const { json } = await run('print', 'src/liveErrors.tsx', '--fixture', 'Inside', '--json');
    expect(json.screen.clients).toEqual([{ file: 'src/liveErrors.tsx', api: 'api', client: 'client', declaredIn: 'src/client.ts', holds: 'value' }]);
    // A signal (examples/rick-and-morty): the test sets it.
    const rick = join(here, '..', '..', '..', 'examples', 'rick-and-morty');
    const args = ['print', '--fixture', 'App'];
    const signal = answer(args, inProcess ? await runHere(rick, args) : runProcess(rick, args)).stdout;
    expect(signal).toContain("// src/queries.ts runs on api = connect(client), a signal of the client: the test sets it\n// import { client } from './client';\n// client.value = mockClient(fixture);\n");
    // A screen whose queries run on the api of its Provider: no such line.
    expect((await tactiql('print', 'src/context/consumers/Named.tsx', '--fixture', 'App')).stdout).not.toContain(' runs on ');
  });

  it('print <mutation>: which mounted queries the document cache asks again after it, one line per query, and the same as data', async () => {
    const { stdout } = await tactiql('print', 'src/mutations.tsx');
    expect(stdout).toContain("# after addTodo, with urql's document cache (mounted queries):\n");
    // A User is in the result only where its data has one (QA9 #10): the request log lists the query under skipped otherwise.
    expect(stdout).toContain('#   TodoListQuery: asked again: list of Todo; when the result names a User: link to User from Todo\n');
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
      why: [{ rule: 'list of Todo', type: 'Todo' }, { rule: 'link to User from Todo', type: 'User', when: 'when the result names a User' }],
    });
    expect(named('TodoListQuery')).toMatchObject({ open: ['[Todo]', 'User from Todo.author'] });
  });

  it('print <mutation>: the fields its patch writes, and the queries that read each', async () => {
    // The optimistic values' fixtures (packages/compiler/test/fixtures/optimistic): patch beside any mutation.
    const optimistic = join(here, '..', '..', 'compiler', 'test', 'fixtures', 'optimistic');
    const own = join(scratch, 'optimistic.config.json');
    writeFileSync(own, JSON.stringify({ root: optimistic, schema: 'schema.graphql', backend: 'typescript', mutationResults: 'shared' }));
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
    const json = answer([...args, '--json'], inProcess ? await runHere(optimistic, [...args, '--json']) : runProcess(optimistic, [...args, '--json'])).json;
    const mutation = json.operations.find((operation: { name: string }) => operation.name === 'PatchOption_updateTodoMutation2');
    // Team and User the result names by key alone: print counts them when there are more than a few.
    expect(mutation.laterMount).toEqual({ types: ['Team', 'Todo', 'User'], fields: ['Query.openCount'], keyOnly: ['Team', 'User'] });
    // A field no query reads makes nothing older.
    expect(json.operations.find((operation: { name: string }) => operation.name === 'PatchOption_clearCompletedMutation').laterMount).toBeUndefined();
    expect(mutation.patch).toEqual([
      expect.objectContaining({ field: 'Todo.done', queries: ['ChoicesQuery'], carried: false }),
      expect.objectContaining({ field: 'Query.openCount', queries: ['PatchOptionQuery', 'PatchRefetchQuery', 'PatchSpreadQuery', 'PatchUndefinedQuery'], carried: false }),
    ]);
    // Each reader, and whether it is asked again.
    expect(mutation.patch.map((reach: { asks: { asked: string }[] }) => reach.asks.map((ask) => ask.asked))).toEqual([['yes'], ['yes', 'yes', 'yes', 'yes']]);
  });

  it('print <subscription> --fields: a field the list\'s rows read is there for the list an insert puts each event into', async () => {
    const optimistic = join(here, '..', '..', 'compiler', 'test', 'fixtures', 'optimistic');
    const own = join(scratch, 'optimistic.config.json');
    writeFileSync(own, JSON.stringify({ root: optimistic, schema: 'schema.graphql', backend: 'typescript' }));
    const args = ['print', 'Events_todoAddedSubscription', '--json', '--fields', '--config', own];
    const { json } = answer(args, inProcess ? await runHere(optimistic, args) : runProcess(optimistic, args));
    const rows = json.operations[0].fields as { path: string; because: unknown[] }[];
    expect(rows.find((row) => row.path === 'todoAdded.author.name')?.because).toEqual([{ kind: 'optimistic', list: 'query.todos({ limit: 1361 })' }]);
    const text = answer(['print', 'Events_todoAddedSubscription', '--fields', '--config', own], inProcess ? await runHere(optimistic, ['print', 'Events_todoAddedSubscription', '--fields', '--config', own]) : runProcess(optimistic, ['print', 'Events_todoAddedSubscription', '--fields', '--config', own])).stdout;
    expect(text).toMatch(/\bname  # selected for query\.todos\(\{ limit: 1361 \}\)/);
  });

  it('print <mutation>: a patch\'s nested object with key fields reaches the queries that read it (QA #18)', async () => {
    const optimistic = join(here, '..', '..', 'compiler', 'test', 'fixtures', 'optimistic');
    const own = join(scratch, 'optimistic.config.json');
    writeFileSync(own, JSON.stringify({ root: optimistic, schema: 'schema.graphql', backend: 'typescript' }));
    const args = ['print', 'NestedPatch_updateTodoMutation', '--json', '--config', own];
    const { json } = answer(args, inProcess ? await runHere(optimistic, args) : runProcess(optimistic, args));
    const patches = Object.fromEntries(json.operations.map((operation: { name: string; patch: unknown }) => [operation.name, operation.patch]));
    // The author is the viewer: NestedPatchQuery reads its name, though it reads no todo's author.
    const reaches = (name: string) => Object.fromEntries((patches[name] as { field: string; queries: string[] }[]).map((reach) => [reach.field, reach.queries]));
    expect(Object.keys(reaches('NestedPatch_updateTodoMutation'))).toEqual(['Todo.author', 'User.name']);
    expect(reaches('NestedPatch_updateTodoMutation')['User.name']).toContain('NestedPatchQuery');
    expect(reaches('NestedPatch_updateTodoMutation')['Todo.author']).not.toContain('NestedPatchQuery');
    // Two deep, and a list of patches with one nested.
    expect(Object.keys(reaches('NestedPatch_updateTodoMutation2'))).toEqual(['Todo.related', 'Todo.author', 'User.name']);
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
    const json = answer([...args, '--json'], inProcess ? await runHere(optimistic, [...args, '--json']) : runProcess(optimistic, [...args, '--json'])).json;
    const first = json.operations.find((operation: { name: string }) => operation.name === 'PatchRefetch_clearCompletedMutation');
    expect(first.refetch).toEqual({ kind: 'false' });
    expect(first.patch[0].asks.map((ask: { asked: string }) => ask.asked)).toEqual(['no', 'no', 'no', 'no']);
  });

  it('print <mutation>: a call with remove says the queries that hold the removed object may be asked again, in the request log\'s words', async () => {
    const optimistic = join(here, '..', '..', 'compiler', 'test', 'fixtures', 'optimistic');
    const own = join(scratch, 'optimistic.config.json');
    writeFileSync(own, JSON.stringify({ root: optimistic, schema: 'schema.graphql', backend: 'typescript' }));
    const args = ['print', 'PatchOption_deleteTodoMutation', '--config', own];
    const { stdout } = answer(args, inProcess ? await runHere(optimistic, args) : runProcess(optimistic, args));
    expect(stdout).toContain("# the call removes Todo: a query that holds the removed object is asked again (request log: 'Todo removed')\n");
    const json = answer([...args, '--json'], inProcess ? await runHere(optimistic, [...args, '--json']) : runProcess(optimistic, [...args, '--json'])).json;
    const [operation] = json.operations;
    expect(operation.removes).toEqual(['Todo']);
    // Whether it holds the removed todo is the data's: may. A reader of the patched count: yes.
    expect(operation.asks.find((ask: { query: string }) => ask.query === 'ThreadQuery')).toEqual({ query: 'ThreadQuery', asked: 'may', why: ['Todo removed (when it holds the todo the call removes)'] });
    expect(operation.asks.find((ask: { query: string }) => ask.query === 'PatchOptionQuery')).toEqual({ query: 'PatchOptionQuery', asked: 'yes', why: ['patch writes Query.openCount'] });
  });

  it('print: comments why each field no read selected is there, which is never sent', async () => {
    const { stdout } = await tactiql('print', 'src/executors/lists.tsx');
    expect(stdout).toContain('mutation lists_Plain_saveTodoMutation($id: ID!) {\n  saveTodo(input: {id: $id, text: "a"}) {  # the call\n    __typename\n    todo {  # for the cache\n');
    expect(stdout).toContain('      done  # in an optimistic value\n');
    expect(stdout).toContain('}\n# why each field: pnpm exec tactiql print lists_Plain_saveTodoMutation --json --fields\n');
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
    expect(json.operations.map((operation: { name: string }) => operation.name)).toEqual(['conditions_ConditionalQuery']);
    const [operation] = json.operations;
    type Row = { path: string; on: string; field: string; when?: string; because: { kind: string; file?: string; line?: number; column?: number }[] };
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
        expect(row!.because).toContainEqual(expect.objectContaining({ kind: 'read', file: 'src/conditions.tsx', line, column: read.column }));
        joined++;
      }
    }
    expect(joined).toBeGreaterThanOrEqual(3);
    expect(rows.find((row) => row.field === '__typename')!.because).toEqual([{ kind: 'typename' }]);
    // A guard the query could not keep: fetched whatever it says, and the text says how many.
    const guarded = (await tactiql('print', 'policy_UndecidedQuery', '--json', '--fields')).json.operations[0].fields as Row[];
    expect(guarded.find((row) => row.path === 'viewer')!.because).toContainEqual(expect.objectContaining({
      kind: 'read',
      ignoredGuard: { text: 'isTokenValid()', file: 'src/policy.tsx', line: 36, column: 10, why: 'a call' },
    }));
    expect((await tactiql('print', 'policy_UndecidedQuery')).stdout).toContain(
      '# 2 fields are fetched whatever their guard says:\n#   fetched whatever "isTokenValid()" says (a call, src/policy.tsx:36): 2 fields\n',
    );
  });

  it('print --fields: exits 1 only when the operation asked for could not be built', async () => {
    // An error in the operation's own module: the answer would be about a document that is not right.
    const broken = await tactiql('print', 'argBindingErrors_ReassignedQuery', '--json', '--fields');
    expect(broken.status).toBe(1);
    expect(broken.json.ok).toBe(false);
    expect(broken.json.diagnostics.some((diagnostic: { file: string; severity: string }) => diagnostic.file === 'src/argBindingErrors.tsx' && diagnostic.severity === 'error')).toBe(true);
    // A name no operation's contains is a usage error, as a path that is not there (exit 2), with or without --fields.
    expect(await tactiql('print', 'noSuchOperationAnywhere', '--json', '--fields')).toMatchObject({ status: 2, json: { ok: false, operations: [], diagnostics: [{ code: 'usage' }] } });
    // Text, the same rule: the document and why.
    const text = await tactiql('print', 'conditions_ConditionalQuery', '--fields');
    expect(text.status).toBe(0);
    expect(text.stdout).toContain('# why each field: pnpm exec tactiql print conditions_ConditionalQuery --json --fields\n');
    // Without --fields the rule is the same since a name is answered from the modules that can make it:
    // the fixture app's errors in other modules do not fail it, an error in its own module does.
    expect((await tactiql('print', 'conditions_ConditionalQuery', '--json')).status).toBe(0);
    expect((await tactiql('print', 'argBindingErrors_ReassignedQuery', '--json')).status).toBe(1);
  });

  it('print: a fragment as its operations send it, and where each merged fragment landed', async () => {
    // callbacks_Row_todo spreads what List's callback reads (`t.done`); the spread is merged into it.
    const { stdout } = await tactiql('print', 'src/callbacks/Row.tsx', 'src/callbacks/List.tsx');
    expect(stdout).toContain('# merges callbacks_List_onSelect_t from src/callbacks/List.tsx (List, what Row passes to onSelect) into callbacks_Row_todo\n');
    expect(stdout).toContain('# callbacks_Row_todo in src/callbacks/Row.tsx, as callbacks_ListQuery sends it\nfragment callbacks_Row_todo on Todo {\n  __typename\n  done\n  id\n  text\n}');
    expect(stdout).not.toContain('...callbacks_List_onSelect_t');
    const { json } = await tactiql('print', 'src/callbacks/Row.tsx', '--json');
    const row = json.fragments.find((fragment: { name: string }) => fragment.name === 'callbacks_Row_todo');
    expect(row.document).toContain('...callbacks_List_onSelect_t');
    expect(row.sent).toEqual([{ document: expect.stringContaining('  done\n'), operations: ['callbacks_ListQuery'] }]);
    const list = (await tactiql('print', 'src/callbacks/List.tsx', '--json')).json.operations.find((operation: { name: string }) => operation.name === 'callbacks_ListQuery');
    expect(list.fragments).toContainEqual(expect.objectContaining({ name: 'callbacks_List_onSelect_t', merged: true, into: ['callbacks_Row_todo'] }));
  });

  it('print: when a query is not sent, in the terms of the source', async () => {
    const { stdout } = await tactiql('print', 'src/policy.tsx');
    expect(stdout).toContain('# not sent when !signedIn\nquery policy_SignedQuery($signedIn: Boolean!) {');
    expect(stdout).toContain('# not sent when !a && !b\nquery policy_EitherQuery(');
    expect(stdout).toContain('# not sent when !enabled\nquery policy_Feed_feedPagesQuery(');
    const { json } = await tactiql('print', 'src/policy.tsx', '--json');
    const sent = Object.fromEntries(json.operations.map((operation: { name: string; notSentWhen?: string }) => [operation.name, operation.notSentWhen]));
    expect(sent).toMatchObject({ policy_SignedQuery: '!signedIn', policy_SpreadQuery: '!show', policy_AlwaysQuery: undefined, policy_UndecidedQuery: undefined });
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
    expect(untyped.stdout).toContain('src/definitions/anyErrors.tsx:25:27: todo.done: not followed: "todo" is typed any where it is declared (TACTIQL1160 at 24:25)');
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
    for (const row of json.reads) expect(Object.keys(row).filter((key) => key !== 'when').sort()).toEqual(['column', 'kind', 'line', 'operation', 'path', 'text']);
    expect(json.reads).toContainEqual(expect.objectContaining({ operation: 'conditions_ConditionalQuery', when: '($showAuthor) or ($details)' }));
    const lost = await tactiql('why', 'src/soundness/lossErrors.ts:26', '--brief', '--json');
    expect(lost.status).toBe(1);
    expect(lost.json.reads).toEqual([{
      line: 26,
      column: 21,
      text: 'ranked[0]!.done',
      kind: 'untraced',
      operation: null,
      path: null,
      lost: { file: 'src/soundness/lossSource.ts', text: 'rank(todos)', line: 8, column: 20 },
    }]);
    const human = await tactiql('why', 'src/soundness/lossErrors.ts:11', '--brief');
    expect(human.stdout).toBe("11:21  sorted[0]!.text  untraced  lost at 10:18 sortBy(todos, 'text')\n");
    expect((await tactiql('why', 'src/soundness/lossErrors.ts:11')).stdout).toContain(`It is lost at "sortBy(todos, 'text')" (10:18)`);
    // Through several variables after the call that lost it: the call, not the last of them.
    expect((await tactiql('why', 'src/cascade/hops.ts:12', '--brief')).stdout).toBe(
      "12:17  picked.text  untraced  lost at 8:18 bucket(todos, (todo) => (todo.done ? 'done' : 'open'))\n",
    );
  });

  it('why: an argument expression says which variable of which operation it is, and what computes it', async () => {
    const { json } = await tactiql('why', 'src/variables.ts:29:58', '--json');
    expect(json.arguments).toEqual([{
      text: 'props.done ?? false',
      line: 29,
      column: 53,
      root: { kind: 'operation', name: 'variables_namedQuery' },
      argument: 'filter.done',
      variable: { name: 'filter_done', type: 'Boolean', expr: 'props.done ?? false' },
    }]);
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
    expect(json.fixtures).toEqual([{
      component: 'TodoItem',
      fragment: 'TodoItem_todo',
      file: 'src/TodoItem.tsx',
      on: 'Todo',
      code: "mock<Todo>({ author: { name: 'name' }, text: 'text', done: false })",
      parameter: { index: 0, property: 'todo' },
    }]);
    expect((await tactiql('print', '--fixture', 'Nothing')).status).toBe(2);
  });

  it('print --fixture: a list prop as a list, with a callback written in the component folded into it', async () => {
    expect((await tactiql('print', '--fixture', 'Rows')).stdout).toBe(
      "// printed_Rows_todos in src/testing/printed.tsx, todos is a list\n[mock<Todo>({ text: 'text', author: { name: 'name' } })]\n",
    );
    expect((await tactiql('print', '--fixture', 'Rows', '--json')).json.fixtures).toEqual([expect.objectContaining({ parameter: { index: 0, property: 'todos' }, list: 1 })]);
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
    expect(json.screen).toEqual(expect.objectContaining({ component: 'Abstract', file: 'src/context/narrowed/narrowed.tsx', import: "import { mockClient } from '../../graphql.testing';" }));
    expect(json.screen.code).toContain("__typename: '");
    // The same object as a const: satisfies keeps its literal types (the `__typename` above).
    expect(json.screen.const).toBe(`const fixture = ${json.screen.code.slice('mockClient('.length, -1)} satisfies ClientFixture;`);
    // Another module's function of the same name is another screen: the first is printed, the others named; files choose.
    expect((await tactiql('print', '--fixture', 'App')).stdout).toContain('// also a screen of this name in ');
    expect((await tactiql('print', '--fixture', 'App', '--json')).json.screen.others).toContain('src/context/consumers/Named.tsx');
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
    expect([wrong.status, wrong.stderr]).toEqual([2, expect.stringContaining('no interface or union value Union reads can be a Comment. It can be: Todo, User.')]);
    const near = await tactiql('print', '--fixture', 'Union', '--type', 'Usr');
    expect([near.status, near.stderr]).toEqual([2, '--type Usr: no interface or union value Union reads can be a Usr. Did you mean "User"? It can be: Todo, User.\n']);
    expect((await tactiql('print', '--fixture', 'Union', '--type', 'Usr', '--json')).json.nearest).toEqual(['User']);
    // A misspelt function: the nearest that receives schema data or starts a query.
    const named = await tactiql('print', '--fixture', 'Unoin');
    expect(named.status).toBe(2);
    expect(named.stderr).toMatch(/^No function named "Unoin" receives schema data or starts a query\. Did you mean "Union"\? Name a component /);
    expect((await tactiql('print', '--fixture', 'Unoin', '--json')).json.nearest).toEqual(['Union']);
    expect((await tactiql('print', '--fixture', 'Shell', '--type', 'User')).status).toBe(2);
  });

  it('why: a line without reads lists its calls and what each does with schema data', async () => {
    const { json } = await tactiql('why', 'src/soundness/lossErrors.ts:10', '--json');
    expect(json.reads).toEqual([]);
    expect(json.calls).toEqual([{
      line: 10,
      column: 18,
      text: "sortBy(todos, 'text')",
      kind: 'library',
      data: true,
      traced: false,
      note: expect.stringContaining('returns schema data the compiler cannot follow: "sortBy" is code the compiler does not see into'),
    }]);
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
    expect(json.operations).toEqual([expect.objectContaining({ path: [expect.stringMatching(/^todo_/), 'author', 'name'] })]);
    const human = (await tactiql('why', 'src/sinks.tsx:6:19')).stdout;
    expect(human).toContain('not schema-typed here');
    expect(human).toContain('src/sinks.tsx:12:40 todo.author: selects User.name in operation sinks_StructuralQuery');
  });

  it('why at the call site names each field the structural type selects', async () => {
    const { json } = await tactiql('why', 'src/sinks.tsx:12:45', '--json');
    expect(json.kind).toBe('read');
    expect(json.landings.map((landing: { on: string; field: string; structural?: boolean }) => [landing.on, landing.field, landing.structural ?? false])).toEqual([
      ['Todo', 'author', false],
      ['User', 'name', true],
    ]);
    expect((await tactiql('why', 'src/sinks.tsx:12:45')).stdout).toContain('selects User.name (named by the type it is passed to)');
  });

  it('why file:line lists every read on the line with the column of its name', async () => {
    // `return todo?.author && <Avatar user={todo.author} />;`
    const { status, json } = await tactiql('why', 'src/sinks.tsx:12', '--json');
    expect(status).toBe(0);
    expect(json).toMatchObject({ file: 'src/sinks.tsx', line: 12 });
    expect(json.reads.map((read: { column: number; kind: string; read: { text: string } }) => [read.column, read.kind, read.read.text])).toEqual([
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
    expect((await tactiql('why', `src/ArgBoth.tsx:${line}:1`)).stdout).toMatch(/no read of schema data at this position\. The nearest read on line \d+ is ".+" at column \d+/);
  });

  it('why Type.field lists every read of the field, with the operations that fetch it; a field the schema lacks is a usage error naming the nearest', async () => {
    const { status, json } = await tactiql('why', 'User.name', '--json');
    expect(status).toBe(0);
    expect(json.coordinate).toBe('User.name');
    const read = json.reads.find((each: { file: string; line: number }) => each.file === 'src/TodoItem.tsx' && each.line === 4);
    expect(read).toMatchObject({ column: 22, text: 'user.name', kind: 'read', on: 'User', field: 'name', arguments: [] });
    expect(read.operations).toContainEqual(expect.objectContaining({ name: 'TodoListQuery', file: 'src/TodoList.tsx', via: ['TodoItem_todo', 'TodoItem_Author_user'] }));
    // Where it lands, its file as the CLI shows files.
    expect(read.landsIn).toEqual({ kind: 'fragment', name: 'TodoItem_Author_user', file: 'src/TodoItem.tsx' });
    expect((await tactiql('why', 'User.name')).stdout).toMatch(/^src\/TodoItem\.tsx:4:22 {2}user\.name {2}-> (.+, )?TodoListQuery data\.todos_\w+\.author\.name/m);
    const unknown = await tactiql('why', 'User.nmae', '--json');
    expect(unknown.status).toBe(2);
    expect(unknown.json.diagnostics[0].message).toBe('User has no field "nmae". Did you mean "User.name"?');
    expect(unknown.json.nearest).toEqual(['User.name']);
  });

  // Alone it makes the whole check the file shares (13 s), and 3 s more.
  it('every command what it prints names is written as the project runs it, never bare and never plain npx', { timeout: compileLimit(16) }, async () => {
    // The fixture is in this repository, a pnpm workspace: its form is `pnpm exec tactiql`.
    const bare = /(?<![\w@/.-]|exec |yarn |-- |install )(?:npx )?tactiql (?:init|codegen|diff|check|print|why|transform|persist|agents|explain|<command>)(?![\w-])(?! (?:against|stopped) )/;
    // `print` of two modules, not of the whole app (10 MB, 17 s of CPU after the check): its lines that name a command,
    // "why each field" under a request and "to ask fewer" under a mutation, are the whole app's, for other names.
    const runs: string[][] = [
      ['--help'], ['print', '--help'], ['check', '--json'], ['check'], ['print', 'src/mutations.tsx', 'src/TodoList.tsx'], ['print', 'NoSuchOperationName'],
      ['why', 'src/errors.ts:1'], ['explain'], ...Object.keys(registry).map((code) => ['explain', code]),
      ['agents'], ['agents', '--all'], ['agents', '--topics'], ['agents', 'no such topic'], ...TOPIC_NAMES.map((topic) => ['agents', topic]),
    ];
    const lines: string[] = [];
    let named = 0;
    for (const args of runs) {
      const { stdout, stderr } = await tactiql(...args);
      named += (stdout + stderr).split('pnpm exec tactiql ').length - 1;
      for (const line of `${stdout}\n${stderr}`.split('\n')) if (bare.test(line)) lines.push(`${args.join(' ')}: ${line.trim().slice(0, 160)}`);
    }
    expect(lines).toEqual([]);
    expect(named).toBeGreaterThan(100);
    // The guide says where and how to run them, first, also before a topic printed alone.
    const sentence = "Run the commands below as written, in the package that has `tactiql.config.*` (a monorepo's app, not its root): `pnpm exec tactiql <command>` runs the installed CLI and never downloads one.";
    expect((await tactiql('agents')).stdout.split('\n').slice(0, 5).join('\n')).toContain(sentence);
    expect((await tactiql('agents', 'mutations')).stdout.split('\n').slice(0, 3).join('\n')).toContain(sentence);
    // What it prints differs from the shipped files only by that sentence and the form, so the sections the guide
    // mirrors (Patterns, the part that may come later) are compared as the files hold them.
    const written = (text: string) => text.replace(/ Run the commands below as written[^\n]*?of that name\.|Run the commands below as written[^\n]*?of that name\. /, '').replaceAll('pnpm exec tactiql ', 'tactiql ').trimEnd();
    const shipped = (name: string) => readFileSync(new URL(`../${name}`, import.meta.url), 'utf8');
    for (const topic of TOPIC_NAMES) expect(written((await tactiql('agents', topic)).stdout), topic).toBe(shipped(`topics/${topic}.md`).trimEnd());
    const printed = written((await tactiql('agents')).stdout);
    for (const line of shipped('agents.md').replace(' <!-- tactiql:run -->', '').split('\n').filter((line) => !line.startsWith('<!-- tactiql:'))) expect(printed).toContain(line);
  });

  it('explain prints the registry; usage problems exit with 2', async () => {
    const explained = await tactiql('explain', 'tactiql1003', '--json');
    expect(explained.status).toBe(0);
    expect(explained.json.codes[0]).toMatchObject({ code: 'TACTIQL1003', title: 'Arguments are not an object literal' });
    expect((await tactiql('explain')).stdout).toContain('TACTIQL2005  One field read with two sets of arguments on one object');
    // By code, as the guide's table.
    const listed = (await tactiql('explain')).stdout.trim().split('\n').map((line) => line.split('  ')[0]!);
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
    expect([unknown.status, unknown.stderr]).toEqual([2, 'Unknown code "TACTIQL1324". Did you mean "TACTIQL1342"? Run "pnpm exec tactiql explain" for the list.\n']);
    expect((await tactiql('explain', 'TACTIQL1910')).stderr).toContain('Did you mean "TACTIQL1010" or "TACTIQL1110"?');
    const unknownJson = await tactiql('explain', 'TACTIQL1324', '--json');
    expect([unknownJson.status, unknownJson.json.nearest]).toEqual([2, ['TACTIQL1342']]);
    // A code by the name it had before the rename: explained by the name it has now, and said so.
    const renamed = await tactiql('explain', 'nogql1342');
    expect([renamed.status, renamed.stdout, renamed.stderr]).toEqual([0, (await tactiql('explain', 'TACTIQL1342')).stdout, "nogql1342 is TACTIQL1342 now: tactiql's codes are named TACTIQL.\n"]);
    expect((await tactiql('explain', 'NOGQL1342', '--json')).json.codes[0].code).toBe('TACTIQL1342');
    const renamedUnknown = await tactiql('explain', 'NOGQL1999');
    expect([renamedUnknown.status, renamedUnknown.stderr]).toEqual([2, 'Unknown code "NOGQL1999". Did you mean "TACTIQL1099"? Run "pnpm exec tactiql explain" for the list.\n']);
    expect((await tactiql('explain', 'TACTIQL9999')).stderr).toBe('Unknown code "TACTIQL9999". Run "pnpm exec tactiql explain" for the list.\n');

    const usage = tactiqlProcess('why', 'src/errors.ts', '--json');
    expect(usage.status).toBe(2);
    // The envelope of every answer, with the problem as a diagnostic.
    expect(usage.json).toEqual({
      version: 1,
      ok: false,
      error: expect.stringContaining('<file>:<line>:<column>'),
      diagnostics: [{
        code: 'usage',
        severity: 'error',
        title: 'Usage problem',
        message: expect.stringContaining('<file>:<line>:<column>'),
        help: 'Run "pnpm exec tactiql <command> --help" for the options.',
        file: null,
        range: null,
        related: [],
      }],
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
    expect(missing.stderr).toMatch(/^No operation's name contains "NoSuchOperationAnywhere"\. The project has \d+ operations: pnpm exec tactiql print --json lists them\. /m);
    // A typo: the name it most likely meant.
    expect((await tactiql('print', 'conditions_ConditinalQuery')).stderr).toMatch(
      /^No operation's name contains "conditions_ConditinalQuery"\. Did you mean "conditions_ConditionalQuery"\? The project has \d+ operations: /m);
    expect((await tactiql('print', 'conditions_ConditinalQuery', '--json')).json.nearest).toEqual(['conditions_ConditionalQuery']);
    expect((await tactiql('print', 'NoSuchOperationAnywhere', '--json')).json).not.toHaveProperty('nearest');
    expect(missing.stdout).toBe('');
    expect(missing.status).toBe(2);
    expect((await tactiql('print', 'NoSuchOperationAnywhere', '--json')).json).toMatchObject({ ok: false, operations: [], diagnostics: [{ code: 'usage' }] });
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

/** Runs the CLI in a directory, without the fixture's config, on a compiler of its own: the test may change the project between commands. */
async function tactiqlIn(cwd: string, ...args: string[]) {
  return answer(args, inProcess ? await runHere(cwd, args, true) : runProcess(cwd, args));
}

/** A copy of the project the bundler plugins are tested with, with a config; without its module with an error unless asked. */
function project(name: string, config: object = { schema: 'schema.graphql' }, broken = false): string {
  const root = join(scratch, name);
  cpSync(join(here, '..', '..', 'unplugin', 'test', 'fixture'), root, { recursive: true, filter: (file) => broken || !file.endsWith('broken.ts') });
  linkRuntime(root);
  writeFileSync(join(root, 'tactiql.config.json'), JSON.stringify(config));
  return root;
}

describe('tactiql print', () => {
  it('lists the response key of each root field and the typenames; no fragment that nothing can include', async () => {
    const { status, json } = await tactiql('print', 'src/print/flatPages.ts', '--json');
    expect(status).toBe(0);
    const [operation] = json.operations;
    expect(operation).toMatchObject({
      name: 'flatPages_Feed_feedPagesQuery',
      variables: [{ name: 'after', type: 'String', expression: expect.any(String) }],
      rootFields: [{ responseKey: 'todoPages_adc87858', field: 'todoPages' }, { responseKey: 'viewer', field: 'viewer' }],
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
    for (const file of ['jsx.d.ts', 'modules.d.ts', 'react.d.ts', 'runtime.d.ts', 'signals.d.ts']) cpSync(join(fixture, 'src', file), join(dir, 'src', file));
    writeFileSync(join(dir, 'tactiql.config.json'), JSON.stringify({ schema: 'schema.graphql', backend: 'typescript' }));
    writeFileSync(join(dir, 'schema.graphql'), 'type Query { messages(channel: ID!, last: Int!, before: String): MessageConnection! }\n' +
      'type Message { id: ID! text: String! }\ntype MessageConnection { edges: [MessageEdge!]! pageInfo: PageInfo! }\n' +
      'type MessageEdge { cursor: String! node: Message! }\ntype PageInfo { hasPreviousPage: Boolean! startCursor: String }\n');
    writeFileSync(join(dir, 'src', 'Chat.tsx'), `import { startPages } from './graphql';

export function Chat({ channel }: { channel: string }) {
  const feed = startPages(
    (query, before: string | null = null) => query.messages({ channel, last: 20, before }),
    { previous: (page) => (page.pageInfo.hasPreviousPage ? page.pageInfo.startCursor : null) },
  );
  return <ul>{feed.pages.flatMap((page) => page.edges).map((edge) => <li key={edge.node.id}>{edge.node.text}</li>)}</ul>;
}
`);
    const text = await tactiqlIn(dir, 'print', 'src/Chat.tsx');
    expect(text.status).toBe(0);
    expect(text.stdout).toContain('# typenames: Message, MessageConnection, MessageEdge, PageInfo\n' +
      '# a feed read from its end ({ previous }): page one is the newest, loadPrevious() asks the page before the first loaded\n');
    const { json } = await tactiqlIn(dir, 'print', 'src/Chat.tsx', '--json');
    expect(json.operations).toMatchObject([{ name: 'Chat_feedPagesQuery', direction: 'previous' }]);
  });

  it('nothing to print and no error is exit 0, ok: true and empty lists, with --fields, --opportunities and --json in any combination', async () => {
    const dir = mkdtempSync(join(scratch, 'empty-'));
    mkdirSync(join(dir, 'src'));
    cpSync(join(fixture, 'tsconfig.json'), join(dir, 'tsconfig.json'));
    for (const file of ['jsx.d.ts', 'modules.d.ts', 'react.d.ts', 'runtime.d.ts', 'signals.d.ts']) cpSync(join(fixture, 'src', file), join(dir, 'src', file));
    writeFileSync(join(dir, 'tactiql.config.json'), JSON.stringify({ schema: 'schema.graphql', backend: 'typescript' }));
    writeFileSync(join(dir, 'schema.graphql'), 'type Query { hello: String }\n');
    writeFileSync(join(dir, 'src', 'page.ts'), "export const content = 'static route';\n");
    const seen: string[] = [];
    for (const selector of [[], ['src/page.ts']]) for (const fields of [[], ['--fields']]) for (const opportunities of [[], ['--opportunities']]) for (const json of [[], ['--json']]) {
      const args = ['print', ...selector, ...fields, ...opportunities, ...json];
      const run = answer(args, inProcess ? await runHere(dir, args) : runProcess(dir, args));
      const shown = run.json
        ? { ok: run.json.ok, operations: run.json.operations, diagnostics: run.json.diagnostics, fragments: run.json.fragments, opportunities: run.json.opportunities, ...(fields.length ? { errors: run.json.errors } : {}) }
        : { stderr: run.stderr.includes('No operations or fragments match.') };
      seen.push(`${args.join(' ')}: ${run.status} ${JSON.stringify(shown)}`);
      expect(run.status, args.join(' ')).toBe(0);
      expect(shown, args.join(' ')).toEqual(run.json
        ? { ok: true, operations: [], diagnostics: [], fragments: [], opportunities: opportunities.length ? { sharedRoots: [], readerLists: [] } : undefined, ...(fields.length ? { errors: 0 } : {}) }
        : { stderr: true });
    }
    expect(seen).toHaveLength(16);
  }, compileLimit(6));
});

describe("tactiql print: a <Later>'s retry", () => {
  it('says for each part what its retry asks: the part alone by its object\'s key, persisted with the query, or the whole query and why', async () => {
    const root = join(scratch, 'later-retry');
    cpSync(join(here, '..', '..', 'compiler', 'test', 'fixtures', 'later'), root, { recursive: true });
    writeFileSync(join(root, 'tactiql.config.json'), JSON.stringify({ schema: 'schema.graphql', refetch: { Todo: 'todo' } }));
    const page = await tactiqlIn(root, 'print', 'src/later/page.tsx');
    expect(page.status).toBe(0);
    expect(page.stdout).toMatch(/\n# <Later> page_TodoPage_Comments: a retry asks the part alone, by todo\(id:\): page_TodoPage_Comments_retry · id [0-9a-f]{12}\n/);
    const { json } = await tactiqlIn(root, 'print', 'src/later/page.tsx', '--json');
    expect(json.operations[0].retries).toEqual([{
      label: 'page_TodoPage_Comments',
      alone: { operation: 'page_TodoPage_Comments_retry', id: expect.stringMatching(/^[0-9a-f]{64}$/), by: 'todo', document: expect.stringContaining('todo(id: $key_id)') },
    }]);
    expect((await tactiqlIn(root, 'print', 'src/later/list.tsx')).stdout).toContain('# <Later> list_Row_Comments: a retry asks the whole query: the part is in each item of todos\n');
  }, compileLimit(2));
});

describe('tactiql transform', () => {
  it('writes the compiled project with source maps, which tsc compiles', async () => {
    const root = project('transform');
    const { status, json } = await tactiqlIn(root, 'transform', '--out-dir', 'out', '--json');
    expect(status).toBe(0);
    expect(json).toMatchObject({ version: 1, ok: true, diagnostics: [] });
    expect(json.operations.map((operation: { name: string }) => operation.name)).toEqual(['app_viewerNameQuery', 'app_todoLinesQuery']);
    // The linked runtime's declarations (its real path is outside the root and node_modules) are dependencies too, and its
    // package.json (what of it the runtime publishes, `manifestFiles`); below, the files under the root.
    const under = (path: string) => !path.startsWith('..') && !isAbsolute(path);
    const runtime = realpathSync(join(root, 'node_modules', '@tactiql', 'runtime'));
    const outside = json.files.flatMap(({ dependencies }: { dependencies: string[] }) => dependencies.filter((path) => !under(path)));
    expect(outside.length).toBeGreaterThan(0);
    expect(outside.filter((path: string) => !(resolve(root, path).startsWith(`${runtime}/`) && (/\.d\.[cm]?ts$/.test(path) || resolve(root, path) === join(runtime, 'package.json'))))).toEqual([]);
    expect(json.files.map((file: { dependencies: string[] }) => ({ ...file, dependencies: file.dependencies.filter(under) }))).toEqual(expect.arrayContaining([
      // `connect(client).query()` asked the project for every member named `query`: the generated testing module writes one.
      { file: 'src/app.ts', compiled: true, dependencies: ['schema.graphql', 'src/graphql.testing.ts', 'src/graphql.ts', 'src/todo.ts', 'tactiql.config.json', 'tsconfig.json'], dependents: [], output: 'out/src/app.ts', map: 'out/src/app.ts.map' },
      { file: 'src/todo.ts', compiled: false, dependencies: ['schema.graphql', 'src/graphql.ts', 'tactiql.config.json', 'tsconfig.json'], dependents: ['src/app.ts'], output: 'out/src/todo.ts' },
      { file: 'src/graphql.ts', compiled: false, dependencies: [], dependents: [], output: 'out/src/graphql.ts' },
    ]));
    // The linked runtime's declarations are the package's: none is written, and every module stays at its path under the root.
    expect(json.files.filter((file: { file: string; output: string }) => !file.file.startsWith('src/') || !file.output.startsWith('out/src/'))).toEqual([]);
    const compiled = readFileSync(join(root, 'out', 'src', 'app.ts'), 'utf8');
    expect(compiled.split('\n')[0]).toBe('// @ts-nocheck: compiled by tactiql; type-check the sources instead');
    expect(compiled).toContain('startQuery($tactiql_app_todoLinesQuery, { limit: limit })');
    expect(JSON.parse(readFileSync(join(root, 'out', 'src', 'app.ts.map'), 'utf8'))).toMatchObject({ file: 'app.ts', sources: ['../../src/app.ts'] });

    // A plain tsc pipeline compiles the output.
    writeFileSync(join(root, 'out', 'tsconfig.json'), JSON.stringify({
      compilerOptions: { target: 'es2022', module: 'esnext', moduleResolution: 'bundler', strict: true, skipLibCheck: true, rootDir: 'src', outDir: 'js' },
      include: ['src'],
    }));
    mkdirSync(join(root, 'out', 'node_modules', '@tactiql'), { recursive: true });
    symlinkSync(join(here, '..', '..', 'runtime'), join(root, 'out', 'node_modules', '@tactiql', 'runtime'));
    const tsc = spawnSync(process.execPath, [join(here, '..', '..', '..', 'node_modules', 'typescript', 'bin', 'tsc'), '-p', join(root, 'out')], { encoding: 'utf8' });
    expect(tsc.stdout + tsc.stderr).toBe('');
    expect(tsc.status).toBe(0);
    expect(readFileSync(join(root, 'out', 'js', 'app.js'), 'utf8')).toContain('startQuery($tactiql_app_todoLinesQuery, { limit: limit })');
  });

  it('--json lists what each output depends on, and the modules whose output reads of a module are part of', async () => {
    const root = join(scratch, 'transform-dependencies');
    cpSync(join(here, '..', '..', 'vite-plugin', 'test', 'vitest-fixture'), root, { recursive: true });
    linkRuntime(root);
    const { status, json } = await tactiqlIn(root, 'transform', 'src/queries.ts', 'src/card.ts', 'src/contact.ts', 'src/badge.ts', '--out-dir', 'out', '--json');
    expect(status).toBe(0);
    // The linked runtime's declarations (its real path is outside the root and node_modules), and its package.json, are dependencies too: a
    // new build of it compiles the modules again. Below, the files under the root.
    const files: { file: string; dependencies: string[]; dependents: string[] }[] = json.files;
    const under = (path: string) => !path.startsWith('..') && !isAbsolute(path);
    const runtime = realpathSync(join(root, 'node_modules', '@tactiql', 'runtime'));
    const outside = files.flatMap(({ dependencies }) => dependencies.filter((path) => !under(path)));
    expect(outside.length).toBeGreaterThan(0);
    expect(outside.filter((path) => !(resolve(root, path).startsWith(`${runtime}/`) && (/\.d\.[cm]?ts$/.test(path) || resolve(root, path) === join(runtime, 'package.json'))))).toEqual([]);
    expect(files.map(({ file, dependencies, dependents }) => ({ file, dependencies: dependencies.filter(under), dependents }))).toEqual([
      // The definition holds what its readers read; the parent, its child's fragment. Every
      // output depends on the config, the schema, the generated module, the tsconfig and what it imports.
      // Its readers' output depends on it too, and the specs that run it.
      // The parent's `connect(client).query()` asked the project for every member named `query`:
      // it depends on the module writing one (the generated testing module), and on any that starts to.
      { file: 'src/queries.ts', dependencies: ['schema.graphql', 'src/contact.ts', 'src/graphql.ts', 'src/name.ts', 'src/settings.ts', 'tactiql.config.ts', 'tsconfig.json'], dependents: ['src/contact.ts', 'src/name.spec.ts', 'src/name.ts', 'src/reads.spec.ts', 'src/settings.ts'] },
      { file: 'src/card.ts', dependencies: ['schema.graphql', 'src/badge.ts', 'src/graphql.testing.ts', 'src/graphql.ts', 'tactiql.config.ts', 'tsconfig.json'], dependents: ['src/reads.spec.ts'] },
      // A reader: when it changes, the definition is transformed again, also before it lists
      // it; and what used the definition's analysis (its other readers) depends on it too.
      { file: 'src/contact.ts', dependencies: ['schema.graphql', 'src/graphql.ts', 'src/name.ts', 'src/queries.ts', 'src/settings.ts', 'tactiql.config.ts', 'tsconfig.json'], dependents: ['src/name.spec.ts', 'src/name.ts', 'src/queries.ts', 'src/reads.spec.ts', 'src/settings.ts'] },
      // A child: its parent.
      { file: 'src/badge.ts', dependencies: ['schema.graphql', 'src/graphql.ts', 'tactiql.config.ts', 'tsconfig.json'], dependents: ['src/card.ts', 'src/reads.spec.ts'] },
    ]);
  });

  it("compiles a monorepo's shared package outside the root, written by its path from the directory above both", async () => {
    const root = monorepo();
    const app = join(root, 'apps', 'web');
    expect((await tactiqlIn(app, 'codegen')).status).toBe(0);
    const one = await tactiqlIn(app, 'transform', '../../packages/ui/src/TodoCard.tsx', '--stdout');
    expect(one.stderr).toBe('');
    expect(one.status).toBe(0);
    // Its reads are the query's fragment; with no argument to key, the module is written as it is.
    expect(one.stdout).toContain('export function TodoCard({ todo }: { todo: Todo })');
    const all = await tactiqlIn(app, 'transform', '--out-dir', 'out', '--json');
    expect(all.status).toBe(0);
    const files = all.json.files.map((file: { file: string; output: string; compiled: boolean }) => [file.file, file.output, file.compiled]);
    expect(files).toEqual(expect.arrayContaining([
      ['src/Shared.tsx', 'out/apps/web/src/Shared.tsx', true],
      ['../../packages/ui/src/TodoCard.tsx', 'out/packages/ui/src/TodoCard.tsx', false],
    ]));
    expect(existsSync(join(app, 'out', 'packages', 'ui', 'src', 'TodoCard.tsx'))).toBe(true);
    rmSync(root, { recursive: true, force: true });
  });

  it("in a pnpm workspace whose app links @tactiql/runtime, writes only the app's modules, which tsc compiles, and answers as where the runtime is copied in", async () => {
    const fixture = join(here, '..', '..', 'unplugin', 'test', 'fixture');
    const workspace = join(scratch, 'transform-workspace');
    const app = join(workspace, 'apps', 'web');
    const copied = join(scratch, 'transform-copied');
    for (const root of [app, copied]) {
      cpSync(fixture, root, { recursive: true, filter: (file) => !file.endsWith('broken.ts') });
      writeFileSync(join(root, 'tactiql.config.json'), JSON.stringify({ schema: 'schema.graphql' }));
      writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'web', private: true, dependencies: { '@tactiql/runtime': 'workspace:*' } }));
      // The app's own declarations, which a module needs: written to the out dir, so tsc over it passes.
      writeFileSync(join(root, 'src', 'env.d.ts'), "declare module '*.css' {\n  const classes: Record<string, string>;\n  export default classes;\n}\n");
      writeFileSync(join(root, 'src', 'styles.css'), '.todo { color: green; }\n');
      writeFileSync(join(root, 'src', 'styled.ts'), "import classes from './styles.css';\n\nexport const todoClass: string = classes.todo ?? '';\n");
    }
    // Two packages, the app linking the runtime as pnpm does: node_modules/@tactiql/runtime -> ../../../../packages/runtime,
    // whose real path is outside every node_modules.
    writeFileSync(join(workspace, 'package.json'), JSON.stringify({ name: 'workspace', private: true }));
    writeFileSync(join(workspace, 'pnpm-workspace.yaml'), "packages:\n  - 'apps/*'\n  - 'packages/*'\n");
    mkdirSync(join(workspace, 'packages'));
    symlinkSync(join(here, '..', '..', 'runtime'), join(workspace, 'packages', 'runtime'), 'dir');
    mkdirSync(join(app, 'node_modules', '@tactiql'), { recursive: true });
    symlinkSync(join('..', '..', '..', '..', 'packages', 'runtime'), join(app, 'node_modules', '@tactiql', 'runtime'), 'dir');
    // The same app with the runtime's files copied in, as npm installs it.
    copyRuntime(copied);

    const { status, json, stderr } = await tactiqlIn(app, 'transform', '--out-dir', 'out', '--json');
    expect(stderr).toBe('');
    expect(status).toBe(0);
    const files = json.files.map((file: { file: string; output: string }) => [file.file, file.output]);
    expect(files).toEqual(expect.arrayContaining([['src/app.ts', 'out/src/app.ts'], ['src/todo.ts', 'out/src/todo.ts'], ['src/graphql.ts', 'out/src/graphql.ts'],
      ['src/env.d.ts', 'out/src/env.d.ts'], ['src/styled.ts', 'out/src/styled.ts']]));
    // Nothing of the linked runtime: every file is the app's, at its path under the root.
    expect(files.filter(([file, output]: string[]) => !file!.startsWith('src/') || !output!.startsWith('out/src/'))).toEqual([]);
    // A declaration file is named: the app's own is written, the linked runtime's is refused.
    expect((await tactiqlIn(app, 'transform', 'src/env.d.ts', '--out-dir', 'one')).status).toBe(0);
    expect(readFileSync(join(app, 'one', 'src', 'env.d.ts'), 'utf8')).toContain("declare module '*.css'");
    const refused = await tactiqlIn(app, 'transform', 'node_modules/@tactiql/runtime/dist/index.d.ts', '--out-dir', 'one');
    expect(refused.status).toBe(2);
    expect(refused.stderr).toContain('is a declaration file of a package or outside the project root');
    // A plain tsc pipeline compiles the output, the runtime resolved through the app's link.
    writeFileSync(join(app, 'out', 'tsconfig.json'), JSON.stringify({
      compilerOptions: { target: 'es2022', module: 'esnext', moduleResolution: 'bundler', strict: true, skipLibCheck: true, rootDir: 'src', outDir: 'js' },
      include: ['src'],
    }));
    const tsc = spawnSync(process.execPath, [join(here, '..', '..', '..', 'node_modules', 'typescript', 'bin', 'tsc'), '-p', join(app, 'out')], { encoding: 'utf8' });
    expect(tsc.stdout + tsc.stderr).toBe('');
    expect(tsc.status).toBe(0);
    // Because of the app's env.d.ts: without it, tsc cannot type the import of styles.css.
    rmSync(join(app, 'out', 'src', 'env.d.ts'));
    const without = spawnSync(process.execPath, [join(here, '..', '..', '..', 'node_modules', 'typescript', 'bin', 'tsc'), '-p', join(app, 'out')], { encoding: 'utf8' });
    expect(without.stdout + without.stderr).toContain('styles.css');
    expect(without.status).not.toBe(0);

    // check and print answer the same in both layouts.
    const answers = async (root: string) => {
      const check = await tactiqlIn(root, 'check', '--json');
      const print = await tactiqlIn(root, 'print', 'src/app.ts', '--json');
      return { check: [check.status, check.json.diagnostics, check.json.operations], print: [print.status, print.json.operations, print.json.fragments] };
    };
    const linked = await answers(app);
    expect(linked.check[0]).toBe(0);
    expect(linked).toEqual(await answers(copied));
  }, compileLimit(6));

  it('prints one module with --stdout; writes nothing when there are errors', async () => {
    const root = project('transform-stdout', { schema: 'schema.graphql', persisted: { stripDocuments: true } }, true);
    const printed = await tactiqlIn(root, 'transform', 'src/app.ts', '--stdout');
    expect(printed.status).toBe(0);
    expect(printed.stdout).toMatch(/^\/\/ @ts-nocheck/);
    expect(printed.stdout).toContain('"id":');
    expect(printed.stdout).not.toContain('"document":');
    const broken = await tactiqlIn(root, 'transform', 'src/broken.ts', '--out-dir', 'out', '--json');
    expect(broken.status).toBe(1);
    expect(broken.json.diagnostics.map((diagnostic: { code: string }) => diagnostic.code)).toEqual(['TACTIQL1003']);
    expect(existsSync(join(root, 'out'))).toBe(false);
    expect((await tactiqlIn(root, 'transform', 'src/app.ts')).status).toBe(2);
    expect((await tactiqlIn(root, 'transform', '--stdout')).status).toBe(2);
  });
});

describe('why Type.field in an app with no operations', () => {
  it('exits 0 with an empty list', async () => {
    const root = mkdtempSync(join(scratch, 'no-operations-'));
    cpSync(join(fixture, 'schema.graphql'), join(root, 'schema.graphql'));
    mkdirSync(join(root, 'src'));
    writeFileSync(join(root, 'src', 'main.ts'), 'export const answer = 42;\n');
    writeFileSync(join(root, 'tsconfig.json'), JSON.stringify({ compilerOptions: { strict: true, module: 'preserve', target: 'es2022' }, include: ['src'] }));
    writeFileSync(join(root, 'tactiql.config.json'), JSON.stringify({ schema: 'schema.graphql', backend: 'typescript' }));
    linkRuntime(root);
    const { status, json } = await tactiqlIn(root, 'why', 'Todo.text', '--json');
    expect([status, json.ok, json.reads]).toEqual([0, true, []]);
    expect((await tactiqlIn(root, 'why', 'Todo.text')).stdout).toBe('Nothing in the project reads Todo.text.\n');
  }, compileLimit(5));
});

describe('config problems', () => {
  it('say where tactiql looked for a config and how to point at one, in the JSON envelope too', async () => {
    const empty = mkdtempSync(join(scratch, 'empty-'));
    const { status, json, stderr } = await tactiqlIn(empty, 'check', '--json');
    expect(status).toBe(2);
    expect(json).toMatchObject({ version: 1, ok: false, operations: [], diagnostics: [{ code: 'config', severity: 'error', file: null }] });
    const message: string = json.diagnostics[0].message;
    expect(message).toContain(`No tactiql config in ${empty} (looked for tactiql.config.ts, tactiql.config.mts, tactiql.config.mjs, tactiql.config.js, tactiql.config.json)`);
    expect(message).toContain('Run tactiql in the package that has the config and depends on @tactiql/cli');
    expect(message).toContain('--config <file>');
    expect(stderr).toContain('No tactiql config in');
  });

  it('name the directories below that have a config: a monorepo root, where the app package has it', async () => {
    const workspace = mkdtempSync(join(scratch, 'workspace-'));
    mkdirSync(join(workspace, 'apps', 'web'), { recursive: true });
    writeFileSync(join(workspace, 'apps', 'web', 'tactiql.config.ts'), 'export default { schema: "schema.graphql" };');
    // A pnpm workspace: the command it prints is pnpm's (see runner.test.ts for the others).
    writeFileSync(join(workspace, 'pnpm-workspace.yaml'), "packages:\n  - 'apps/*'\n");
    // Not in dependencies or build output.
    mkdirSync(join(workspace, 'node_modules', 'some-package'), { recursive: true });
    writeFileSync(join(workspace, 'node_modules', 'some-package', 'tactiql.config.ts'), '');
    const { status, json } = await tactiqlIn(workspace, 'check', '--json');
    expect(status).toBe(2);
    expect(json.diagnostics[0].message).toContain(
      'The project below it is in apps/web: run tactiql in that package, which has the config and depends on @tactiql/cli ' +
        '(cd apps/web && pnpm exec tactiql check), or pass --cwd apps/web.',
    );
  });

  it('--config: paths in the config resolve against its directory', async () => {
    const root = project('alternate');
    mkdirSync(join(root, '.tactiql'));
    writeFileSync(join(root, '.tactiql', 'probe.json'), JSON.stringify({ schema: '../schema.graphql', output: '../src/graphql.ts', tsconfig: '../tsconfig.json' }));
    const { status, json } = await tactiqlIn(root, 'check', '--config', '.tactiql/probe.json', '--json');
    expect(status).toBe(0);
    expect(json.operations).toHaveLength(2);
  });

  it('a runtime entry that does not exist is a config error that lists the entries', async () => {
    const root = project('runtime', { schema: 'schema.graphql', runtime: '@tactiql/runtime/standalon' });
    const { status, json } = await tactiqlIn(root, 'codegen', '--json');
    expect(status).toBe(2);
    expect(json.diagnostics[0]).toMatchObject({ code: 'config', file: 'tactiql.config.json' });
    expect(json.diagnostics[0].message).toContain('Set "runtime" to "@tactiql/runtime/react" (React; the default), "@tactiql/runtime/preact" (Preact)');
    expect(existsSync(join(root, 'src', 'graphql.ts'))).toBe(false);
  });
});

describe("the server's schema, as it is", () => {
  it('check compiles against a schema graphql-js calls invalid and says what graphql-js reports once, as a note', async () => {
    const root = project('schema-as-is');
    // GitHub's shape: an implementation deprecates its id where Node's is not.
    appendFileSync(join(root, 'schema.graphql'), '\ninterface Node {\n  id: ID!\n}\n\ntype Project implements Node {\n  id: ID! @deprecated\n}\n');
    const note = "the server's schema has 1 problem graphql-js reports; TactiQL compiles against it as it is: " +
      'Interface field Node.id is not deprecated, so implementation field Project.id must not be deprecated.';
    const { status, json } = await tactiqlIn(root, 'check', '--json');
    expect(json.diagnostics).toEqual([]);
    expect(status).toBe(0);
    expect(json.notes).toContain(note);
    const text = await tactiqlIn(root, 'check');
    expect(text.stdout + text.stderr).toContain(`Note: ${note}\n`);
  });

  it('a field of a type the schema does not define is TACTIQL2006, at the field in the schema file', async () => {
    const root = project('schema-untypeable');
    appendFileSync(join(root, 'schema.graphql'), '\nextend type Todo {\n  owner: Owner\n}\n');
    // Relative to the project, which the command is run in (`--cwd`), not to this process's working directory.
    const { status, json } = await tactiqlIn(root, 'check', '--json');
    expect(status).toBe(2);
    expect(json.diagnostics[0].message).toContain('TACTIQL2006 the schema refers to a type it does not define:\n  schema.graphql:18:10 - Todo.owner has type Owner');
  });
});

describe('tactiql init', () => {
  it('writes a config for the schema it finds and generates the schema module', async () => {
    const dir = mkdtempSync(join(scratch, 'init-'));
    writeFileSync(join(dir, 'api.graphql'), 'type Query { hello: String }');
    const result = await tactiqlIn(dir, 'init', '--json');
    expect(result.status).toBe(0);
    expect(result.json).toMatchObject({ version: 1, ok: true, created: ['tactiql.config.ts', 'src/graphql.ts', 'src/graphql.testing.ts', 'src/QueryRoot.tsx'] });
    expect(readFileSync(join(dir, 'tactiql.config.ts'), 'utf8')).toContain("schema: 'api.graphql'");
    expect(readFileSync(join(dir, 'src', 'graphql.ts'), 'utf8')).toContain('export type Query = {');
    // A root QueryBoundary, written once.
    expect(readFileSync(join(dir, 'src', 'QueryRoot.tsx'), 'utf8')).toContain("import { QueryBoundary } from './graphql';");
    writeFileSync(join(dir, 'src', 'QueryRoot.tsx'), '// mine\n');
    const again = await tactiqlIn(dir, 'init', '--json');
    expect(again.json.created).toEqual([]);
    expect(readFileSync(join(dir, 'src', 'QueryRoot.tsx'), 'utf8')).toBe('// mine\n');
  });

  it('gives Preact hints in a Preact project, and names the custom scalars that need a type', async () => {
    const dir = mkdtempSync(join(scratch, 'init-preact-'));
    writeFileSync(join(dir, 'schema.graphql'), 'scalar DateTime\nscalar JSON\ntype Query { now: DateTime }');
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ dependencies: { preact: '^10.0.0' } }));
    const result = await tactiqlIn(dir, 'init');
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('plugins: [tactiql(), preact()]');
    expect(result.stdout).toContain('<Suspense> (from preact/compat)');
    expect(result.stdout).not.toMatch(/\breact\(\)/);
    const hint = 'Custom scalars typed unknown: DateTime, JSON. Give them TypeScript types with "scalars" in the tactiql config: ' +
      "scalars: { DateTime: 'string' }.";
    expect(result.stdout).toContain(hint);
    const codegen = await tactiqlIn(dir, 'codegen');
    expect(codegen.stdout).toBe(`Up to date: src/graphql.ts\nUp to date: src/graphql.testing.ts\n${hint}\n`);
    expect(readFileSync(join(dir, 'tactiql.config.ts'), 'utf8')).not.toContain('signals');
  });

  it('codegen, check and print --fixture note a scalar typed as a Date, which no server sends', async () => {
    const dir = mkdtempSync(join(scratch, 'scalar-date-'));
    const typed = (type: string) => writeFileSync(join(dir, 'tactiql.config.json'), JSON.stringify({ schema: 'schema.graphql', output: 'src/graphql.ts', scalars: { DateTime: type } }));
    typed('Date');
    writeFileSync(join(dir, 'schema.graphql'), 'scalar DateTime\ntype Query { now: DateTime }');
    writeFileSync(join(dir, 'tsconfig.json'), JSON.stringify({ compilerOptions: { module: 'esnext', moduleResolution: 'bundler', strict: true }, include: ['src'] }));
    mkdirSync(join(dir, 'src'));
    linkRuntime(dir);
    writeFileSync(join(dir, 'src', 'Now.ts'), "import { startQuery } from './graphql';\nexport function Now() {\n  return startQuery().now?.getTime();\n}\n");
    const note = /"scalars" types DateTime as Date, which JSON does not have/;
    expect((await tactiqlIn(dir, 'codegen')).stderr).toMatch(note);
    expect((await tactiqlIn(dir, 'check')).stderr).toMatch(note);
    expect((await tactiqlIn(dir, 'check', '--json')).json.notes).toContainEqual(expect.stringMatching(note));
    expect((await tactiqlIn(dir, 'print', '--fixture', 'Now')).stdout).toMatch(/now: new Date\(\)[^]*\n\/\/ "scalars" types DateTime as Date/);
    typed('string');
    expect((await tactiqlIn(dir, 'check')).stderr).not.toMatch(note);
  });

  it('turns on queries as signals when a signals package is installed', async () => {
    const dir = mkdtempSync(join(scratch, 'init-signals-'));
    writeFileSync(join(dir, 'schema.graphql'), 'type Query { hello: String }');
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ dependencies: { preact: '^10.0.0', '@preact/signals': '^2.0.0' } }));
    expect((await tactiqlIn(dir, 'init')).status).toBe(0);
    expect(readFileSync(join(dir, 'tactiql.config.ts'), 'utf8')).toContain('  signals: true,\n');
    expect(readFileSync(join(dir, 'src', 'graphql.ts'), 'utf8')).toContain('import { connect as $connect } from "@tactiql/runtime/signals";');
  });
});

describe('graphql.cache.ts', () => {
  const graphcacheProject = (version: string) => {
    const dir = mkdtempSync(join(scratch, 'graphcache-'));
    writeFileSync(join(dir, 'schema.graphql'), 'type Query { a: A } type A { name: String } type B { id: ID! } union U = A | B');
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ dependencies: { '@urql/exchange-graphcache': `^${version}` } }, null, 2));
    mkdirSync(join(dir, 'node_modules', '@urql', 'exchange-graphcache'), { recursive: true });
    writeFileSync(join(dir, 'node_modules', '@urql', 'exchange-graphcache', 'package.json'), JSON.stringify({ version }));
    return dir;
  };

  it('init keeps to the document cache, says so where Graphcache is installed, and writes nothing for it', async () => {
    const dir = graphcacheProject('9.0.3');
    const { status, json } = await tactiqlIn(dir, 'init', '--json');
    expect(status).toBe(0);
    expect(json.created).toEqual(['tactiql.config.ts', 'src/graphql.ts', 'src/graphql.testing.ts', 'src/QueryRoot.tsx']);
    expect(readFileSync(join(dir, 'tactiql.config.ts'), 'utf8')).not.toContain('graphcache');
    expect(json.decisions).toContainEqual(expect.stringContaining("Cache: urql's document cache, the default. @urql/exchange-graphcache is installed and no module uses it"));
  });

  it('init writes it with graphcache: true in the config, and a client module with the generated options spread in', async () => {
    const dir = graphcacheProject('9.0.3');
    writeFileSync(join(dir, 'tactiql.config.ts'), "export default { schema: 'schema.graphql', graphcache: true };\n");
    const result = await tactiqlIn(dir, 'init', '--json');
    expect(result.status).toBe(0);
    const json = result.json;
    expect(json.created).toEqual(['src/graphql.ts', 'src/graphql.cache.ts', 'src/graphql.testing.ts', 'src/QueryRoot.tsx', 'src/client.ts']);
    // No urql client in the project: init writes one, with the generated options spread in.
    expect(json.decisions).toContain('urql: no client found; wrote src/client.ts with Graphcache and the generated keys.');
    expect(readFileSync(join(dir, 'src', 'graphql.cache.ts'), 'utf8')).toContain("U: ['A', 'B'],");
    const client = readFileSync(join(dir, 'src', 'client.ts'), 'utf8');
    expect(client).toContain("import { graphcache } from './graphql.cache';");
    // Graphcache as tactiql uses it: tactiql sees what it forwards (a query Graphcache drops its own ask of is asked once).
    expect(client).toContain("import { normalizedCache } from '@tactiql/runtime/graphcache';");
    expect(client).toContain('exchanges: [normalizedCache({ ...graphcache, updates: {} }), fetchExchange]');
    expect(json.decisions.join('\n')).not.toContain('write normalizedCache()');
    // A has no id (B has): Graphcache keeps an A inside what holds it, and the config's keys is where to say otherwise.
    expect(json.next).toContainEqual(
      'Graphcache keeps an object without a key inside the one that holds it: A has no id. When "npx --no -- tactiql check" notes one a screen ' +
        "selects, give it key fields in the config, keys: { A: ['<field>'] }, when they tell it apart from every other one anywhere in the data; " +
        "where they are embedded on purpose, embedKeyless: true in the config ends the note (the keys and embedKeyless rows of the table " +
        "in the guide's configuration.md).",
    );
  });

  it("init says which line to add to the app's own Graphcache client, and edits nothing", async () => {
    const dir = graphcacheProject('9.0.3');
    mkdirSync(join(dir, 'src'), { recursive: true });
    const own = "import { Client, fetchExchange } from '@urql/core';\nimport { cacheExchange } from '@urql/exchange-graphcache';\n\nexport const client = new Client({ url: '/graphql', exchanges: [cacheExchange({}), fetchExchange] });\n";
    writeFileSync(join(dir, 'src', 'client.ts'), own);
    const result = await tactiqlIn(dir, 'init', '--json');
    expect(result.status).toBe(0);
    const json = result.json;
    expect(json.decisions).toContainEqual(expect.stringContaining("Graphcache: in src/client.ts, write normalizedCache() from '@tactiql/runtime/graphcache' in place of Graphcache's cacheExchange(), with the same options"));
    // The app runs on Graphcache: the config it writes says so.
    expect(readFileSync(join(dir, 'tactiql.config.ts'), 'utf8')).toContain('  graphcache: true,\n');
    expect(json.created).toContain('src/graphql.cache.ts');
    expect(readFileSync(join(dir, 'src', 'client.ts'), 'utf8')).toBe(own);
  });

  it('check warns about a Graphcache older than 8.1, at its dependency', async () => {
    const root = project('graphcache-check', { schema: 'schema.graphql', graphcache: true });
    writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'app', dependencies: { '@urql/exchange-graphcache': '^8.0.0' } }, null, 2));
    mkdirSync(join(root, 'node_modules', '@urql', 'exchange-graphcache'), { recursive: true });
    writeFileSync(join(root, 'node_modules', '@urql', 'exchange-graphcache', 'package.json'), JSON.stringify({ version: '8.0.0' }));
    const { status, json } = await tactiqlIn(root, 'check', '--json');
    expect(status).toBe(0);
    expect(json.diagnostics).toEqual([expect.objectContaining({ code: 'TACTIQL1250', severity: 'warning', file: 'package.json', range: expect.objectContaining({ start: expect.objectContaining({ line: 4, column: 5 }) }) })]);
    expect(existsSync(join(root, 'src', 'graphql.cache.ts'))).toBe(true);
  });

  it('codegen --check fails on a stale file and writes nothing; codegen warns about an old Graphcache', async () => {
    const dir = graphcacheProject('7.1.0');
    writeFileSync(join(dir, 'tactiql.config.json'), JSON.stringify({ schema: 'schema.graphql', graphcache: true }));
    const run = (...args: string[]) => tactiqlIn(dir, 'codegen', ...args);
    const check = await run('--check', '--json');
    expect(check.status).toBe(1);
    expect(check.json).toMatchObject({ ok: false, stale: ['src/graphql.ts', 'src/graphql.cache.ts', 'src/graphql.testing.ts'], changed: false });
    expect(existsSync(join(dir, 'src', 'graphql.cache.ts'))).toBe(false);
    const write = await run();
    expect(write.status).toBe(0);
    expect(write.stdout).toContain('Wrote src/graphql.cache.ts');
    expect(write.stderr).toContain('warning TACTIQL1250: @urql/exchange-graphcache 7.1.0 is installed, which ignores the generated possibleTypes');
    expect((await run('--check')).status).toBe(0);
    writeFileSync(join(dir, 'src', 'graphql.cache.ts'), '// edited\n');
    const stale = await run('--check');
    expect(stale.status).toBe(1);
    expect(stale.stdout).toContain('Out of date: src/graphql.cache.ts');
    expect(readFileSync(join(dir, 'src', 'graphql.cache.ts'), 'utf8')).toBe('// edited\n');
  });
});

describe('tactiql agents', () => {
  it('prints the guide with a row for every documented code, and stays short', async () => {
    const { stdout, status } = await tactiql('agents');
    expect(status).toBe(0);
    expect(stdout).toMatch(/^# tactiql: guide for coding agents/);
    const explained = JSON.parse((await tactiql('explain', '--json')).stdout).codes;
    for (const { code, title } of explained) expect(stdout).toContain(`| ${code} | ${title} | `);
    expect(stdout).not.toContain('<!-- tactiql:recipes -->');
    // Patterns 5 to 8 (refetch and pagination), optimistic values in pattern 4 and their
    // codes made it longer, then pattern 8 as one complete feature (a hook's feed with a
    // filter, rows that run a mutation) with the Pages contract. Then queries outside
    // components: one hover-to-render example and its mistakes, and rows TACTIQL1090-1099.
    // Then signed-in apps (the visitor's api and the HTML pass, service apis, shared: true),
    // and sign-in with a signal of clients (connect(session), TACTIQL1245). Then the index of
    // topics at the top (10 lines: its heading and one line per topic, client-state the
    // seventh); the topics themselves
    // are printed on their own (`tactiql agents <topic>`), each with its own budget below.
    // Keep the hand-written part near this size; the table below it has one row per code,
    // and grows with the codes.
    const rows = stdout.split('\n').filter((line) => /^\| TACTIQL\d{4} \| /.test(line));
    expect(rows).toHaveLength(explained.length);
    // Then the costs topic's line in the index, the workflow's step after a change (tactiql diff) and diff's JSON: 3 lines.
    // (397, then 400: three lines for what a library reads by name, TACTIQL1013 and TACTIQL1352. Then 399: each command
    // a line, its --json fields and why's kinds in `tactiql agents commands`, whose line the index gains.)
    expect(stdout.split('\n').length - rows.length).toBeLessThanOrEqual(400);
    // The index: a line per topic, the task and what goes wrong, and the command.
    for (const topic of TOPIC_NAMES) expect(stdout).toContain(`→ \`pnpm exec tactiql agents ${topic}\`\n`);
  });

  /** Lines each topic may have: what it must say, and no more. */
  const TOPIC_BUDGETS: Record<Topic, number> = {
    'server-components': 130,
    auth: 130,
    pagination: 120,
    // +2: what no refetch, refetch: [] and refetch: false ask after an insert, a line each.
    // +4: a subscription's insert and remove.
    mutations: 121,
    'client-state': 120,
    testing: 185,
    // <Later> and its document first; then, for a server without @defer, the header that runs a definition the
    // details panel shares: its file, and the fixture of what that panel reads.
    'later-parts': 160,
    // startQuery(todo) and its document, a part behind a guard in a list, what a row costs, an optimistic object.
    again: 105,
    // tactiql diff's output for a list field and for a mutation's response, the fix of the first, the snapshot file.
    costs: 90,
    // Each command's --json fields; a component, what why says of its line, and what each kind means; a diagnostic's shape.
    commands: 60,
  };

  it('--topics lists the topics; a topic, or another name of it, prints it; each fits its budget', async () => {
    const list = await tactiql('agents', '--topics');
    expect(list.status).toBe(0);
    const lines = list.stdout.trimEnd().split('\n');
    expect(lines).toHaveLength(TOPIC_NAMES.length);
    lines.forEach((line, index) => expect(line).toMatch(new RegExp(`^- .+: .+ → \`pnpm exec tactiql agents ${TOPIC_NAMES[index]}\`$`)));
    for (const topic of TOPIC_NAMES) {
      const { status, stdout } = await tactiql('agents', topic);
      expect(status).toBe(0);
      expect(stdout).toMatch(new RegExp(`^# pnpm exec tactiql agents ${topic}: `));
      expect(stdout.split('\n').length, topic).toBeLessThanOrEqual(TOPIC_BUDGETS[topic]);
    }
    // A task's name or a feature's finds the topic.
    expect((await tactiql('agents', 'sign-in')).stdout).toBe((await tactiql('agents', 'auth')).stdout);
    expect((await tactiql('agents', 'load-more')).stdout).toBe((await tactiql('agents', 'pagination')).stdout);
    expect((await tactiql('agents', 'defer')).stdout).toMatch(/^# pnpm exec tactiql agents later-parts: /);
    expect((await tactiql('agents', 'Server Components')).stdout).toMatch(/^# pnpm exec tactiql agents server-components: /);
  });

  it('an unknown topic prints the list and exits 2, a usage problem', async () => {
    const { status, stdout, stderr } = await tactiql('agents', 'graphql-strings');
    expect(status).toBe(2);
    expect(stderr).toBe('No topic "graphql-strings". The topics:\n');
    expect(stdout).toBe((await tactiql('agents', '--topics')).stdout);
    // A misspelt topic: the nearest named before the list.
    const misspelt = await tactiql('agents', 'paginaton');
    expect([misspelt.status, misspelt.stderr]).toEqual([2, 'No topic "paginaton". Did you mean "pagination"? The topics:\n']);
  });

  it('--all prints the guide and every topic, each once', async () => {
    const { status, stdout } = await tactiql('agents', '--all');
    expect(status).toBe(0);
    expect(stdout.startsWith((await tactiql('agents')).stdout.trimEnd())).toBe(true);
    expect(stdout.match(/^# tactiql: guide for coding agents$/gm)).toHaveLength(1);
    for (const topic of TOPIC_NAMES) expect(stdout.match(new RegExp(`^# pnpm exec tactiql agents ${topic}: `, 'gm')), topic).toHaveLength(1);
  });

  it('every topic a recipe or a code names has a file', () => {
    for (const [code, info] of Object.entries(registry)) {
      for (const topic of [info.topic, ...info.recipes.map((recipe) => recipe.topic)]) {
        if (topic) expect(TOPIC_NAMES, `${code}: ${topic}`).toContain(topic);
      }
    }
    for (const topic of TOPIC_NAMES) expect(existsSync(join(here, '..', 'topics', `${topic}.md`)), topic).toBe(true);
  });

  it('check --fix applies every fix, in rounds, says what it changed and exits as the check after it', async () => {
    // Three problems with a fix: a method taken off the api (TACTIQL1120), api.live() without signals
    // (TACTIQL1147, a fix of the config file), a client made at the top of a server module (TACTIQL1186,
    // whose fix calls it in every module). The client in held.ts only has a fix once fetch is called on it.
    const dir = mkdtempSync(join(scratch, 'fix-'));
    const write = (file: string, text: string) => {
      mkdirSync(dirname(join(dir, file)), { recursive: true });
      writeFileSync(join(dir, file), text);
    };
    const read = (file: string) => readFileSync(join(dir, file), 'utf8');
    cpSync(join(fixture, '..', 'rsc', 'schema.graphql'), join(dir, 'schema.graphql'));
    write('tsconfig.json', JSON.stringify({ compilerOptions: { strict: true, module: 'esnext', moduleResolution: 'bundler', jsx: 'preserve', noEmit: true, types: [] }, include: ['src'] }));
    write('src/runtime.d.ts', readFileSync(join(fixture, 'src', 'runtime.d.ts'), 'utf8'));
    write('tactiql.config.json', '{\n  "schema": "schema.graphql",\n  "keyFields": false,\n  "serverComponents": true\n}\n');
    write('src/queries.ts', "import { defineQuery } from './graphql';\n\nexport const todoById = defineQuery((query, id: string) => query.todo({ id }));\n");
    write('src/held.ts', "import { connect } from './graphql';\nimport { todoById } from './queries';\n\nconst api = connect({ url: 'http://localhost/graphql' });\n" +
      "const { fetch } = api;\n\nexport async function load(id: string) {\n  return (await fetch(todoById, id))?.text;\n}\n");
    write('src/live.ts', "import { connect } from './graphql';\nimport { todoById } from './queries';\n\n" +
      "export const current = connect({ url: 'http://localhost/graphql' }).live(todoById, '1');\n\nexport function Done() {\n  return current.data.value?.done;\n}\n");
    write('src/app/home/page.tsx', "import { connect } from '../../graphql';\nimport { todoById } from '../../queries';\n\nexport const api = connect({ url: 'http://localhost/graphql' });\n\n" +
      "export default async function Page() {\n  return <p>{(await api.fetch(todoById, '1'))?.tags.join(', ')}</p>;\n}\n");
    const cli = (...args: string[]) => tactiqlIn(dir, ...args, '--config', join(dir, 'tactiql.config.json'));
    expect((await cli('codegen')).status).toBe(0);
    expect((await cli('check')).status).toBe(1);
    const fixed = await cli('check', '--fix');
    expect(fixed.status).toBe(0);
    expect(fixed.stderr.split('\n').filter((line) => /^(Fixed|Applied)/.test(line))).toEqual([
      "Fixed TACTIQL1186 at src/app/home/page.tsx:4:20: Make a client per request with React's cache() (changed src/app/home/page.tsx)",
      'Fixed TACTIQL1120 at src/held.ts:5:9: Call fetch() on api (changed src/held.ts)',
      'Fixed TACTIQL1147 at src/live.ts:4:24: Set signals: true in tactiql.config.json (changed tactiql.config.json)',
      "Fixed TACTIQL1186 at src/held.ts:4:13: Make a client per request with React's cache() (changed src/held.ts)",
      'Applied 4 fix(es)',
    ]);
    expect(read('src/held.ts')).toBe("import { cache } from 'react';\nimport { connect } from './graphql';\nimport { todoById } from './queries';\n\n" +
      "const api = cache(() => connect({ url: 'http://localhost/graphql' }));\n\nexport async function load(id: string) {\n  return (await api().fetch(todoById, id))?.text;\n}\n");
    expect(read('src/app/home/page.tsx')).toContain("export const api = cache(() => connect({ url: 'http://localhost/graphql' }));");
    expect(read('src/app/home/page.tsx')).toContain('(await api().fetch(todoById, \'1\'))?.tags');
    expect(JSON.parse(read('tactiql.config.json'))).toEqual({ signals: true, schema: 'schema.graphql', keyFields: false, serverComponents: true });
    // The schema module was generated again for signals: true.
    expect(read('src/graphql.ts')).toContain('@tactiql/runtime/signals');
    // What is left has no fix: the live query's client (a call on connect(), not a const of it).
    const after = await cli('check', '--json');
    expect(after.status).toBe(0);
    const left = after.json.diagnostics.map((diagnostic: { code: string; file: string; fix?: unknown }) => `${diagnostic.code} ${diagnostic.file} ${diagnostic.fix ? 'fix' : '-'}`);
    expect(left).toEqual(['TACTIQL1186 src/live.ts -']);
    // Nothing more to do: --json says what was fixed (nothing).
    expect((await cli('check', '--fix', '--json')).json).toMatchObject({ ok: true, fixed: [] });
  });

  it('check --fix leaves a suggested fix (TACTIQL1019) unapplied, says what it would write, and exits as the check after it', async () => {
    const dir = mkdtempSync(join(scratch, 'suggested-'));
    const write = (file: string, text: string) => {
      mkdirSync(dirname(join(dir, file)), { recursive: true });
      writeFileSync(join(dir, file), text);
    };
    cpSync(join(fixture, '..', 'rsc', 'schema.graphql'), join(dir, 'schema.graphql'));
    write('tsconfig.json', JSON.stringify({ compilerOptions: { strict: true, module: 'esnext', moduleResolution: 'bundler', noEmit: true, types: [] }, include: ['src'] }));
    write('src/runtime.d.ts', readFileSync(join(fixture, 'src', 'runtime.d.ts'), 'utf8'));
    write('tactiql.config.json', '{\n  "schema": "schema.graphql",\n  "keyFields": false\n}\n');
    const list = "import { startQuery } from './graphql';\n\ntype Iteratee<T> = ((row: T) => unknown) | string;\n" +
      'declare function sortBy<T>(rows: readonly T[], iteratee: Iteratee<T>): T[];\n\n' +
      "export function sorted() {\n  return sortBy(startQuery().todos({ limit: 10 }), 'txet').length;\n}\n";
    write('src/list.ts', list);
    const cli = (...args: string[]) => tactiqlIn(dir, ...args, '--config', join(dir, 'tactiql.config.json'));
    expect((await cli('codegen')).status).toBe(0);
    const fixed = await cli('check', '--fix');
    expect(fixed.status).toBe(1);
    expect(fixed.stderr.split('\n').filter((line) => /^(Fixed|Left|Applied|Nothing)/.test(line))).toEqual([
      "Left TACTIQL1019 at src/list.ts:7:52: Write 'text' (a suggestion: --fix does not apply it)",
      'Nothing to fix',
    ]);
    expect(readFileSync(join(dir, 'src', 'list.ts'), 'utf8')).toBe(list);
    // --json: the fix is listed with its edits, and kept in the diagnostic, flagged, for whoever chooses it.
    const json = (await cli('check', '--fix', '--json')).json;
    expect(json).toMatchObject({ ok: false, fixed: [], suggested: [{ code: 'TACTIQL1019', file: 'src/list.ts', line: 7, column: 52, description: "Write 'text'",
      edits: [{ file: 'src/list.ts', range: { start: { line: 7, column: 53 }, end: { line: 7, column: 57 } }, text: 'text' }] }] });
    expect(json.diagnostics.find((diagnostic: { code: string }) => diagnostic.code === 'TACTIQL1019').fix).toMatchObject({ suggested: true, description: "Write 'text'" });
    expect(readFileSync(join(dir, 'src', 'list.ts'), 'utf8')).toBe(list);
  });

  it('init --agents writes a marked section into AGENTS.md and replaces it the next time', async () => {
    const dir = mkdtempSync(join(scratch, 'agents-'));
    writeFileSync(join(dir, 'schema.graphql'), 'type Query { hello: String }');
    writeFileSync(join(dir, 'AGENTS.md'), '# Project rules\n\nUse tabs.\n');
    const init = () => tactiqlIn(dir, 'init', '--agents');
    expect((await init()).status).toBe(0);
    const once = readFileSync(join(dir, 'AGENTS.md'), 'utf8');
    // The start marker carries the version that wrote it: `tactiql check` notes another version's.
    const { version } = JSON.parse(readFileSync(join(here, '..', 'package.json'), 'utf8'));
    expect(once).toMatch(new RegExp(`^# Project rules\\n\\nUse tabs.\\n\\n<!-- tactiql:start ${version.replaceAll('.', '\\.')} -->\\n# tactiql: guide`));
    expect(once).toContain('prints one, from the installed version (so always current)');
    expect(once.trimEnd().endsWith('<!-- tactiql:end -->')).toBe(true);
    expect((await init()).status).toBe(0);
    expect(readFileSync(join(dir, 'AGENTS.md'), 'utf8')).toBe(once);
  });
});

describe('tactiql check: the topics of the agents guide', () => {
  /** A project with one module per thing `check` points at, and modules that use none. */
  async function topicsProject(): Promise<string> {
    const dir = mkdtempSync(join(scratch, 'topics-'));
    const write = (file: string, text: string) => {
      mkdirSync(dirname(join(dir, file)), { recursive: true });
      writeFileSync(join(dir, file), text);
    };
    cpSync(join(fixture, '..', 'rsc', 'schema.graphql'), join(dir, 'schema.graphql'));
    write('tsconfig.json', JSON.stringify({ compilerOptions: { strict: true, module: 'esnext', moduleResolution: 'bundler', jsx: 'preserve', noEmit: true, types: [] }, include: ['src'] }));
    write('src/runtime.d.ts', readFileSync(join(fixture, 'src', 'runtime.d.ts'), 'utf8'));
    write('tactiql.config.json', JSON.stringify({ schema: 'schema.graphql', keyFields: false, serverComponents: true }));
    write('src/queries.ts', "import { defineQuery } from './graphql';\n\nexport const todoById = defineQuery((query, id: string) => query.todo({ id }));\n");
    write('src/Feed.tsx', "'use client';\nimport { startPages } from './graphql';\n\nexport function Feed() {\n  const feed = startPages((query, offset = 0) => query.todos({ limit: 10, offset }), (page, offset) => (page.length ? offset + 10 : null));\n  return <ul>{feed.pages.flat().map((todo) => <li key={todo.id}>{todo.text}</li>)}</ul>;\n}\n");
    write('src/Add.tsx', "'use client';\nimport { startMutation } from './graphql';\n\nexport function Add() {\n  const mutation = startMutation();\n  return <button onClick={() => mutation.addTodo({ text: 'x' })}>Add</button>;\n}\n");
    write('src/app/page.tsx', "import { Hydrate } from '@tactiql/runtime/react';\nimport { getApi } from '../api';\nimport { todoById } from '../queries';\nimport { Feed } from '../Feed';\n\n" +
      "export default async function Page() {\n  const api = getApi();\n  const todo = await api.fetch(todoById, '1');\n  return <Hydrate api={api}><h1>{todo?.text}</h1><Feed /></Hydrate>;\n}\n");
    write('src/api.ts', "import { cache } from 'react';\nimport { connect } from './graphql';\n\nexport const getApi = cache(() => connect({ url: 'http://localhost/graphql', fetchOptions: { headers: { authorization: 'Bearer x' } } }));\n");
    write('src/Screen.test.tsx', "import { mockClient } from './graphql.testing';\n\nexport const client = mockClient({ query: { todo: { id: '1', text: 'x' } } });\n");
    write('src/Later.tsx', "'use client';\nimport { Suspense } from 'react';\nimport { startQuery } from './graphql';\nimport { todoById } from './queries';\n\n" +
      "export function Later({ id }: { id: string }) {\n  return <Suspense fallback={<p>…</p>}><Text id={id} /></Suspense>;\n}\n\nfunction Text({ id }: { id: string }) {\n  return <p>{startQuery(todoById, id)?.text}</p>;\n}\n");
    // A <Suspense> around a component without a query of its own defers nothing.
    write('src/Plain.tsx', "import { Suspense } from 'react';\n\nfunction Text() {\n  return <p>plain</p>;\n}\n\nexport function Plain() {\n  return <Suspense fallback={null}><Text /></Suspense>;\n}\n");
    expect((await tactiqlIn(dir, 'codegen')).status).toBe(0);
    return dir;
  }

  const check = async (dir: string, ...args: string[]) => answer(['check', ...args], await runHere(dir, ['check', ...args]));
  /** One project for the tests that change no module of it. */
  let unchanged: Promise<string> | undefined;
  const checkedProject = () => (unchanged ??= topicsProject());

  it('names the topics of what each checked module uses, and none for a module that uses none', async () => {
    const dir = await checkedProject();
    const expected: Record<string, string[]> = {
      'src/queries.ts': [],
      'src/Plain.tsx': [],
      'src/Feed.tsx': ['pagination'],
      'src/Add.tsx': ['mutations'],
      'src/app/page.tsx': ['server-components'],
      // A client with credentials, in a server components project.
      'src/api.ts': ['server-components', 'auth'],
      'src/Screen.test.tsx': ['testing'],
      'src/Later.tsx': ['later-parts'],
    };
    for (const [file, topics] of Object.entries(expected)) {
      const { json } = await check(dir, file, '--json');
      expect(json.topics, file).toEqual(topics);
    }
    // The whole project: each topic it uses once, in the guide's order (client-state has no syntax of its own: found by name only).
    expect((await check(dir, '--json')).json.topics).toEqual(['server-components', 'auth', 'pagination', 'mutations', 'testing', 'later-parts']);
  });

  it('names again for a module with startQuery(object), later-parts for one whose operation has a part another module defers', async () => {
    // What only the compiled operations tell: the object's type makes startQuery(todo) a read by key, the <Later> is in another module.
    const dir = mkdtempSync(join(scratch, 'compiled-topics-'));
    const write = (file: string, text: string) => {
      mkdirSync(dirname(join(dir, file)), { recursive: true });
      writeFileSync(join(dir, file), text);
    };
    cpSync(join(fixture, '..', 'later', 'schema.graphql'), join(dir, 'schema.graphql'));
    write('tsconfig.json', JSON.stringify({ compilerOptions: { strict: true, module: 'esnext', moduleResolution: 'bundler', jsx: 'preserve', noEmit: true, types: [] }, include: ['src'] }));
    write('src/runtime.d.ts', readFileSync(join(fixture, 'src', 'runtime.d.ts'), 'utf8'));
    write('tactiql.config.json', JSON.stringify({ schema: 'schema.graphql', refetch: { Todo: 'todo' } }));
    write('src/Details.tsx', "import { startQuery, type Todo } from './graphql';\n\nexport function Details({ todo }: { todo: Todo }) {\n  const more = startQuery(todo);\n  return <p>{more.done ? 'done' : 'open'}</p>;\n}\n");
    write('src/Selected.tsx', "import { Details } from './Details';\nimport { startQuery } from './graphql';\n\nexport function Selected({ id }: { id: string }) {\n  const todo = startQuery().todo({ id });\n  return todo && <Details todo={todo} />;\n}\n");
    write('src/Row.tsx', "import { Later, type Todo } from './graphql';\n\nfunction Comments({ todo }: { todo: Todo }) {\n  return <p>{todo.comments({ first: 2 }).length}</p>;\n}\n\n" +
      "export function Row({ todo }: { todo: Todo }) {\n  return <li>{todo.text}<Later pending=\"…\"><Comments todo={todo} /></Later></li>;\n}\n");
    write('src/List.tsx', "import { startQuery } from './graphql';\nimport { Row } from './Row';\n\nexport function List() {\n  return <ul>{startQuery().todos.map((todo) => <Row key={todo.id} todo={todo} />)}</ul>;\n}\n");
    expect((await tactiqlIn(dir, 'codegen')).status).toBe(0);
    const expected: Record<string, string[]> = { 'src/Details.tsx': ['again'], 'src/Selected.tsx': [], 'src/Row.tsx': ['later-parts'], 'src/List.tsx': ['later-parts'] };
    for (const [file, topics] of Object.entries(expected)) {
      const { json } = await check(dir, file, '--json');
      expect([file, json.diagnostics, json.topics]).toEqual([file, [], topics]);
    }
  });

  it('the text form ends with the commands; nothing of it with --json; nothing for a module without topics', async () => {
    const dir = await checkedProject();
    const text = await check(dir, 'src/Feed.tsx', 'src/Add.tsx');
    expect(text.stdout.trimEnd().split('\n').at(-1)).toBe('More on what these files use: `npx --no -- tactiql agents pagination`, `npx --no -- tactiql agents mutations`');
    const json = await check(dir, 'src/Feed.tsx', '--json');
    expect(json.stdout).not.toContain('More on what');
    expect(json.json.topics).toEqual(['pagination']);
    expect((await check(dir, 'src/queries.ts')).stdout).not.toContain('More on what');
  });

  it('a diagnostic names the topic of its cause', async () => {
    // A module added to the project: a project of its own.
    const dir = await topicsProject();
    writeFileSync(join(dir, 'src', 'Insert.tsx'), "'use client';\nimport { startMutation, startQuery } from './graphql';\n\n" +
      "export function Insert() {\n  const mutation = startMutation();\n  const todos = startQuery().todos({ limit: 5 });\n" +
      "  return <button onClick={() => mutation.addTodo({ text: 'x' }, { insert: { into: todos.filter((todo) => todo.done), value: { id: 'new', text: 'x' } } })}>Add</button>;\n}\n");
    const { json } = await check(dir, 'src/Insert.tsx', '--json');
    expect(json.diagnostics.map((diagnostic: { code: string; topic?: string }) => [diagnostic.code, diagnostic.topic])).toEqual([['TACTIQL1127', 'mutations']]);
  });

  it('notes a guide in AGENTS.md that another version wrote, once, without changing the exit code', async () => {
    const dir = await checkedProject();
    const { version } = JSON.parse(readFileSync(join(here, '..', 'package.json'), 'utf8'));
    const notes = async () => {
      const text = await check(dir, 'src/queries.ts');
      const json = await check(dir, 'src/queries.ts', '--json');
      expect(json.status).toBe(text.status);
      return { text: text.stderr.split('\n').filter((line) => line.startsWith('Note: ')), json: json.json.notes, status: text.status };
    };
    // No AGENTS.md, or one without tactiql's markers: nothing to say.
    expect(await notes()).toEqual({ text: [], json: undefined, status: 0 });
    writeFileSync(join(dir, 'AGENTS.md'), '# Rules\n\nUse tabs.\n');
    expect(await notes()).toEqual({ text: [], json: undefined, status: 0 });
    // This version's guide: nothing either.
    expect((await tactiqlIn(dir, 'init', '--agents')).status).toBe(0);
    expect(readFileSync(join(dir, 'AGENTS.md'), 'utf8')).toContain(`<!-- tactiql:start ${version} -->`);
    expect(await notes()).toEqual({ text: [], json: undefined, status: 0 });
    // Another version's, and one written before markers had a version: once, naming the command.
    for (const [marker, said] of [['<!-- tactiql:start 0.0.0-older -->', 'version 0.0.0-older'], ['<!-- tactiql:start -->', 'an earlier version']] as const) {
      writeFileSync(join(dir, 'AGENTS.md'), readFileSync(join(dir, 'AGENTS.md'), 'utf8').replace(/<!-- tactiql:start[^>]*-->/, marker));
      const { text, json, status } = await notes();
      expect(status).toBe(0);
      expect(text).toEqual([`Note: AGENTS.md holds the tactiql guide of ${said}; this is ${version}. Run "npx --no -- tactiql init --agents" to write this version's (topics printed by "npx --no -- tactiql agents" are always current).`]);
      expect(json).toEqual([text[0]!.slice('Note: '.length)]);
    }
  });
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
    expect(notes.map((note: { code: string; file: string; range: { start: { line: number } }; recipe: { id: string } }) =>
      `${note.code} ${note.file}:${note.range.start.line} ${note.recipe.id}`)).toEqual([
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
      related: [expect.objectContaining({ file: 'src/guards/Details.tsx', message: 'the guard "detailed" it decides' })],
    });
    // A call that could move before the query starts: the note writes the const to declare.
    expect(notes[2]).toMatchObject({
      message: expect.stringMatching(/^"isAdmin\(\)" is a call, which the query does not make where it starts, so the query cannot keep it as a condition: what <Details todo=\{todo\} \/> reads \(text, comments\) is fetched for every item of todos whatever it says\. .*\(const ok = isAdmin\(\);\)/),
    });
    expect(json.diagnostics.filter((diagnostic: { code: string }) => diagnostic.code === 'TACTIQL1101')).toEqual([]);
  });

  it('check: prints the notes and counts them', async () => {
    const { status, stderr, stdout } = await run('check');
    expect(status).toBe(0);
    // (A read by a wide key serialized, `String(comment[k])`, is TACTIQL1343's alone: its fix ends the serialization too.)
    expect(stdout + stderr).toContain('0 error(s), 4 warning(s), 8 note(s)');
    expect(stdout + stderr).toMatch(/rows\.tsx:26:24 - note TACTIQL1342: "open" is declared at line 24, after startQuery\(\)/);
  });

  it('print: lists each guard under the count; why on the read and on the guard', async () => {
    expect((await run('print', 'rows_ArgFromDataQuery')).stdout).toContain(
      '# 3 fields are fetched whatever their guard says:\n' +
      '#   fetched for every item of todos whatever "detailed" says (src/guards/Details.tsx:15, given todo.done at src/guards/rows.tsx:80: query data), around <Details todo={todo} />: 3 fields\n',
    );
    const read = (await run('why', 'src/guards/Details.tsx:7:17')).stdout;
    expect(read).toContain('  in query rows_StateAfterQuery via Details_todo: data.todo_58c353e4.text\n' +
      '    fetched whatever "open" says (declared at line 24, after startQuery(), src/guards/rows.tsx:26), around <Details todo={todo} /> ' +
      'Declared before startQuery(), it would be @include: fetched only while it holds, and the query asked again when it changes.\n');
    expect(read).toContain('    fetched for every item of todos whatever "todo.done" says (query data, src/guards/rows.tsx:47), around <Details todo={todo} />\n');
    const guard = await run('why', 'src/guards/rows.tsx:47:13', '--json');
    expect(guard.json.guarded).toEqual([expect.objectContaining({
      operation: 'rows_OfDataQuery',
      guard: expect.objectContaining({ text: 'todo.done', file: 'src/guards/rows.tsx', why: 'query data', list: 'todos' }),
      fields: [expect.objectContaining({ path: 'todos_eae30699.comments_253c1bf9' }), expect.objectContaining({ path: 'todos_eae30699.comments_253c1bf9.body' })],
    })]);
    expect((await run('why', 'src/guards/rows.tsx:26:25')).stdout).toBe(
      'src/guards/rows.tsx:26:24: "open" is a guard the query cannot compute where it starts (declared at line 24, after startQuery()). ' +
      'Declared before startQuery(), it would be @include: fetched only while it holds, and the query asked again when it changes.\n' +
      '  query rows_StateAfterQuery fetches, whatever it says: todo_58c353e4.text, todo_58c353e4.comments_253c1bf9, todo_58c353e4.comments_253c1bf9.body\n',
    );
  });

  it('print --json --fields: the guard of a spread on every field it brings, with the site and the list', async () => {
    const fields = (await run('print', 'rows_CalledQuery', '--json', '--fields')).json.operations[0].fields;
    expect(fields.find((row: { path: string }) => row.path === 'todos_eae30699.comments_253c1bf9').because).toContainEqual(expect.objectContaining({
      kind: 'read',
      file: 'src/guards/Details.tsx',
      ignoredGuard: {
        text: 'isAdmin()', file: 'src/guards/rows.tsx', line: 35, column: 28, why: 'a call',
        site: { text: '<Details todo={todo} />', file: 'src/guards/rows.tsx', line: 35, column: 41, fragment: 'Details_todo' },
        list: 'todos',
      },
    }));
  });
});

describe('print, in words an agent acts on', () => {
  it('names an interface or union whose every type an operation can hold, when they are many, and lists the rest', () => {
    const members = Array.from({ length: 14 }, (_, index) => `Kind${index}`);
    const schema = SchemaModel.fromSDL(
      `interface Node { id: ID! }\n${members.map((name) => `type ${name} implements Node { id: ID! }`).join('\n')}\n` +
        'type Payload { node: Node }\ntype Query { node(id: ID!): Node }\ntype Mutation { touch: Payload }\n',
    );
    expect(typenamesText(schema, [...members, 'Payload'].sort(), 'touchMutation')).toBe('any Node (14 types), Payload; every one: tactiql print touchMutation --json');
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
