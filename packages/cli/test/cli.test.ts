import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
const bin = join(here, '..', 'bin', 'nogql.js');
const fixture = join(here, '..', '..', 'compiler', 'test', 'fixtures', 'app');
const scratch = mkdtempSync(join(tmpdir(), 'nogql-cli-'));
const config = join(scratch, 'nogql.config.json');
writeFileSync(config, JSON.stringify({ root: fixture, schema: 'schema.graphql', backend: 'typescript' }));

afterAll(() => rmSync(scratch, { recursive: true, force: true }));

/** Runs the built CLI in the fixture; with --json, stdout must be exactly one JSON document. */
function nogql(...args: string[]) {
  const result = spawnSync(process.execPath, [bin, ...args, '--config', config], {
    cwd: fixture,
    encoding: 'utf8',
    env: { ...process.env, NO_COLOR: '1' },
  });
  const json = args.includes('--json') ? JSON.parse(result.stdout) : undefined;
  return { status: result.status, stdout: result.stdout, stderr: result.stderr, json };
}

const position = { line: expect.any(Number), column: expect.any(Number), offset: expect.any(Number) };

describe('nogql CLI', () => {
  it('check --json: one envelope, diagnostics with ranges, exit code 1 on errors', () => {
    const { status, json } = nogql('check', '--json');
    expect(status).toBe(1);
    expect(json).toMatchObject({ version: 1, ok: false, durationMs: expect.any(Number) });
    const untraceable = json.diagnostics.find((diagnostic: { file: string }) => diagnostic.file === 'src/errors.ts');
    expect(untraceable).toEqual({
      code: 'NOGQL1001',
      severity: 'error',
      title: 'Read cannot be traced to a query',
      message: expect.stringContaining('Cannot tell where "todo" comes from'),
      help: expect.stringContaining('Receive the data as a parameter'),
      file: 'src/errors.ts',
      range: { start: { line: 7, column: 10, offset: expect.any(Number) }, end: { line: 7, column: 14, offset: expect.any(Number) } },
      related: [],
    });
    const fixable = json.diagnostics.find((diagnostic: { fix?: unknown }) => diagnostic.fix);
    expect(fixable).toMatchObject({
      code: 'NOGQL1002',
      fix: { description: 'Call comments() without arguments', edits: [{ file: 'src/uncalled.ts', range: { start: position, end: position }, text: '()' }] },
    });
    const conflict = json.diagnostics.find(
      (diagnostic: { code: string; file: string }) => diagnostic.code === 'NOGQL2005' && diagnostic.file === 'src/argErrors.tsx',
    );
    expect(conflict.related).toEqual([
      { file: 'src/argErrors.tsx', range: { start: { ...position, line: 18, column: 34 }, end: position }, message: expect.any(String) },
    ]);
    expect(json.operations).toContainEqual({ name: 'TodoListQuery', kind: 'query', id: expect.stringMatching(/^[0-9a-f]{64}$/), file: 'src/TodoList.tsx' });
  });

  it('check <files>: only those modules and what their queries spread, exit code 0 without errors', () => {
    const { status, json, stderr } = nogql('check', 'src/TodoList.tsx', '--json');
    expect(status).toBe(0);
    // Callers that merge the streams get one JSON document.
    expect(stderr).toBe('');
    expect(nogql('check', 'src/TodoList.tsx').stderr).toMatch(/Checked 1 module\(s\) in \d+ms/);
    expect(json).toMatchObject({ version: 1, ok: true, diagnostics: [] });
    expect(json.operations.map((operation: { name: string }) => operation.name)).toEqual(['TodoListQuery']);
    expect(json.feeds).toEqual([]);
  });

  it('check <file>: also lists the operations elsewhere its reads are part of, a hook\'s query', () => {
    const { status, json } = nogql('check', 'src/hooks/callers.tsx', '--json');
    expect(status).toBe(0);
    expect(json.operations).toEqual([]);
    expect(json.feeds.map((operation: { name: string; file: string }) => `${operation.name} ${operation.file}`)).toEqual([
      'useTodosQuery src/hooks/useTodos.ts',
      'useTodos_useViewerQuery src/hooks/useTodos.ts',
      'useTodos_useDashboardQuery src/hooks/useTodos.ts',
    ]);
    expect(nogql('check', 'src/hooks/callers.tsx').stdout).toBe(
      '0 operation(s) OK\nReads here are fetched by query useTodosQuery in src/hooks/useTodos.ts\n' +
        'Reads here are fetched by query useTodos_useViewerQuery in src/hooks/useTodos.ts\n' +
        'Reads here are fetched by query useTodos_useDashboardQuery in src/hooks/useTodos.ts\n',
    );
  });

  it('print --json: documents, variables with their source expressions, and included fragments', () => {
    const { status, json } = nogql('print', 'src/variables.ts', 'src/TodoList.tsx', '--json');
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

  it('why: a traced read, the fragment it lands in, and every operation that includes it', () => {
    // `user.name` in TodoItem.tsx's Author component.
    const { status, json } = nogql('why', 'src/TodoItem.tsx:4:22', '--json');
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
    });
    // TodoItem renders in a mutation result too.
    expect(json.operations).toContainEqual(expect.objectContaining({ path: ['addTodo', 'author', 'name'] }));
    const human = nogql('why', 'src/TodoItem.tsx:4:22');
    expect(human.stdout).toContain('in query TodoListQuery via TodoItem_todo → TodoItem_Author_user: data.todos_');
  });

  it('why and print: what a callback reads lands where the component it is passed to calls it', () => {
    // `t.done` in the callback List passes to Row as onSelect.
    const { status, json } = nogql('why', 'src/callbacks/List.tsx:10:82', '--json');
    expect(status).toBe(0);
    expect(json.read).toMatchObject({ field: 'done', text: 't.done' });
    expect(json.landings).toEqual([
      { root: { kind: 'fragment', name: 'List_onSelect_t', file: 'src/callbacks/List.tsx' }, on: 'Todo', field: 'done', key: 'done', path: ['done'] },
    ]);
    expect(json.operations).toEqual([{
      operation: { name: 'ListQuery', kind: 'query', id: expect.any(String), file: 'src/callbacks/List.tsx' },
      via: ['Row_todo', 'List_onSelect_t'],
      path: [expect.stringMatching(/^todos_/), 'done'],
    }]);
    // Callers' callbacks are merged into the query of the component that calls them.
    const { stdout } = nogql('print', 'src/callbacks/Picker.tsx', 'src/callbacks/pickers.tsx');
    expect(stdout).toContain('# merges pickers_PickDone_onPick_todo from src/callbacks/pickers.tsx (PickDone, what Picker passes to onPick) into PickerQuery');
    expect(stdout).toContain(
      '# pickers_PickDone_onPick_todo in src/callbacks/pickers.tsx (merged where Picker calls onPick: its fields are in PickerQuery; not sent as a fragment)',
    );
    const printed = nogql('print', 'src/callbacks/pickers.tsx', '--json').json;
    expect(printed.fragments[0]).toMatchObject({
      name: 'pickers_PickDone_onPick_todo',
      calledBy: { function: 'Picker', as: 'onPick' },
      into: ['PickerQuery'],
      sent: [],
    });
  });

  it('print: a fragment as its operations send it, and where each merged fragment landed', () => {
    // Row_todo spreads what List's callback reads (`t.done`); the spread is merged into it.
    const { stdout } = nogql('print', 'src/callbacks/Row.tsx', 'src/callbacks/List.tsx');
    expect(stdout).toContain('# merges List_onSelect_t from src/callbacks/List.tsx (List, what Row passes to onSelect) into Row_todo\n');
    expect(stdout).toContain('# Row_todo in src/callbacks/Row.tsx, as ListQuery sends it\nfragment Row_todo on Todo {\n  __typename\n  done\n  id\n  text\n}');
    expect(stdout).not.toContain('...List_onSelect_t');
    const { json } = nogql('print', 'src/callbacks/Row.tsx', '--json');
    const row = json.fragments.find((fragment: { name: string }) => fragment.name === 'Row_todo');
    expect(row.document).toContain('...List_onSelect_t');
    expect(row.sent).toEqual([{ document: expect.stringContaining('  done\n'), operations: ['ListQuery'] }]);
    const list = nogql('print', 'src/callbacks/List.tsx', '--json').json.operations.find((operation: { name: string }) => operation.name === 'ListQuery');
    expect(list.fragments).toContainEqual(expect.objectContaining({ name: 'List_onSelect_t', merged: true, into: ['Row_todo'] }));
  });

  it('why: an untraceable read says which hop could not be followed', () => {
    const { status, json } = nogql('why', 'src/errors.ts:7:15', '--json');
    expect(status).toBe(1);
    expect(json.kind).toBe('untraced');
    expect(json.read).toMatchObject({ field: 'text', text: 'todo.text' });
    expect(json.untraced).toEqual({ text: 'todo', line: 7, column: 10 });
    expect(json.landings).toEqual([]);
    expect(json.diagnostics.map((diagnostic: { code: string }) => diagnostic.code)).toEqual(['NOGQL1001']);
  });

  it('why --brief: one row per read and operation; an untraced read names where the data was lost', () => {
    const { status, json } = nogql('why', 'src/TodoItem.tsx:4', '--brief', '--json');
    expect(status).toBe(0);
    expect(json.reads).toContainEqual({
      line: 4,
      column: 22,
      text: 'user.name',
      kind: 'read',
      operation: 'TodoListQuery',
      path: expect.stringMatching(/^todos_[0-9a-f]+\.author\.name$/),
    });
    for (const row of json.reads) expect(Object.keys(row).sort()).toEqual(['column', 'kind', 'line', 'operation', 'path', 'text']);
    const lost = nogql('why', 'src/soundness/lossErrors.ts:26', '--brief', '--json');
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
    const human = nogql('why', 'src/soundness/lossErrors.ts:11', '--brief');
    expect(human.stdout).toBe("11:21  sorted[0]!.text  untraced  lost at 10:18 sortBy(todos, 'text')\n");
    expect(nogql('why', 'src/soundness/lossErrors.ts:11').stdout).toContain(`It is lost at "sortBy(todos, 'text')" (10:18)`);
  });

  it('why: a line without reads lists its calls and what each does with schema data', () => {
    const { json } = nogql('why', 'src/soundness/lossErrors.ts:10', '--json');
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
    const { stdout } = nogql('why', 'src/soundness/pagesHooksSource.ts:21', '--brief');
    expect(stdout).toBe(
      'src/soundness/pagesHooksSource.ts:21: no read of schema data on this line. Its calls:\n' +
        '  21:21 .flatMap((page) => page.slice(0, 3)): .flatMap() returns schema data the compiler follows: ' +
        'reads of what it returns are explained where they are read.\n' +
        '  21:44 .slice(0, 3): .slice() returns schema data the compiler follows: reads of what it returns are explained where they are read.\n',
    );
  });

  it('why inside a structurally typed function: selected at the call sites that pass schema data', () => {
    // `user.name` in `Avatar({ user }: { user: { name: string } })`, rendered with `todo.author`.
    const { status, json } = nogql('why', 'src/sinks.tsx:6:19', '--json');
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
    const human = nogql('why', 'src/sinks.tsx:6:19').stdout;
    expect(human).toContain('not schema-typed here');
    expect(human).toContain('src/sinks.tsx:12:40 todo.author: selects User.name in operation sinks_StructuralQuery');
  });

  it('why at the call site names each field the structural type selects', () => {
    const { json } = nogql('why', 'src/sinks.tsx:12:45', '--json');
    expect(json.kind).toBe('read');
    expect(json.landings.map((landing: { on: string; field: string; structural?: boolean }) => [landing.on, landing.field, landing.structural ?? false])).toEqual([
      ['Todo', 'author', false],
      ['User', 'name', true],
    ]);
    expect(nogql('why', 'src/sinks.tsx:12:45').stdout).toContain('selects User.name (named by the type it is passed to)');
  });

  it('why file:line lists every read on the line with the column of its name', () => {
    // `return todo?.author && <Avatar user={todo.author} />;`
    const { status, json } = nogql('why', 'src/sinks.tsx:12', '--json');
    expect(status).toBe(0);
    expect(json).toMatchObject({ file: 'src/sinks.tsx', line: 12 });
    expect(json.reads.map((read: { column: number; kind: string; read: { text: string } }) => [read.column, read.kind, read.read.text])).toEqual([
      [16, 'read', 'todo?.author'],
      [45, 'read', 'todo.author'],
    ]);
    // Each column leads back to the same answer.
    expect(nogql('why', 'src/sinks.tsx:12:16', '--json').json.read.text).toBe('todo?.author');
    expect(nogql('why', 'src/sinks.tsx:12').stdout).toContain('src/sinks.tsx:12:45: todo.author');
    expect(nogql('why', 'src/sinks.tsx:1').stdout).toContain('no read of schema data on this line');
  });

  it('why in the argument list of a field means that field; nothing at the position names the nearest read', () => {
    // `  return limit ? todo.comments({ first: limit }).length : 0;` in ArgBoth.tsx.
    const line = 5;
    const text = readFileSync(join(fixture, 'src', 'ArgBoth.tsx'), 'utf8').split('\n')[line - 1]!;
    expect(text).toContain('todo.comments({ first: limit })');
    const inArguments = text.indexOf('first') + 1;
    const { json } = nogql('why', `src/ArgBoth.tsx:${line}:${inArguments}`, '--json');
    expect(json).toMatchObject({ kind: 'read', read: { field: 'comments' } });

    const none = nogql('why', `src/ArgBoth.tsx:${line}:1`, '--json').json;
    expect(none).toMatchObject({ kind: 'none', landings: [], selectedAt: [] });
    expect(none.read).toBeUndefined();
    expect(none.nearest).toEqual({ line, column: expect.any(Number), text: expect.stringMatching(/\./) });
    expect(nogql('why', `src/ArgBoth.tsx:${line}:1`).stdout).toMatch(/no read of schema data at this position\. The nearest read on line \d+ is ".+" at column \d+/);
  });

  it('explain prints the registry; usage problems exit with 2', () => {
    const explained = nogql('explain', 'nogql1003', '--json');
    expect(explained.status).toBe(0);
    expect(explained.json.codes[0]).toMatchObject({ code: 'NOGQL1003', title: 'Arguments are not an object literal' });
    expect(nogql('explain').stdout).toContain('NOGQL2005  Same fragment spread with different arguments');

    const usage = nogql('why', 'src/errors.ts', '--json');
    expect(usage.status).toBe(2);
    expect(usage.json).toMatchObject({ version: 1, ok: false, error: expect.stringContaining('<file>:<line>:<column>') });
    expect(nogql('check', 'src/nope.ts').status).toBe(2);
    expect(nogql('frobnicate').status).toBe(2);
  });

  it('has help with an example for each command', () => {
    const { stdout, status } = nogql('why', '--help');
    expect(status).toBe(0);
    expect(stdout).toContain('Example:\n  nogql why src/TodoItem.tsx:5');
  });
});

describe('nogql init', () => {
  it('writes a config for the schema it finds and generates the schema module', () => {
    const dir = mkdtempSync(join(scratch, 'init-'));
    writeFileSync(join(dir, 'api.graphql'), 'type Query { hello: String }');
    const result = spawnSync(process.execPath, [bin, 'init', '--json'], { cwd: dir, encoding: 'utf8' });
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({ version: 1, ok: true, created: ['nogql.config.ts', 'src/graphql.ts'] });
    expect(readFileSync(join(dir, 'nogql.config.ts'), 'utf8')).toContain("schema: 'api.graphql'");
    expect(readFileSync(join(dir, 'src', 'graphql.ts'), 'utf8')).toContain('export interface Query');
  });
});

describe('nogql agents', () => {
  it('prints the guide with a row for every documented code, and stays short', () => {
    const { stdout, status } = nogql('agents');
    expect(status).toBe(0);
    expect(stdout).toMatch(/^# nogql: guide for coding agents/);
    const explained = JSON.parse(nogql('explain', '--json').stdout).codes;
    for (const { code, title } of explained) expect(stdout).toContain(`| ${code} | ${title} | `);
    expect(stdout).not.toContain('<!-- nogql:recipes -->');
    // Patterns 5 to 8 (refetch and pagination), optimistic values in pattern 4 and their
    // codes made it longer, then pattern 8 as one complete feature (a hook's feed with a
    // filter, rows that run a mutation) with the Pages contract. Then queries outside
    // components: one hover-to-render example and its mistakes, and rows NOGQL1090-1099.
    // Keep it near this size.
    expect(stdout.split('\n').length).toBeLessThanOrEqual(432);
  });

  it('init --agents writes a marked section into AGENTS.md and replaces it the next time', () => {
    const dir = mkdtempSync(join(scratch, 'agents-'));
    writeFileSync(join(dir, 'schema.graphql'), 'type Query { hello: String }');
    writeFileSync(join(dir, 'AGENTS.md'), '# Project rules\n\nUse tabs.\n');
    const init = () => spawnSync(process.execPath, [bin, 'init', '--agents'], { cwd: dir, encoding: 'utf8' });
    expect(init().status).toBe(0);
    const once = readFileSync(join(dir, 'AGENTS.md'), 'utf8');
    expect(once).toMatch(/^# Project rules\n\nUse tabs.\n\n<!-- nogql:start -->\n# nogql: guide/);
    expect(once.trimEnd().endsWith('<!-- nogql:end -->')).toBe(true);
    expect(init().status).toBe(0);
    expect(readFileSync(join(dir, 'AGENTS.md'), 'utf8')).toBe(once);
  });
});
