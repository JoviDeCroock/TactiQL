/**
 * The README's `<Later>` example (`src/TodoPage.tsx` under "A slow part of a page", taken
 * from the README itself) compiled by the nogql compiler, once for React and once for
 * Preact, and run on this runtime against graphql-js 17.1 answering `@defer` over
 * `multipart/mixed` (`incremental.ts`): the compiler writes the part and `$parts`, the
 * runtime shows the header with the first payload and the comments when their part comes, in
 * one request. A development build: the guard is on.
 */
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Window } from 'happy-dom';
import { afterAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import { Compiler, resolveConfig } from '../../compiler/src/index.ts';
import { requestLog } from '../src/testing.ts';
import { createDeferServer, gate, sdl } from './incremental.ts';
import { until } from './scenarios.ts';

const window = new Window({ url: 'http://localhost/' });
for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event'] as const) {
  Object.defineProperty(globalThis, key, { value: key === 'window' ? window : window[key], configurable: true, writable: true });
}

const here = dirname(fileURLToPath(import.meta.url));
const sources = join(here, '..', 'src');
const scratch = join(here, '.scratch', `later-compiled-${process.pid}`);
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

/** The README's example, as the README shows it. */
const readme = readFileSync(join(here, '..', '..', '..', 'README.md'), 'utf8');
const example = /```tsx\n(\/\/ src\/TodoPage\.tsx\nimport \{ Later, startQuery[\s\S]*?)```/.exec(readme)?.[1];

type Framework = 'react' | 'preact';

/**
 * A part whose child reads a field under a guard, and a `pending` that reads data (QA10 #3, #7): the
 * parent reads `text`, which the part's `has` would hold at once; what `pending` renders comes with
 * the first payload.
 */
const parts = `import { Later, startQuery, type Todo } from './graphql';

function Title({ todo }: { todo: Todo }) {
  return <h2>{todo.text}</h2>;
}

function Comments({ todo }: { todo: Todo }) {
  return <ul>{todo.comments({ first: 5 }).map((comment) => <li key={comment.id}>{comment.body}</li>)}</ul>;
}

function Details({ todo, open }: { todo: Todo; open: boolean }) {
  return <p>{todo.text}:{open && todo.comments({ first: 5 }).map((comment) => comment.body).join(',')}</p>;
}

export function Guarded({ id, open }: { id: string; open: boolean }) {
  const todo = startQuery().todo({ id });
  if (!todo) return null;
  return <div>{todo.text}<Later pending="waiting"><Details todo={todo} open={open} /></Later></div>;
}

export function PendingReads({ id }: { id: string }) {
  const todo = startQuery().todo({ id });
  if (!todo) return null;
  return <Later pending={<Title todo={todo} />}><Comments todo={todo} /></Later>;
}
`;

/** Writes the project, compiles every module and imports the page from the output. */
async function build(framework: Framework, source = example!, page = 'TodoPage') {
  const root = join(scratch, `${framework}-${page}`);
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
  writeFileSync(join(root, 'tsconfig.json'), tsconfig(true));
  writeFileSync(join(root, 'src', `${page}.tsx`), source);
  const config = resolveConfig({ root, schema: 'schema.graphql', backend: 'typescript', runtime: `@nogql/runtime/${framework}` });
  const compiler = await Compiler.create(config);
  try {
    compiler.writeSchemaModule();
    compiler.update({ created: [config.output] });
    const out = join(root, 'out');
    mkdirSync(join(out, 'src'), { recursive: true });
    writeFileSync(join(out, 'tsconfig.json'), tsconfig(false));
    let compiled = '';
    for (const file of ['graphql.ts', `${page}.tsx`]) {
      const path = join(root, 'src', file);
      const result = file === 'graphql.ts' ? undefined : compiler.transform(path, undefined, { verify: true });
      const said = result?.diagnostics.map((diagnostic) => `${file}:${diagnostic.line}:${diagnostic.column} ${diagnostic.code} ${diagnostic.message}`) ?? [];
      if (said.length) throw new Error(said.join('\n'));
      const code = result?.code ?? readFileSync(path, 'utf8');
      if (result) compiled = code;
      // The runtime as this package's sources: the same modules this test renders with.
      const resolved = code.replace(/(["'])@nogql\/runtime(?:\/(\w+))?\1/g, (_match, quote: string, entry: string | undefined) => `${quote}${join(sources, `${entry ?? 'index'}.ts`)}${quote}`);
      writeFileSync(join(out, 'src', file), resolved);
    }
    const exports = (await import(pathToFileURL(join(out, 'src', `${page}.tsx`)).href)) as Record<string, (props: Record<string, unknown>) => unknown>;
    return { TodoPage: exports.TodoPage!, page: exports, compiled };
  } finally {
    compiler.close();
  }
}

/** Renders a tree into a new container, with what it shows and how to take it down. */
async function viewOf(framework: Framework) {
  const container = window.document.createElement('div') as unknown as HTMLElement;
  if (framework === 'react') {
    const { createElement } = await import('react');
    const { createRoot } = await import('react-dom/client');
    const bindings = await import('../src/react.ts');
    const root = createRoot(container);
    return { h: createElement as (...args: unknown[]) => unknown, bindings, render: (tree: unknown) => root.render(tree as never), unmount: () => root.unmount(), text: () => container.textContent };
  }
  const { h, render } = await import('preact');
  const bindings = await import('../src/preact.ts');
  return { h: h as (...args: unknown[]) => unknown, bindings, render: (tree: unknown) => render(tree as never, container), unmount: () => render(null, container), text: () => container.textContent };
}

describe.each<Framework>(['react', 'preact'])("the README's <Later> example, compiled (%s)", (framework) => {
  it('the header comes with the first payload, the comments with their part: one request', async () => {
    expect(example, 'the README has the example').toBeDefined();
    const { TodoPage, compiled } = await build(framework);
    // What the compiler handed <Later>: the part's label and the paths its children read.
    expect(compiled).toContain('$parts={[{ label: "TodoPage_Comments", of: todo, has: [["comments_eff763b6","*","body"],["comments_eff763b6","*","id"]] }]}');

    const server = createDeferServer();
    const comments = gate();
    server.hold = () => comments.promise;
    const client = server.client();
    const log = requestLog(client);
    const view = await viewOf(framework);
    const { Provider, QueryBoundary } = view.bindings;
    view.render(view.h(Provider, { value: client }, view.h(QueryBoundary, { pending: 'loading page', fallback: (error: Error) => `failed: ${error.message}` }, view.h(TodoPage, { id: 't1' }))));
    try {
      await until(() => expect(view.text()).toBe('firstLoading comments…'));
      comments.release();
      await until(() => expect(view.text()).toBe('firsthello'));
      expect(server.requests).toHaveLength(1);
      expect(server.payloads[0]!.length).toBeGreaterThan(1);
      expect(log.sent).toEqual(['query TodoPageQuery (mount)']);
      expect(log.parts).toEqual(['query TodoPageQuery: first part', 'query TodoPageQuery: TodoPage_Comments at todo_ddac779b', 'query TodoPageQuery: complete']);
    } finally {
      log.stop();
      view.unmount();
    }
  }, compileLimit(1));
});

describe.each<Framework>(['react', 'preact'])('<Later> compiled: a guarded read in the part, data in pending (%s)', (framework) => {
  it('a part with a field under @include shows its children once the response is complete; pending shows the first payload\'s data', async () => {
    const { page, compiled } = await build(framework, parts, 'Parts');
    // Nothing tells the guarded part is in but the response being complete; Title comes with the first payload.
    expect(compiled).toContain('$parts={[{ label: "Parts_Guarded_Details", of: todo, has: [] }]}');
    expect(compiled).toContain('<Later pending={<Title todo={todo} />} $parts={[{ label: "Parts_PendingReads_Comments"');

    for (const [name, props, first, all] of [
      ['Guarded', { id: 't1', open: true }, 'firstwaiting', 'firstfirst:hello'],
      ['PendingReads', { id: 't2' }, 'second', 'hiyo'],
    ] as const) {
      const server = createDeferServer();
      const comments = gate();
      server.hold = () => comments.promise;
      const client = server.client();
      const view = await viewOf(framework);
      const { Provider, QueryBoundary } = view.bindings;
      view.render(view.h(Provider, { value: client }, view.h(QueryBoundary, { pending: 'loading page', fallback: (error: Error) => `failed: ${error.message}` }, view.h(page[name]!, props))));
      try {
        await until(() => expect([name, view.text()]).toEqual([name, first]));
        comments.release();
        await until(() => expect([name, view.text()]).toEqual([name, all]));
        expect(server.requests).toHaveLength(1);
      } finally {
        view.unmount();
      }
    }
  }, compileLimit(1));
});
