/**
 * A webpack or Rspack compiler over a copy of the fixture project, with the plugin as an app
 * adds it, and its watch: for `webpack.test.ts` (polling) and `os-events.test.ts`.
 */
import { cpSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import tactiqlRspack from '../src/rspack.ts';
import tactiqlWebpack from '../src/webpack.ts';
import { linkRuntime } from '../../compiler/test/projectRuntime.ts';
import { lookUntil } from '../../../vitest.shared.ts';

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
/** Where the projects are made: the test removes it. */
export const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'tactiql-webpack-')));

/** The field the edit adds to the fragment, as the bundle's document has it. */
export const DONE = /fragment todo_describeTodo_todo on Todo \{\\n {2}__typename\\n {2}done\\n/;

interface Watching {
  close(callback: () => void): void;
}
interface Compiler {
  watch(
    options: object,
    handler: (error: Error | null, stats?: { hasErrors(): boolean; toString(options: object): string }) => void,
  ): Watching;
}

/** A compiler of `tool` over a copy of the fixture project, its bundle in dist/main.js, the plugin given `options` too. */
export function compiler(
  tool: 'webpack' | 'rspack',
  name: string,
  options: { verify?: boolean } = {},
): { root: string; compiler: Compiler } {
  const root = join(scratch, name);
  cpSync(join(here, 'fixture'), root, { recursive: true });
  linkRuntime(root);
  const settings = {
    context: root,
    mode: 'development',
    devtool: false,
    entry: './src/app.ts',
    output: { path: join(root, 'dist'), filename: 'main.js' },
    resolve: { extensions: ['.ts', '.js'] },
    externals: [
      ({ request }: { request?: string }, callback: (error?: Error, result?: string) => void) =>
        request?.startsWith('@tactiql/') ? callback(undefined, `commonjs ${request}`) : callback(),
    ],
    module: {
      rules: [
        tool === 'webpack'
          ? { test: /\.ts$/, loader: join(here, 'strip-types-loader.cjs') }
          : { test: /\.ts$/, loader: 'builtin:swc-loader', options: { jsc: { parser: { syntax: 'typescript' } } } },
      ],
    },
    plugins: [
      (tool === 'webpack' ? tactiqlWebpack : tactiqlRspack)({ config: { schema: 'schema.graphql' }, ...options }),
    ],
  };
  const create = tool === 'webpack' ? require('webpack') : require('@rspack/core').rspack;
  return { root, compiler: create(settings) as Compiler };
}

/** The builds of a watch: how many ended, and the bundle and the warnings after each. */
export function watch(compiler: Compiler, root: string, options: object) {
  const bundles: string[] = [];
  const errors: string[] = [];
  const warnings: string[] = [];
  const watching = compiler.watch(options, (error, stats) => {
    if (error || stats?.hasErrors()) errors.push(String(error ?? stats!.toString({ all: false, errors: true })));
    warnings.push(stats?.toString({ all: false, warnings: true }) ?? '');
    bundles.push(readFileSync(join(root, 'dist', 'main.js'), 'utf8'));
  });
  return { bundles, errors, warnings, close: () => new Promise<void>((resolve) => watching.close(resolve)) };
}

export function until(condition: () => boolean, timeout = 60_000): Promise<boolean> {
  return lookUntil(condition, (seen) => seen, { timeout, every: 25 });
}

/** The edit: the fragment's module reads `done` too. */
export function editTodo(root: string): void {
  const file = join(root, 'src', 'todo.ts');
  writeFileSync(
    file,
    readFileSync(file, 'utf8').replace('return todo.text;', 'return `${todo.done ? "x" : " "} ${todo.text}`;'),
  );
}
