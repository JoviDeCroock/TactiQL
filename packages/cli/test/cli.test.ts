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
    const { status, json, stderr } = nogql('check', '--json');
    expect(status).toBe(1);
    expect(stderr).toMatch(/Checked the project in \d+ms/);
    expect(json).toMatchObject({ version: 1, ok: false });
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
    const { status, json } = nogql('check', 'src/TodoList.tsx', '--json');
    expect(status).toBe(0);
    expect(json).toMatchObject({ version: 1, ok: true, diagnostics: [] });
    expect(json.operations.map((operation: { name: string }) => operation.name)).toEqual(['TodoListQuery']);
  });

  it('print --json: documents, variables with their source expressions, and included fragments', () => {
    const { status, json } = nogql('print', 'src/variables.ts', 'src/TodoList.tsx', '--json');
    expect(status).toBe(0);
    const list = json.operations.find((operation: { name: string }) => operation.name === 'TodoListQuery');
    expect(list.fragments).toEqual([
      { name: 'TodoItem_Author_user', file: 'src/TodoItem.tsx' },
      { name: 'TodoItem_todo', file: 'src/TodoItem.tsx' },
      { name: 'TodoList_countDone_todos', file: 'src/TodoList.tsx' },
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
    expect(json.landings).toEqual([
      { root: { kind: 'fragment', name: 'TodoItem_Author_user', file: 'src/TodoItem.tsx' }, on: 'User', key: 'name', path: ['name'] },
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

  it('why: an untraceable read says which hop could not be followed', () => {
    const { status, json } = nogql('why', 'src/errors.ts:7:15', '--json');
    expect(status).toBe(1);
    expect(json.read).toMatchObject({ field: 'text', text: 'todo.text' });
    expect(json.untraced).toEqual({ text: 'todo', line: 7, column: 10 });
    expect(json.landings).toEqual([]);
    expect(json.diagnostics.map((diagnostic: { code: string }) => diagnostic.code)).toEqual(['NOGQL1001']);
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
    expect(stdout).toContain('Example:\n  nogql why src/TodoItem.tsx:5:20');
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
  it('prints the guide with a recipe for every documented code', () => {
    const { stdout, status } = nogql('agents');
    expect(status).toBe(0);
    expect(stdout).toMatch(/^# nogql: guide for coding agents/);
    for (const code of ['NOGQL1001', 'NOGQL1012', 'NOGQL2005']) expect(stdout).toContain(`**${code}: `);
    expect(stdout).not.toContain('<!-- nogql:recipes -->');
    expect(stdout.split("\n").length).toBeLessThan(400);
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
