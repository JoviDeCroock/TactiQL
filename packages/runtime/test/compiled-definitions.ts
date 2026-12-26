/**
 * A project of definitions compiled once, its modules written for React and for Preact, and the
 * renderer of either library that its screens are shown with.
 */
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Compiler, resolveConfig } from '../../compiler/src/index.ts';
import { fixtureTsconfig, pointAtSources, scratch, swapRuntime, type Framework } from './compiled-project.ts';
import { window } from './dom.ts';

/** `files` (under src/) compiled against `sdl`; `inspect` is given the compiler before it closes, and the project's directory. */
export async function compileDefinitions<T>(
  name: string,
  sdl: string,
  files: Record<string, string>,
  options: object,
  inspect: (compiler: Compiler, root: string) => T,
) {
  const root = join(scratch, name);
  rmSync(root, { recursive: true, force: true });
  mkdirSync(join(root, 'src'), { recursive: true });
  writeFileSync(join(root, 'schema.graphql'), sdl);
  writeFileSync(join(root, 'tsconfig.json'), fixtureTsconfig('react'));
  for (const [file, text] of Object.entries(files)) writeFileSync(join(root, 'src', file), text);
  const compiler = await Compiler.create(
    resolveConfig({ root, schema: 'schema.graphql', runtime: '@tactiql/runtime/react', ...options }),
  );
  const inspected = inspect(compiler, root);
  const code = new Map<string, string>();
  for (const file of ['graphql.ts', ...Object.keys(files)]) {
    const path = join(root, 'src', file);
    code.set(
      file,
      (file === 'graphql.ts' ? undefined : compiler.transform(path, undefined, { verify: true })?.code) ??
        readFileSync(path, 'utf8'),
    );
  }
  compiler.close();
  let copies = 0;
  /** A new copy of the modules for a view library, written where the test imports them from: its live queries start from nothing. */
  const write = (view: Framework) => {
    const out = join(root, `${view}-${++copies}`);
    mkdirSync(out, { recursive: true });
    for (const [file, text] of code) {
      const resolved = pointAtSources(swapRuntime(text, 'react', view));
      writeFileSync(join(out, file), (file.endsWith('.tsx') ? `/** @jsxImportSource ${view} */\n` : '') + resolved);
    }
    return async <T>(entry: string) => (await import(pathToFileURL(join(out, entry)).href)) as T;
  };
  return { ...inspected, code, write };
}

/** What a test builds its tree with: `createElement` or Preact's `h`. */
export type Create = (type: unknown, props?: object | null, ...children: unknown[]) => unknown;
export interface Screen {
  text(): string;
  click(selector: string): Promise<void>;
  unmount(): Promise<void>;
}

/** Renders with React or Preact, under a Provider, a Suspense boundary and an error boundary. */
export async function views(
  view: 'react' | 'preact',
): Promise<(client: unknown, tree: (h: Create) => unknown) => Promise<Screen>> {
  if (view === 'react') {
    const React = await import('react');
    const { createRoot } = await import('react-dom/client');
    const { Provider } = await import('../src/react.ts');
    class Boundary extends React.Component<{ children?: unknown }, { error?: Error }> {
      override state: { error?: Error } = {};
      static getDerivedStateFromError(error: Error) {
        return { error };
      }
      override render() {
        return this.state.error
          ? React.createElement('p', null, `error: ${this.state.error.message}`)
          : (this.props.children as never);
      }
    }
    return async (client, tree) => {
      const container = window.document.createElement('div') as unknown as HTMLElement;
      const root = createRoot(container);
      await React.act(async () =>
        root.render(
          React.createElement(
            Provider,
            { value: client as never },
            React.createElement(
              Boundary,
              null,
              React.createElement(
                React.Suspense,
                { fallback: React.createElement('p', null, 'Loading') },
                tree(React.createElement as Create) as never,
              ),
            ),
          ),
        ),
      );
      return {
        text: () => container.textContent ?? '',
        click: (selector: string) =>
          React.act(async () => (container.querySelector(selector) as unknown as { click(): void }).click()),
        unmount: () => React.act(async () => root.unmount()),
      };
    };
  }
  const { h, render, Component } = await import('preact');
  const { act } = await import('preact/test-utils');
  const { Suspense } = await import('preact/compat');
  const { Provider } = await import('../src/preact.ts');
  class Boundary extends Component<{ children?: unknown }, { error?: Error }> {
    override state: { error?: Error } = {};
    static getDerivedStateFromError(error: Error) {
      return { error };
    }
    override render() {
      return this.state.error ? h('p', null, `error: ${this.state.error.message}`) : (this.props.children as never);
    }
  }
  return async (client, tree) => {
    const container = window.document.createElement('div');
    await act(() =>
      render(
        h(
          Provider as never,
          { value: client },
          h(Boundary, null, h(Suspense as never, { fallback: h('p', null, 'Loading') }, tree(h as Create) as never)),
        ),
        container as never,
      ),
    );
    return {
      text: () => container.textContent ?? '',
      click: async (selector: string) =>
        void (await act(() => (container.querySelector(selector) as unknown as { click(): void }).click())),
      unmount: async () => void (await act(() => render(null, container as never))),
    };
  };
}
