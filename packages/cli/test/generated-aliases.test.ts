/**
 * The generated object types are aliases of object types (`type Todo = { ... }`), not interfaces: TypeScript lets the
 * data stand for an index signature (`Record<string, unknown>`, `{ [key: string]: unknown }`, a type parameter
 * constrained by one), which it never lets an interface do, and TactiQL says itself where a function typed so can read
 * fields out of its sight (TACTIQL1352).
 */
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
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
    'codegen --check says that an edited schema module is out of date, and what to run',
    { timeout: compileLimit(2) },
    () => {
      expect(tactiql('codegen').status).toBe(0);
      const output = join(root, 'src', 'graphql.ts');
      writeFileSync(output, `${readFileSync(output, 'utf8')}// edited\n`);
      const stale = tactiql('codegen', '--check');
      expect(stale.status).toBe(1);
      expect(stale.stdout).toContain('Out of date: src/graphql.ts\n');
      expect(stale.stdout).toContain('Run "pnpm exec tactiql codegen" and commit what it writes.');
    },
  );
});
