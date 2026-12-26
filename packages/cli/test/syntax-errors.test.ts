/**
 * A module that does not parse is TACTIQL2008 wherever the compiler meets it: its reads are a
 * guess of the parser's recovery. And a path that is not there is a usage error, not a name.
 */
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { runCli } from './in-process.ts';

const here = dirname(fileURLToPath(import.meta.url));
const todos = join(here, '..', '..', '..', 'examples', 'todos');
const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'tactiql-syntax-')));

const PAGE = `import { startQuery } from './graphql';
import { TodoText } from './TodoText';

export function Page() {
  const todo = startQuery().todo({ id: '1' });
  return todo && <TodoText todo={todo} />;
}
`;
const TEXT = `import type { Todo } from './graphql';

export function TodoText({ todo }: { todo: Todo }) {
  return <p>{todo.text}</p>;
}
`;
/** Syntax errors on two lines: the first is reported, once. */
const BROKEN = TEXT.replace('{todo.text}</p>', '{todo.text</p>').replace('export function', 'export function (');

async function project(name: string, files: Record<string, string>, tsconfig: object = {}): Promise<string> {
  const dir = join(scratch, name);
  const all: Record<string, string> = {
    'schema.graphql': readFileSync(join(todos, 'schema.graphql'), 'utf8'),
    'tactiql.config.json': JSON.stringify({ schema: 'schema.graphql', output: 'src/graphql.ts' }),
    'tsconfig.json': JSON.stringify({
      compilerOptions: {
        target: 'es2023',
        lib: ['es2023', 'dom'],
        module: 'esnext',
        moduleResolution: 'bundler',
        jsx: 'react-jsx',
        strict: true,
        noEmit: true,
        skipLibCheck: true,
        ...tsconfig,
      },
      include: ['src'],
    }),
    'src/Page.tsx': PAGE,
    'src/TodoText.tsx': TEXT,
    ...files,
  };
  for (const [path, text] of Object.entries(all)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  // The todos example's packages (react, @tactiql/runtime), as the app's node_modules.
  symlinkSync(join(todos, 'node_modules'), join(dir, 'node_modules'));
  expect((await tactiql(dir, 'codegen')).status).toBe(0);
  return dir;
}

/** Each command in this process, on a compiler of its own, as a process of its own would run it. */
const tactiql = (dir: string, ...args: string[]) => runCli(dir, args);

const AT = 'src/TodoText.tsx:3:17 - error TACTIQL2008: src/TodoText.tsx does not parse: ';

describe('a module that does not parse (TACTIQL2008)', () => {
  it('fails check, codegen, print and transform at its first error, once', async () => {
    const dir = await project('broken', { 'src/TodoText.tsx': BROKEN });
    for (const args of [
      ['check'],
      ['check', 'src/TodoText.tsx'],
      ['print'],
      ['print', 'src/TodoText.tsx'],
      ['transform', 'src/TodoText.tsx', '--stdout'],
      ['codegen', '--snapshot'],
    ]) {
      const { status, stdout, stderr } = await tactiql(dir, ...args);
      const said = stdout + stderr;
      expect(status, args.join(' ')).toBe(1);
      expect(said.split(AT).length - 1, `${args.join(' ')}:\n${said}`).toBe(1);
      if (args.join(' ') === 'check')
        expect(stderr).toContain(
          `${AT}Identifier expected (and 3 more after it). Its reads cannot be followed until it does.`,
        );
    }
    expect(() => readFileSync(join(dir, 'tactiql.operations.graphql'))).toThrow();
    // Nothing is out of date: running codegen again would not help. In --json what does not parse is a diagnostic, once.
    expect((await tactiql(dir, 'codegen', '--snapshot')).stdout).not.toContain('commit what it writes');
    const json = JSON.parse((await tactiql(dir, 'codegen', '--snapshot', '--json')).stdout);
    expect(json.diagnostics.map((each: { code: string }) => each.code)).toEqual(['TACTIQL2008']);
    expect(json.snapshot).not.toHaveProperty('unparsable');
  });

  it('in a module that reads no data, and in a .js module of a project that allows JavaScript', async () => {
    const quiet = await project('quiet', {
      'src/util.ts': 'export const twice = (n: number) => n * 2\nexport const half = (n: number => n / 2;\n',
    });
    expect((await tactiql(quiet, 'check')).stderr).toContain(
      "src/util.ts:2:32 - error TACTIQL2008: src/util.ts does not parse: ',' expected.",
    );
    const js = await project('js', { 'src/util.js': 'export const half = (n => n / 2;\n' }, { allowJs: true });
    expect((await tactiql(js, 'check')).stderr).toContain(
      "src/util.js:1:32 - error TACTIQL2008: src/util.js does not parse: ')' expected.",
    );
  });

  it('not in a file the project does not include, nor for type errors alone', async () => {
    const outside = await project('outside', { 'scripts/seed.ts': 'export const half = (n: number => n / 2;\n' });
    expect((await tactiql(outside, 'check')).status).toBe(0);
    // A type error is the type checker's to report: the module's reads are followed as they are written.
    const typed = await project('typed', {
      'src/TodoText.tsx': TEXT.replace('return <p>', 'const count: number = todo.text;\n  return <p>'),
    });
    const { status, stdout } = await tactiql(typed, 'print', 'src/Page.tsx');
    expect(status).toBe(0);
    expect(stdout).toContain('text');
  });
});

describe('a path that is not there', () => {
  // One project, unchanged by the commands: a path and a name that are not there.
  let dir: Promise<string> | undefined;
  const plain = () => (dir ??= project('paths', {}));

  it('is a usage error naming it, for every command that takes one', async () => {
    for (const args of [
      ['print', 'src/Nope.tsx'],
      ['print', 'src/Nope.tsx', '--fixture', 'TodoText'],
      ['check', 'src/Nope.tsx'],
      ['why', 'src/Nope.tsx:3'],
      ['transform', 'src/Nope.tsx', '--stdout'],
    ]) {
      const { status, stderr } = await tactiql(await plain(), ...args);
      expect(status, args.join(' ')).toBe(2);
      expect(stderr, args.join(' ')).toMatch(/^src\/Nope\.tsx: no such file\./);
    }
  });

  it('is one from the project root too, in a directory below it', async () => {
    const root = await plain();
    const config = ['--config', join(root, 'tactiql.config.json')];
    const { status, stdout } = await tactiql(join(root, 'src'), 'print', 'src/Page.tsx', ...config);
    expect(status).toBe(0);
    expect(stdout).toContain('query PageQuery');
  });

  it('nor is an operation name that matches none, alone or beside one that does', async () => {
    for (const args of [
      ['print', 'Nope'],
      ['print', 'Page', 'Nope'],
      ['print', 'Nope', '--fields'],
    ]) {
      const { status, stderr } = await tactiql(await plain(), ...args);
      expect(status, args.join(' ')).toBe(2);
      // With the operations there are, to pick from.
      expect(stderr, args.join(' ')).toMatch(/^No operation's name contains "Nope"\. The operations: \w+/m);
    }
    expect((await tactiql(await plain(), 'print', 'Page')).status).toBe(0);
    // A project that starts no query yet has none to pick from.
    const none = await project('no-operations', { 'src/Page.tsx': 'export const page = 1;\n' });
    expect((await tactiql(none, 'print', 'Nope')).stderr).toContain('"Nope". The project has no operations. ');
  });
});
