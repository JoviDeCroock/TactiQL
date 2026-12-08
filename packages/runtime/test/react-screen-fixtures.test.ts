/**
 * Printed screen fixtures of the compiler's test app render the screens they are printed
 * for: what `nogql print --fixture <Screen>` prints (`screenFixtureOf`) is evaluated as it
 * is, with the mock client of the app's schema, and the compiled screen is rendered on it
 * with React on the server (`prerender` waits for every query), the development guard and
 * the argument check on. No screen may throw, and none may be left pending.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { Compiler, resolveConfig, SchemaModel, schemaTable, screenFixtureOf, type BackendName } from '../../compiler/src/index.ts';
import { app, cleanCompiled, compileFixtures } from './compiled.ts';
import { mockClientOf, type SchemaTable } from '../src/testing.ts';

const React = await import('react');
const { prerender } = await import('react-dom/static');
const { Provider } = await import('../src/react.ts');
// The fixture app declares React's hooks as globals.
Object.assign(globalThis, {
  createContext: React.createContext,
  memo: React.memo,
  use: React.use,
  useCallback: React.useCallback,
  useContext: React.useContext,
  useEffect: React.useEffect,
  useMemo: React.useMemo,
  useRef: React.useRef,
  useState: React.useState,
});

const table = schemaTable(SchemaModel.fromSDL(readFileSync(join(app, 'schema.graphql'), 'utf8'))) as SchemaTable;
/** The directories of the app whose screens are rendered: each exported function without parameters that starts a query. */
const dirs = ['context/consumers', 'context/narrowed', 'hooks', 'pages'];

/** Evaluates a printed fixture as a test that pastes it does: `mockClient` is the generated module's. */
const evaluate = (code: string) => new Function('mockClient', `return ${code};`)((fixture: object) => mockClientOf(table, fixture as never));

afterAll(() => cleanCompiled());

describe.each<BackendName>(['typescript', 'tsrs'])('screen fixtures of the test app, rendered (%s)', (backend) => {
  it('renders each screen on the mockClient fixture printed for it', async () => {
    const compiler = await Compiler.create(resolveConfig({ root: app, schema: 'schema.graphql', backend, keyFields: false }));
    const screens: { dir: string; file: string; name: string; code: string; operations: string[] }[] = [];
    try {
      const walk = (path: string): string[] => (statSync(path).isDirectory() ? readdirSync(path).flatMap((name) => walk(join(path, name))) : [path]);
      for (const dir of dirs) {
        for (const file of walk(join(app, 'src', dir))) {
          if (!/\.tsx$/.test(file) || /errors|preact/i.test(file)) continue;
          for (const match of readFileSync(file, 'utf8').matchAll(/export function ([A-Z]\w*)\(\)/g)) {
            const fixture = screenFixtureOf(compiler, match[1]!, { files: [file] });
            if (fixture) screens.push({ dir, file, name: match[1]!, code: fixture.code, operations: fixture.operations });
          }
        }
      }
    } finally {
      compiler.close();
    }
    const results: { screen: string; errors: string[]; html: string }[] = [];
    for (const dir of dirs) {
      const { out, errors: failed } = await compileFixtures(backend, dir, 'helpers.ts', 'TodoItem.tsx');
      // A module the compiler reports an error in is not compiled: its screen is not rendered.
      for (const screen of screens.filter((each) => each.dir === dir && !failed.some((error) => error.file === each.file))) {
        const module = join(out, screen.file.slice(join(app, 'src', dir).length));
        const errors: string[] = [];
        let html = '';
        try {
          const exports = (await import(/* @vite-ignore */ module)) as Record<string, () => unknown>;
          const tree = React.createElement(Provider, { value: evaluate(screen.code) },
            React.createElement(React.Suspense, { fallback: 'pending' }, React.createElement(exports[screen.name] as never)));
          const { prelude } = await prerender(tree, { onError: (error: unknown) => void errors.push(String((error as Error)?.message ?? error)) });
          html = (await new Response(prelude).text()).replace(/<!--.*?-->/g, '');
        } catch (error) {
          errors.push(String((error as Error)?.message ?? error));
        }
        results.push({ screen: `${screen.file.split('/src/')[1]}#${screen.name}`, errors, html });
      }
    }
    expect(results.map((result) => result.screen)).toMatchInlineSnapshot(`
      [
        "context/consumers/Named.tsx#App",
        "context/narrowed/narrowed.tsx#Mapped",
        "context/narrowed/narrowed.tsx#Interface",
        "context/narrowed/narrowed.tsx#Switched",
        "context/narrowed/narrowed.tsx#Predicate",
        "context/narrowed/narrowed.tsx#Filtered",
        "context/narrowed/narrowed.tsx#Guarded",
        "context/narrowed/narrowed.tsx#Abstract",
        "pages/Feed.tsx#Offsets",
        "pages/callers.tsx#FeedCaller",
        "pages/callers.tsx#Refreshable",
        "pages/callers.tsx#PagesCaller",
        "pages/nested.tsx#Profile",
        "pages/nested.tsx#Authors",
        "pages/nested.tsx#RootTodos",
        "pages/nested.tsx#Boards",
        "pages/nested.tsx#Mine",
        "pages/nullableSourceFixed.tsx#MaybeViewer",
      ]
    `);
    expect(results.filter((result) => result.errors.length || result.html === '' || result.html.includes('pending'))).toEqual([]);
  });
});
