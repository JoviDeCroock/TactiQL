/**
 * The generated object types are aliases of object types (`type Todo = { ... }`), not interfaces: TypeScript lets the
 * data stand for an index signature (`Record<string, unknown>`, `{ [key: string]: unknown }`, a type parameter
 * constrained by one), which it never lets an interface do, and TactiQL says itself where a function typed so can read
 * fields out of its sight (TACTIQL1352). A module generated before, with interfaces, is out of date for `codegen
 * --check`, and the compiler reads it as it reads the new one.
 */
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Compiler, readsAt, resolveConfig } from '@tactiql/compiler';
import { afterAll, describe, expect, it } from 'vitest';
import { compileLimit, tscDiagnostics } from '../../../vitest.shared.ts';

const here = dirname(fileURLToPath(import.meta.url));
const bin = join(here, '..', 'bin', 'tactiql.js');
const fixture = join(here, '..', '..', 'compiler', 'test', 'fixtures', 'app');
/** Inside the repository, so that the generated module resolves `@tactiql/runtime`. */
const scratchRoot = join(here, '.scratch');
mkdirSync(scratchRoot, { recursive: true });
const root = realpathSync(mkdtempSync(join(scratchRoot, 'aliases-')));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const ANALYTICS = `declare module 'analytics' {
  export function track(props: Record<string, unknown>): void;
  export function log(props: { [key: string]: unknown }): void;
  export function row<T extends Record<string, unknown>>(value: T): T;
  export function rowAny<T extends Record<string, any>>(value: T): T;
}
`;

const SCREEN = `import { log, row, rowAny, track } from 'analytics';
import { startQuery } from './graphql';

export function Screen() {
  return startQuery().todos({ limit: 5 }).map((todo) => {
    track(todo);
    log(todo);
    row(todo);
    rowAny(todo);
    return todo.text;
  });
}

export function Erased() {
  const todo = startQuery().todo({ id: '1' })!;
  return (Object.fromEntries(Object.entries(todo)) as { text: string }).text;
}
`;

copyFileSync(join(fixture, 'schema.graphql'), join(root, 'schema.graphql'));
copyFileSync(join(fixture, 'tsconfig.json'), join(root, 'tsconfig.json'));
mkdirSync(join(root, 'src'));
for (const file of ['jsx.d.ts', 'modules.d.ts', 'runtime.d.ts'])
  copyFileSync(join(fixture, 'src', file), join(root, 'src', file));
writeFileSync(join(root, 'src', 'analytics.d.ts'), ANALYTICS);
writeFileSync(join(root, 'src', 'Screen.tsx'), SCREEN);
writeFileSync(
  join(root, 'tactiql.config.json'),
  JSON.stringify({ schema: 'schema.graphql', snapshot: false, backend: 'typescript' }),
);

function tactiql(...args: string[]) {
  const result = spawnSync(process.execPath, [bin, ...args], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, NO_COLOR: '1' },
  });
  return {
    status: result.status,
    stdout: result.stdout,
    stderr: result.stderr,
    json: args.includes('--json') ? JSON.parse(result.stdout) : undefined,
  };
}

/** The module as codegen wrote it before: each object type an interface. */
const asInterfaces = (code: string) =>
  code.replace(/^export type (\w+) = \{$([\s\S]*?)^\};$/gm, 'export interface $1 {$2}');

const line = (text: string) => SCREEN.split('\n').findIndex((each) => each.includes(text)) + 1;

describe('generated object types are aliases', () => {
  it(
    'TypeScript takes the data where an index signature is asked for; TACTIQL1352 still says what may read fields out of sight',
    { timeout: compileLimit(3) },
    () => {
      expect(tactiql('codegen').status).toBe(0);
      const code = readFileSync(join(root, 'src', 'graphql.ts'), 'utf8');
      expect(code).toMatch(/^export type Todo = \{\n {2}readonly __typename: 'Todo';\n/m);
      expect(code).not.toMatch(/^export interface Todo\b/m);

      // tsc: no error in the screen (with interfaces, one at each of the first three calls: "Index signature for type
      // 'string' is missing in type 'Todo'").
      const output = tscDiagnostics(root, ['-p', join(root, 'tsconfig.json')]);
      expect(output.split('\n').filter((each) => each.includes('Screen.tsx'))).toEqual([]);

      // TactiQL: the two functions that take the data whole say so. The generic one keeps the data's type through its
      // constraint, as one constrained by Record<string, any> does (which an interface met before as well): the two are
      // answered alike.
      const checked = tactiql('check', '--json').json;
      const at = (text: string) =>
        checked.diagnostics
          .filter(
            (diagnostic: { file: string; range: { start: { line: number } } }) =>
              diagnostic.file === 'src/Screen.tsx' && diagnostic.range.start.line === line(text),
          )
          .map((diagnostic: { code: string }) => diagnostic.code);
      expect(at('track(todo)')).toEqual(['TACTIQL1352']);
      expect(at('log(todo)')).toEqual(['TACTIQL1352']);
      expect(at('row(todo)')).toEqual(at('rowAny(todo)'));
    },
  );

  it(
    'a module generated with interfaces: codegen --check says it is out of date, and the compiler reads it as it reads the new one',
    { timeout: compileLimit(2) },
    async () => {
      expect(tactiql('codegen').status).toBe(0);
      const output = join(root, 'src', 'graphql.ts');
      const aliases = readFileSync(output, 'utf8');
      const interfaces = asInterfaces(aliases);
      expect(interfaces).toMatch(/^export interface Todo \{\n {2}readonly __typename: 'Todo';\n/m);
      expect(interfaces).not.toMatch(/^export type \w+ = \{$/m);

      writeFileSync(output, interfaces);
      const stale = tactiql('codegen', '--check');
      expect(stale.status).toBe(1);
      expect(stale.stdout).toContain('Out of date: src/graphql.ts\n');
      expect(stale.stdout).toContain('Run "pnpm exec tactiql codegen" and commit what it writes.');

      // The compiler on each form: the same operations, the same diagnostics, and readsAt on a member of either.
      const config = resolveConfig({ root, schema: 'schema.graphql', snapshot: false, backend: 'typescript' });
      const compiler = await Compiler.create(config);
      try {
        const answers = (code: string) => {
          compiler.update({ overlay: { [output]: code } });
          const result = compiler.check();
          const member =
            code.indexOf('  readonly text', code.search(/^export (type Todo = |interface Todo )\{$/m)) +
            '  readonly '.length;
          return {
            operations: result.operations.map((operation) => `${operation.name}\n${operation.document}`).sort(),
            diagnostics: result.diagnostics
              .map((diagnostic) => `${diagnostic.code} ${diagnostic.file.slice(root.length)}:${diagnostic.start}`)
              .sort(),
            reads: readsAt(compiler, output, member)?.reads.map(
              (read) => `${read.file.slice(root.length)}:${read.line}:${read.column}`,
            ),
          };
        };
        const fromAliases = answers(aliases);
        expect(fromAliases.operations.length).toBeGreaterThan(0);
        expect(fromAliases.reads).toEqual([
          `/src/Screen.tsx:${line('return todo.text')}:${'    return todo.'.length + 1}`,
        ]);
        // The data through Object.entries and Object.fromEntries and cast back: one diagnostic, the same text on either form
        // (on an alias, Object.entries takes its index-signature overload, and what it gives back holds the schema types).
        const erased = (code: string) => {
          compiler.update({ overlay: { [output]: code } });
          return compiler
            .check()
            .diagnostics.filter(
              (diagnostic) => diagnostic.file.endsWith('Screen.tsx') && diagnostic.line === line('Object.fromEntries'),
            )
            .map((diagnostic) => `${diagnostic.code} ${diagnostic.recipe} ${diagnostic.message}`);
        };
        expect(erased(aliases)).toEqual([
          expect.stringContaining(
            'TACTIQL1001 drop-the-cast Cannot tell where "Object.fromEntries(Object.entries(todo)) as { text: string }" comes from: "todo" passes through ' +
              'Object.entries and Object.fromEntries here and comes back typed as { text: string; }',
          ),
        ]);
        expect(erased(interfaces)).toEqual(erased(aliases));
        // One difference, at a call TypeScript refuses with interfaces: the type parameter constrained by an index
        // signature is not inferred from an interface, so the result is typed by the constraint, which ties no field to
        // the data (TACTIQL1352). Everything else is the same.
        const fromInterfaces = answers(interfaces);
        const rowCall = `TACTIQL1352 /src/Screen.tsx:${SCREEN.indexOf('row(todo)') + 'row('.length}`;
        expect(fromAliases.diagnostics).not.toContain(rowCall);
        expect(fromInterfaces).toEqual({ ...fromAliases, diagnostics: [...fromAliases.diagnostics, rowCall].sort() });
      } finally {
        compiler.close();
      }
    },
  );
});
