/**
 * `tactiql at`: what the editor shows at a position, for an agent that only runs commands. The hover, the schema's
 * definition and the reads of the field at a read; every read on a line; the lenses of a module alone; the nearest reads
 * where nothing is read. Positions in the formats tools print, the file relative to here or to the project root, lines
 * and columns counted as `why` counts them, also in a module with a byte order mark or CR LF line ends.
 * Runs in this process, one compiler for the project (as cli.test.ts does).
 */
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { format } from 'node:util';
import { Compiler } from '@tactiql/compiler';
import { afterAll, describe, expect, it } from 'vitest';
import { main, useCompilerPool } from '../dist/index.js';
import { compileLimit } from '../../../vitest.shared.ts';
import { oneAtATime } from './in-process.ts';

const here = dirname(fileURLToPath(import.meta.url));
const fixture = join(here, '..', '..', 'compiler', 'test', 'fixtures', 'app');
/** Inside the repository, so that the generated module resolves `@tactiql/runtime`. */
const scratchRoot = join(here, '.scratch');
mkdirSync(scratchRoot, { recursive: true });
const root = realpathSync(mkdtempSync(join(scratchRoot, 'at-')));

const compilers = new Map<string, Compiler>();
useCompilerPool({
  take: async (resolved) => {
    const key = JSON.stringify(resolved);
    let compiler = compilers.get(key);
    if (!compiler) compilers.set(key, (compiler = await Compiler.create(resolved)));
    return compiler;
  },
  give: () => {},
});
afterAll(() => {
  for (const compiler of compilers.values()) compiler.close();
  rmSync(root, { recursive: true, force: true });
});

const LIST = `import { startQuery, type Todo } from './graphql';
import { Details } from './Details';

export function Row({ todo }: { todo: Todo }) {
  return <li>{todo.text} {todo.done ? 'done' : ''}</li>;
}

export function List({ selected }: { selected: string }) {
  const todos = startQuery().todos({ limit: 50 });
  return (
    <ul>
      {todos.map((todo) => <Row key={todo.id} todo={todo} />)}
      <Details todo={todos.find((todo) => todo.id === selected)} />
    </ul>
  );
}
`;

const FILES: Record<string, string> = {
  'src/List.tsx': LIST,
  'src/Details.tsx': `import type { Todo } from './graphql';

export function Details({ todo }: { todo: Todo | undefined }) {
  if (!todo) return null;
  return <p>{todo.text}</p>;
}
`,
  'src/Add.tsx': `import { startMutation } from './graphql';

export function Add() {
  const mutation = startMutation();
  return <button onClick={async () => console.log((await mutation.addTodo({ text: 'x' })).id)}>Add</button>;
}
`,
  'src/plain.ts': `export const answer = 42;
`,
  // A byte order mark, and a read on its first line.
  'src/Bom.tsx': `\uFEFFimport type { Todo } from './graphql'; export const Bom = ({ todo }: { todo: Todo }) => <b>{todo.text}</b>;

export const BomDone = ({ todo }: { todo: Todo }) => <i>{todo.done}</i>;
`,
  'src/Crlf.tsx': `import type { Todo } from './graphql';\r\n\r\nexport function Crlf({ todo }: { todo: Todo }) {\r\n  return <b>{todo.text}</b>;\r\n}\r\n`,
};

copyFileSync(join(fixture, 'schema.graphql'), join(root, 'schema.graphql'));
copyFileSync(join(fixture, 'tsconfig.json'), join(root, 'tsconfig.json'));
mkdirSync(join(root, 'src'));
for (const file of ['jsx.d.ts', 'modules.d.ts', 'runtime.d.ts'])
  copyFileSync(join(fixture, 'src', file), join(root, 'src', file));
for (const [file, text] of Object.entries(FILES)) writeFileSync(join(root, file), text);
writeFileSync(
  join(root, 'tactiql.config.json'),
  JSON.stringify({ schema: 'schema.graphql', snapshot: false, backend: 'typescript' }),
);

interface Run {
  status: number;
  stdout: string;
  stderr: string;
  json?: any;
}

function tactiql(cwd: string, ...args: string[]): Promise<Run> {
  return oneAtATime(() => captured(cwd, args));
}

async function captured(cwd: string, args: string[]): Promise<Run> {
  const out: string[] = [];
  const err: string[] = [];
  const saved = {
    log: console.log,
    error: console.error,
    write: process.stdout.write,
    exitCode: process.exitCode,
    color: process.env.NO_COLOR,
  };
  console.log = (...values: unknown[]) => void out.push(`${format(...values)}\n`);
  console.error = (...values: unknown[]) => void err.push(`${format(...values)}\n`);
  process.stdout.write = ((chunk: string | Uint8Array) => (
    out.push(String(chunk)),
    true
  )) as typeof process.stdout.write;
  process.env.NO_COLOR = '1';
  process.exitCode = undefined;
  try {
    await main([...args, '--cwd', cwd]);
    const stdout = out.join('');
    return {
      status: Number(process.exitCode ?? 0),
      stdout,
      stderr: err.join(''),
      ...(args.includes('--json') ? { json: JSON.parse(stdout) } : {}),
    };
  } finally {
    console.log = saved.log;
    console.error = saved.error;
    process.stdout.write = saved.write;
    process.exitCode = saved.exitCode;
    if (saved.color === undefined) delete process.env.NO_COLOR;
    else process.env.NO_COLOR = saved.color;
  }
}

const at = (...args: string[]) => tactiql(root, 'at', ...args);
/** 1-based column of the first `text` after `after` on a line of a module's text. */
const columnOf = (line: string, after: string) => line.indexOf('text', line.indexOf(after)) + 1;

describe('tactiql at', () => {
  it(
    'at a read: the hover, the schema and the reads of the field; every read on a line; nothing read there names the nearest',
    { timeout: compileLimit(6) },
    async () => {
      expect((await tactiql(root, 'codegen')).status).toBe(0);
      const column = columnOf(LIST.split('\n')[4]!, 'todo.text');
      const text = await at(`src/List.tsx:5:${column + 2}`);
      expect(text.status).toBe(0);
      expect(text.stdout).toMatch(
        new RegExp(
          `^src/List\\.tsx:5:${column}  todo\\.text  Todo\\.text · in fragment \\w+\n` +
            '  ListQuery · up to 50 todos\n' +
            '  schema: schema\\.graphql:44:3\n' +
            '  4 reads of Todo\\.text in the project \\(--reads lists them; .*tactiql why src/List\\.tsx:5:\\d+ traces this one\\)\n$',
        ),
      );

      // --reads: the reads as `why Todo.text` lists them, line for line.
      const listed = (await at(`src/List.tsx:5:${column}`, '--reads')).stdout
        .split('\n')
        .filter((line) => line.startsWith('    '))
        .map((line) => line.trim());
      const why = (await tactiql(root, 'why', 'Todo.text')).stdout.trim().split('\n');
      expect(listed).toEqual(why);
      expect(listed).toHaveLength(4);

      // --json: the same, the list of reads always there.
      const json = (await at(`src/List.tsx:5:${column}`, '--json')).json;
      expect(json).toMatchObject({ ok: true, file: 'src/List.tsx', line: 5, column });
      expect(json.reads).toHaveLength(1);
      expect(json.reads[0]).toMatchObject({
        line: 5,
        column,
        text: 'todo.text',
        fields: ['Todo.text'],
        landsIn: { kind: 'fragment' },
        operations: [{ name: 'ListQuery', kind: 'query', limits: 'up to 50 todos' }],
        schema: [{ coordinate: 'Todo.text', file: 'schema.graphql', line: 44, column: 3 }],
      });
      expect(
        json.reads[0].fieldReads.map((read: { file: string; line: number }) => `${read.file}:${read.line}`),
      ).toEqual(['src/Bom.tsx:1', 'src/Crlf.tsx:4', 'src/Details.tsx:5', 'src/List.tsx:5']);

      // A line: every read on it, by column.
      const line = (await at('src/List.tsx:5', '--json')).json;
      expect(line.reads.map((read: { text: string; fields: string[] }) => [read.text, read.fields])).toEqual([
        ['todo.text', ['Todo.text']],
        ['todo.done', ['Todo.done']],
      ]);
      expect((await at('src/List.tsx:5')).stdout.split('\n\n')).toHaveLength(2);

      // Nothing read at the column: exit 1, the reads on the line named; on a line without reads, the nearest above and below.
      const none = await at('src/List.tsx:5:1');
      expect(none.status).toBe(1);
      expect(none.stdout).toBe(
        `No read at src/List.tsx:5:1. On this line: 5:${column} todo.text, 5:${LIST.split('\n')[4]!.indexOf('todo.done') + 'todo.'.length + 1} todo.done.\n`,
      );
      const blank = await at('src/List.tsx:7', '--json');
      expect(blank.status).toBe(1);
      expect(blank.json).toMatchObject({
        ok: false,
        reads: [],
        nearest: [{ line: 5, text: 'todo.done' }, { line: 9 }],
      });
      expect((await at('src/plain.ts:1')).stdout).toBe('No read at src/plain.ts:1. The module reads no schema data.\n');
    },
  );

  it(
    'takes positions as tools print them, the file relative to here or to the root; usage problems exit 2',
    { timeout: compileLimit(2) },
    async () => {
      const column = columnOf(LIST.split('\n')[4]!, 'todo.text');
      const place = async (cwd: string, spec: string) => {
        const result = await tactiql(
          cwd,
          'at',
          spec,
          '--json',
          ...(cwd === root ? [] : ['--config', join(root, 'tactiql.config.json')]),
        );
        return [result.status, result.json.reads?.[0] && `${result.json.reads[0].line}:${result.json.reads[0].column}`];
      };
      const expected = [0, `5:${column}`];
      expect(await place(root, `src/List.tsx:5:${column}`)).toEqual(expected);
      expect(await place(root, `src/List.tsx(5,${column + 1})`)).toEqual(expected);
      expect(await place(root, `src/List.tsx:5:${column}-5:${column + 8}`)).toEqual(expected);
      expect(await place(root, `src/List.tsx:5:${column}:`)).toEqual(expected);
      // From src/: relative to there, or to the project's root.
      expect(await place(join(root, 'src'), `List.tsx:5:${column}`)).toEqual(expected);
      expect(await place(join(root, 'src'), `src/List.tsx:5:${column}`)).toEqual(expected);

      expect((await at()).status).toBe(2);
      expect((await at('src/Nope.tsx:1')).status).toBe(2);
      const past = await at('src/List.tsx:99');
      expect(past.status).toBe(2);
      expect(past.stderr).toContain('src/List.tsx has 16 lines: line 99 is past its end.');
      expect((await at('src/List.tsx:0')).stderr).toContain('src/List.tsx has 16 lines: the first is line 1.');
    },
  );

  it(
    'counts lines and columns as why does in a module with a byte order mark or CR LF line ends',
    { timeout: compileLimit(2) },
    async () => {
      // As an editor and a diagnostic count them: the byte order mark is no column.
      const lines = (file: string) => FILES[file]!.replace(/^\uFEFF/, '').split(/\r?\n/);
      const nameOf = (line: string, read: string) => line.indexOf(read) + read.lastIndexOf('.') + 2;
      const places = [
        ['src/Bom.tsx', 1, 'todo.text'],
        ['src/Bom.tsx', 3, 'todo.done'],
        ['src/Crlf.tsx', 4, 'todo.text'],
      ] as const;
      for (const [file, line, read] of places) {
        const column = nameOf(lines(file)[line - 1]!, read);
        const json = (await at(`${file}:${line}:${column}`, '--json')).json;
        expect(json.reads[0]).toMatchObject({ line, column, text: read });
        // A line: its reads, the line end left out; the same places as why's.
        expect(
          (await at(`${file}:${line}`, '--json')).json.reads.map((each: { column: number }) => each.column),
        ).toEqual([column]);
        const why = (await tactiql(root, 'why', `${file}:${line}`, '--brief', '--json')).json;
        expect(why.reads.map((row: { line: number; column: number }) => `${row.line}:${row.column}`)).toEqual([
          `${line}:${column}`,
        ]);
      }
    },
  );

  it(
    'a field of the generated module: the schema and the reads; a module alone: its lenses, --resolve what needs a whole check',
    { timeout: compileLimit(3) },
    async () => {
      const generated = readFileSync(join(root, 'src', 'graphql.ts'), 'utf8').split('\n');
      const todo = generated.findIndex((line) => line.startsWith('export interface Todo '));
      const member = generated.findIndex((line, index) => index > todo && /^ {2}(readonly )?text\b/.test(line)) + 1;
      const field = await at(`src/graphql.ts:${member}`);
      expect(field.status).toBe(0);
      expect(field.stdout).toMatch(
        new RegExp(
          `^src/graphql\\.ts:${member}:\\d+  text  Todo\\.text\n  schema: schema\\.graphql:44:3\n  4 reads of Todo\\.text in the project \\(--reads lists them\\)\n$`,
        ),
      );
      expect((await at('src/graphql.ts')).status).toBe(2);

      const list = await at('src/List.tsx');
      expect(list.status).toBe(0);
      expect(list.stdout).toMatch(
        /^src\/List\.tsx:4:1  fragment List_Row_todo on Todo · 2 fields read here\nsrc\/List\.tsx:9:17  ListQuery · query · \d+ fields · up to 50 todos\n\n--resolve adds /,
      );
      const add = await at('src/Add.tsx', '--resolve');
      expect(add.stdout).toMatch(
        /^src\/Add\.tsx:5:\d+  \w+ · mutation · \d+ fields? · after it: 1 query asked again\n  ListQuery: asked again: /,
      );
      expect(add.stdout).not.toContain('--resolve');
      const json = (await at('src/Add.tsx', '--resolve', '--json')).json;
      expect(json).toMatchObject({
        ok: true,
        file: 'src/Add.tsx',
        lenses: [
          { kind: 'operation', operationKind: 'mutation', line: 5, resolved: true, after: { asked: ['ListQuery'] } },
        ],
      });

      const plain = await at('src/plain.ts');
      expect(plain.status).toBe(1);
      expect(plain.stdout).toContain('src/plain.ts starts no request and makes no fragment.');
    },
  );
});
