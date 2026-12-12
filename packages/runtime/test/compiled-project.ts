/**
 * A small project compiled by the nogql compiler and imported from its output, as
 * later-compiled.test.ts does: the artifacts and `$parts` are the compiler's own.
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Compiler, resolveConfig } from '../../compiler/src/index.ts';

const here = dirname(fileURLToPath(import.meta.url));
const sources = join(here, '..', 'src');
export const scratch = join(here, '.scratch', `compiled-project-${process.pid}`);

export type Framework = 'react' | 'preact';

/** Compiles `files` (under src/) against `sdl` and imports `entry` from the output; a diagnostic of a code in `allowed` is no error. */
export async function build(name: string, framework: Framework, sdl: string, files: Record<string, string>, entry: string, config: Record<string, unknown> = {}, allowed: readonly string[] = []) {
  const root = join(scratch, `${name}-${framework}`);
  rmSync(root, { recursive: true, force: true });
  mkdirSync(join(root, 'src'), { recursive: true });
  const tsconfig = (paths: boolean) =>
    JSON.stringify({
      compilerOptions: {
        target: 'es2023', lib: ['es2023', 'dom'], module: 'esnext', moduleResolution: 'bundler', jsx: 'react-jsx', jsxImportSource: framework,
        strict: true, noEmit: true, skipLibCheck: true, types: [],
        ...(paths ? { paths: { '@nogql/runtime': [join(sources, 'index.ts')], '@nogql/runtime/*': [join(sources, '*.ts')] } } : {}),
      },
      include: ['src'],
    });
  writeFileSync(join(root, 'schema.graphql'), sdl);
  // Without `paths` to the runtime's sources: with them the compiler's analysis follows refetch(query) into the
  // runtime's own code and does not come back (a compiler issue of its own).
  writeFileSync(join(root, 'tsconfig.json'), tsconfig(false));
  for (const [file, source] of Object.entries(files)) writeFileSync(join(root, 'src', file), source);
  const resolved = resolveConfig({ root, schema: 'schema.graphql', backend: 'typescript', runtime: `@nogql/runtime/${framework}`, ...config });
  const compiler = await Compiler.create(resolved);
  try {
    compiler.writeSchemaModule();
    compiler.update({ created: [resolved.output] });
    const out = join(root, 'out');
    mkdirSync(join(out, 'src'), { recursive: true });
    writeFileSync(join(out, 'tsconfig.json'), tsconfig(false));
    const compiled: Record<string, string> = {};
    const notes: string[] = [];
    // The generated companions too (`graphql.cache.ts` with `graphcache: true`), as the schema module.
    const companions = ['graphql.cache.ts'].filter((file) => existsSync(join(root, 'src', file)));
    for (const file of ['graphql.ts', ...companions, ...Object.keys(files)]) {
      const path = join(root, 'src', file);
      const result = file === 'graphql.ts' || companions.includes(file) ? undefined : compiler.transform(path, undefined, { verify: true });
      const said = result?.diagnostics.map((diagnostic) => `${file}:${diagnostic.line}:${diagnostic.column} ${diagnostic.code} ${diagnostic.message}`) ?? [];
      const errors = said.filter((line) => !/NOGQL1349/.test(line) && !allowed.some((code) => line.includes(` ${code} `)));
      notes.push(...said);
      if (errors.length) throw new Error(errors.join('\n'));
      const code = result?.code ?? readFileSync(path, 'utf8');
      if (result) compiled[file] = code;
      const pointed = code.replace(/(["'])@nogql\/runtime(?:\/(\w+))?\1/g, (_match, quote: string, runtimeEntry: string | undefined) => `${quote}${join(sources, `${runtimeEntry ?? 'index'}.ts`)}${quote}`);
      writeFileSync(join(out, 'src', file), pointed);
    }
    const exports = (await import(pathToFileURL(join(out, 'src', entry)).href)) as Record<string, any>;
    // `out`: the compiled modules, for a test that imports another one than `entry`.
    return { exports, compiled, notes, out: join(out, 'src') };
  } finally {
    compiler.close();
  }
}

/** Renders a tree into a new container, with what it shows and how to take it down. */
export async function viewOf(framework: Framework, window: { document: { createElement(tag: string): unknown } }) {
  const container = window.document.createElement('div') as unknown as HTMLElement;
  // The first button, or the one whose text is `label`.
  const click = (label?: string) => {
    const buttons = [...container.querySelectorAll('button')] as unknown as { textContent: string | null; click(): void }[];
    (label === undefined ? buttons[0] : buttons.find((button) => button.textContent === label))!.click();
  };
  if (framework === 'react') {
    const { createElement, StrictMode } = await import('react');
    const { createRoot } = await import('react-dom/client');
    const bindings = await import('../src/react.ts');
    const root = createRoot(container);
    return { h: createElement as (...args: unknown[]) => unknown, StrictMode: StrictMode as unknown, bindings: bindings as any, render: (tree: unknown) => root.render(tree as never), unmount: () => root.unmount(), text: () => container.textContent ?? '', click };
  }
  const { h, render } = await import('preact');
  const bindings = await import('../src/preact.ts');
  return { h: h as (...args: unknown[]) => unknown, StrictMode: undefined, bindings: bindings as any, render: (tree: unknown) => render(tree as never, container), unmount: () => render(null, container), text: () => container.textContent ?? '', click };
}
