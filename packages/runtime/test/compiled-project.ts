/**
 * A small project compiled by the tactiql compiler and imported from its output, as
 * later-compiled.test.ts does: the artifacts and `$parts` are the compiler's own.
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  Compiler,
  resolveConfig,
  type AfterMutation,
  type LinkedOperation,
  type MutationCache,
} from '../../compiler/src/index.ts';

const here = dirname(fileURLToPath(import.meta.url));
const sources = join(here, '..', 'src');
export const scratch = join(here, '.scratch', `compiled-project-${process.pid}`);

export type Framework = 'react' | 'preact';

// Resolve the runtime's public declarations during compilation. The emitted modules load the
// runtime sources directly so the test and its fixture share the same React or Preact bindings.
export function fixtureTsconfig(jsxImportSource: Framework) {
  return JSON.stringify({
    compilerOptions: {
      target: 'es2023',
      lib: ['es2023', 'dom'],
      module: 'esnext',
      moduleResolution: 'bundler',
      jsx: 'react-jsx',
      jsxImportSource,
      strict: true,
      noEmit: true,
      skipLibCheck: true,
      types: [],
    },
    include: ['src'],
  });
}

/** What one compile of a project wrote: each module's code before the runtime is pointed at, and its diagnostics. */
interface Compiled {
  framework: Framework;
  modules: [file: string, code: string, transformed: boolean][];
  notes: string[];
}

/**
 * The compiles of this file's projects, by everything but the framework. A project compiled for React and for Preact
 * differs only in the runtime entry its modules import (`@tactiql/runtime/react` or `/preact`, codegen's `runtime`):
 * the second framework's build takes the first one's modules with that entry swapped, and asks the checker nothing.
 * `TACTIQL_TEST_COMPILE_BOTH=1` compiles both and fails where they differ otherwise.
 */
const compiles = new Map<string, Promise<Compiled>>();

/** A module's code with the runtime's entries replaced by this package's sources. */
export const pointAtSources = (code: string) =>
  code.replace(
    /(["'])@tactiql\/runtime(?:\/([\w-]+))?\1/g,
    (_match, quote: string, entry: string | undefined) => `${quote}${join(sources, `${entry ?? 'index'}.ts`)}${quote}`,
  );

/** Writes modules of an open project into `out`, compiled and pointed at the runtime's sources, a `.tsx` as `.ts` or with the JSX pragma. */
export function writeModules(
  compiler: Compiler,
  root: string,
  files: readonly string[],
  out: string,
  jsxImportSource?: Framework,
) {
  mkdirSync(out, { recursive: true });
  for (const file of files) {
    const path = join(root, 'src', file);
    const code =
      (file.startsWith('graphql.') ? undefined : compiler.transform(path, undefined, { verify: true })?.code) ??
      readFileSync(path, 'utf8');
    writeFileSync(
      join(out, jsxImportSource ? file : file.replace(/\.tsx$/, '.ts')),
      (jsxImportSource && file.endsWith('.tsx') ? `/** @jsxImportSource ${jsxImportSource} */\n` : '') +
        pointAtSources(code),
    );
  }
}

export const swapRuntime = (code: string, from: Framework, to: Framework) =>
  code.replace(new RegExp(`(["'])@tactiql/runtime/${from}\\1`, 'g'), `$1@tactiql/runtime/${to}$1`);

async function compile(
  root: string,
  framework: Framework,
  sdl: string,
  files: Record<string, string>,
  config: Record<string, unknown>,
  allowed: readonly string[],
  inspect?: (compiler: Compiler, root: string) => void,
  edit?: (file: string, code: string) => string,
): Promise<Compiled> {
  rmSync(root, { recursive: true, force: true });
  mkdirSync(join(root, 'src'), { recursive: true });
  writeFileSync(join(root, 'schema.graphql'), sdl);
  writeFileSync(join(root, 'tsconfig.json'), fixtureTsconfig(framework));
  for (const [file, source] of Object.entries(files)) writeFileSync(join(root, 'src', file), source);
  const resolved = resolveConfig({
    root,
    schema: 'schema.graphql',
    backend: 'typescript',
    runtime: `@tactiql/runtime/${framework}`,
    ...config,
  });
  const compiler = await Compiler.create(resolved);
  try {
    const modules: Compiled['modules'] = [];
    const notes: string[] = [];
    // The generated companions too (`graphql.cache.ts` with `graphcache: true`), as the schema module.
    const companions = ['graphql.cache.ts'].filter((file) => existsSync(join(root, 'src', file)));
    for (const file of ['graphql.ts', ...companions, ...Object.keys(files)]) {
      const path = join(root, 'src', file);
      const result =
        file === 'graphql.ts' || companions.includes(file)
          ? undefined
          : compiler.transform(path, undefined, { verify: true });
      const said =
        result?.diagnostics.map(
          (diagnostic) => `${file}:${diagnostic.line}:${diagnostic.column} ${diagnostic.code} ${diagnostic.message}`,
        ) ?? [];
      const errors = said.filter(
        (line) => !/TACTIQL1349/.test(line) && !allowed.some((code) => line.includes(` ${code} `)),
      );
      notes.push(...said);
      if (errors.length) throw new Error(errors.join('\n'));
      const code =
        result?.code === undefined ? readFileSync(path, 'utf8') : edit ? edit(file, result.code) : result.code;
      modules.push([file, code, !!result]);
    }
    inspect?.(compiler, root);
    return { framework, modules, notes };
  } finally {
    compiler.close();
  }
}

/**
 * Compiles `files` (under src/) against `sdl` and imports `entry` from the output; a diagnostic of a code in `allowed` is no error.
 * `inspect` is given the compiler before it closes, and the project's directory. `edit` changes a compiled module before it is
 * written (an artifact as an older compiler wrote it).
 */
export async function build(
  name: string,
  framework: Framework,
  sdl: string,
  files: Record<string, string>,
  entry: string,
  config: Record<string, unknown> = {},
  allowed: readonly string[] = [],
  inspect?: (compiler: Compiler, root: string) => void,
  edit?: (file: string, code: string) => string,
) {
  const root = join(scratch, `${name}-${framework}`);
  // A build that inspects the compiler or edits its output compiles on its own.
  const key = inspect || edit ? undefined : JSON.stringify([name, sdl, files, entry, config, allowed]);
  let made = key === undefined ? undefined : compiles.get(key);
  if (made && process.env.TACTIQL_TEST_COMPILE_BOTH) {
    const [other, own] = [await made, await compile(root, framework, sdl, files, config, allowed, inspect, edit)];
    const swapped = other.modules.map(([file, code, transformed]) => [
      file,
      swapRuntime(code, other.framework, framework),
      transformed,
    ]);
    if (
      JSON.stringify(swapped) !== JSON.stringify(own.modules) ||
      JSON.stringify(other.notes) !== JSON.stringify(own.notes)
    )
      throw new Error(
        `${name}: the ${framework} compile differs from the ${other.framework} one by more than the runtime entry`,
      );
  }
  if (!made) {
    made = compile(root, framework, sdl, files, config, allowed, inspect, edit);
    if (key !== undefined) compiles.set(key, made);
  }
  const compiledFor = await made;
  const out = join(root, 'out');
  rmSync(out, { recursive: true, force: true });
  mkdirSync(join(out, 'src'), { recursive: true });
  writeFileSync(join(out, 'tsconfig.json'), fixtureTsconfig(framework));
  const compiled: Record<string, string> = {};
  for (const [file, written, transformed] of compiledFor.modules) {
    const code = swapRuntime(written, compiledFor.framework, framework);
    if (transformed) compiled[file] = code;
    writeFileSync(join(out, 'src', file), pointAtSources(code));
  }
  const exports = (await import(pathToFileURL(join(out, 'src', entry)).href)) as Record<string, any>;
  // `out`: the compiled modules, for a test that imports another one than `entry`.
  return { exports, compiled, notes: [...compiledFor.notes], out: join(out, 'src') };
}

/** The cache's rule after a mutation, as the project's cache has it (`compiler.afterMutation`). */
export type Rule = { readonly cache: MutationCache; readonly rows: readonly AfterMutation[] };

/**
 * What `tactiql print` works from for `files`: the project's operations, its diagnostics, and the
 * cache's rule after each mutation (with `graphcache: true` in `config`, Graphcache's), for
 * `mutationAsks`. Compiled on its own, nothing written out or imported.
 */
export async function checked(
  name: string,
  framework: Framework,
  sdl: string,
  files: Record<string, string>,
  config: Record<string, unknown> = {},
) {
  const root = join(scratch, `${name}-${framework}`);
  rmSync(root, { recursive: true, force: true });
  mkdirSync(join(root, 'src'), { recursive: true });
  writeFileSync(join(root, 'schema.graphql'), sdl);
  writeFileSync(join(root, 'tsconfig.json'), fixtureTsconfig(framework));
  for (const [file, source] of Object.entries(files)) writeFileSync(join(root, 'src', file), source);
  const compiler = await Compiler.create(
    resolveConfig({
      root,
      schema: 'schema.graphql',
      backend: 'typescript',
      runtime: `@tactiql/runtime/${framework}`,
      ...config,
    }),
  );
  try {
    const result = compiler.check();
    const queries = result.operations.filter((operation) => operation.kind === 'query');
    const rules = new Map<string, Rule>(
      result.operations
        .filter((operation) => operation.kind === 'mutation')
        .map((operation) => [operation.name, compiler.afterMutation(operation, queries)] as const),
    );
    return {
      diagnostics: result.diagnostics,
      operations: result.operations as readonly LinkedOperation[],
      queries,
      rules,
    };
  } finally {
    compiler.close();
  }
}

/** Renders a tree into a new container, with what it shows and how to take it down. */
export async function viewOf(framework: Framework, window: { document: { createElement(tag: string): unknown } }) {
  const container = window.document.createElement('div') as unknown as HTMLElement;
  // The first button, or the one whose text is `label`.
  const click = (label?: string) => {
    const buttons = [...container.querySelectorAll('button')] as unknown as {
      textContent: string | null;
      click(): void;
    }[];
    (label === undefined ? buttons[0] : buttons.find((button) => button.textContent === label))!.click();
  };
  if (framework === 'react') {
    const { createElement, StrictMode } = await import('react');
    const { createRoot } = await import('react-dom/client');
    const bindings = await import('../src/react.ts');
    const root = createRoot(container);
    return {
      h: createElement as (...args: unknown[]) => unknown,
      StrictMode: StrictMode as unknown,
      bindings: bindings as any,
      render: (tree: unknown) => root.render(tree as never),
      unmount: () => root.unmount(),
      text: () => container.textContent ?? '',
      click,
    };
  }
  const { h, render } = await import('preact');
  const bindings = await import('../src/preact.ts');
  return {
    h: h as (...args: unknown[]) => unknown,
    StrictMode: undefined,
    bindings: bindings as any,
    render: (tree: unknown) => render(tree as never, container),
    unmount: () => render(null, container),
    text: () => container.textContent ?? '',
    click,
  };
}

/** A compiled module without the `nullable` of its artifacts, as compilers before wrote a pages operation's. */
export function withoutShapes(code: string): string {
  let out = code;
  for (let at = out.indexOf(',"nullable":{'); at !== -1; at = out.indexOf(',"nullable":{')) {
    let depth = 0;
    let end = at + ',"nullable":'.length;
    for (; end < out.length; end++) {
      if (out[end] === '{') depth++;
      else if (out[end] === '}' && --depth === 0) break;
    }
    out = out.slice(0, at) + out.slice(end + 1);
  }
  return out;
}

/** An async iterable the test feeds: each `push` is an event. */
export function stream<T>() {
  const queue: T[] = [];
  let wake: (() => void) | undefined;
  return {
    push(value: T) {
      queue.push(value);
      wake?.();
    },
    async *events(): AsyncGenerator<T> {
      for (;;) {
        while (queue.length) yield queue.shift()!;
        await new Promise<void>((resolve) => (wake = resolve));
      }
    },
  };
}
