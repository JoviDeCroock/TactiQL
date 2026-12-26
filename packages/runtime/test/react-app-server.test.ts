/**
 * The compiler's test app, compiled once per backend and rendered with React on the server
 * (`prerender` waits for every query), the development guard and the argument check on:
 *
 * - Data through context, against an executor: every read a compiled program makes is in the
 *   query its provider sends.
 * - Printed screen fixtures: what `tactiql print --fixture <Screen>` prints (`screenFixtureOf`)
 *   is evaluated as it is, with the mock client of the app's schema, and the compiled screen is
 *   rendered on it. No screen may throw, and none may be left pending.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  type Compiler,
  SchemaModel,
  schemaTable,
  screenFixtureOf,
  type BackendName,
} from '../../compiler/src/index.ts';
import { app, cleanCompiled, fixtureCompiler, compileFixtures, executorClient, type Sent } from './compiled.ts';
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

/** Renders a compiled component to HTML; what went wrong while rendering, and what was sent. */
async function render(module: string, name = 'App', props: Record<string, unknown> = {}) {
  const exports = (await import(/* @vite-ignore */ module)) as Record<string, (props: unknown) => unknown>;
  const sent: Sent[] = [];
  const errors: string[] = [];
  const tree = React.createElement(
    Provider,
    { value: executorClient(sent) },
    React.createElement(React.Suspense, { fallback: 'loading' }, React.createElement(exports[name] as never, props)),
  );
  const { prelude } = await prerender(tree, {
    onError: (error: unknown) => void errors.push(String((error as Error)?.message ?? error)),
  });
  const html = (await new Response(prelude).text()).replace(/<!--.*?-->/g, '');
  return { html, errors, sent };
}

const table = schemaTable(SchemaModel.fromSDL(readFileSync(join(app, 'schema.graphql'), 'utf8'))) as SchemaTable;
/** The directories of the app whose screens are rendered: each exported function without parameters that starts a query. */
const dirs = ['context/consumers', 'context/narrowed', 'hooks', 'pages'];

/** Evaluates a printed fixture as a test that pastes it does: `mockClient` is the generated module's. */
const evaluate = (code: string) =>
  new Function('mockClient', `return ${code};`)((fixture: object) => mockClientOf(table, fixture as never));

afterAll(() => cleanCompiled());

describe.each<BackendName>(['typescript', 'tsrs'])('the test app, rendered on the server (%s)', (backend) => {
  let compiler: Compiler;
  beforeAll(async () => {
    compiler = await fixtureCompiler(backend);
  });
  afterAll(() => compiler?.close());

  describe('context', () => {
    it('fetches what a consumer reads through a function it names, written anywhere the compiler can follow', async () => {
      const { out, errors } = compileFixtures(compiler, 'context/consumers');
      // The errors are those of errors.tsx: a child the compiler cannot follow.
      expect(errors.map((error) => `${error.file.split('/src/')[1]}:${error.line} ${error.code}`)).toEqual([
        'context/consumers/errors.tsx:7 TACTIQL1139',
        'context/consumers/errors.tsx:16 TACTIQL1139',
        'context/consumers/errors.tsx:17 TACTIQL1139',
      ]);
      const { html, errors: thrown, sent } = await render(join(out, 'Named.tsx'));
      expect(thrown).toEqual([]);
      expect(sent.map((each) => each.operation)).toEqual(['Named_AppQuery']);
      for (const text of ['user 0', 'u0', 'avatar-1', 'avatar-2', 'avatar-3', 'avatar-4', 'avatar-5', 'avatar-6'])
        expect(html).toContain(text);
    });

    it("fetches what readers read under the type a provider's value was narrowed to", async () => {
      const { out, errors } = compileFixtures(compiler, 'context/narrowed');
      expect(errors).toEqual([]);
      const expected: Record<string, string> = {
        Mapped: '<i>user 2</i>',
        Interface: '<i>user 2</i>',
        Switched: '<i>user 3</i>',
        Predicate: '<i>user 2</i>',
        Filtered: '<i>avatar-9</i>',
        Guarded: '<i>user 4</i>',
        Abstract: '<i>user 5</i>',
      };
      for (const [name, html] of Object.entries(expected)) {
        const result = await render(join(out, 'narrowed.tsx'), name);
        expect([name, result.errors]).toEqual([name, []]);
        expect(result.html).toContain(html);
      }
    });

    it("reads a default that holds no schema data outside every provider, and the provider's data inside", async () => {
      const { out, errors } = compileFixtures(compiler, 'context/defaults');
      expect(errors).toEqual([]);
      const inside = await render(join(out, 'defaults.tsx'));
      expect(inside.errors).toEqual([]);
      expect(inside.html).toBe('<i>todo 1,todo 2</i><i>false,true<!-- -->todo 1</i>'.replace(/<!--.*?-->/g, ''));
      const outside = await render(join(out, 'defaults.tsx'), 'Outside');
      expect(outside.errors).toEqual([]);
      expect(outside.html).toBe('<i></i><i></i>');
      expect(outside.sent).toEqual([]);
    });

    it('selects what readers read once when a reader provides the context again with something added', async () => {
      const { out, errors } = compileFixtures(compiler, 'context/again');
      expect(errors).toEqual([]);
      const { html, errors: thrown } = await render(join(out, 'again.tsx'));
      expect(thrown).toEqual([]);
      expect(html).toBe('<i>user 0spread</i><i>user 0member</i><b>u0</b>');
      const swapped = await render(join(out, 'again.tsx'), 'Swapped');
      expect(swapped.errors).toEqual([]);
      expect(swapped.html).toBe('<i>user 1/u0</i>');
    });

    it('decides a condition on a value every query can compute with @include where the query starts, wherever it is read', async () => {
      const { out, errors } = compileFixtures(compiler, 'ambient/guards');
      expect(errors).toEqual([]);
      const settings = (await import(/* @vite-ignore */ join(out, 'settings.ts'))) as {
        CFG: { detailed: boolean; deep: { on: boolean } };
        show: { value: boolean };
      };
      const module = join(out, 'guards.tsx');
      const run = async (name: string, props: Record<string, unknown> = {}) => {
        const result = await render(module, name, props);
        expect([name, result.errors]).toEqual([name, []]);
        return result;
      };
      try {
        const on = await run('App', { on: true });
        expect(on.html).toBe(
          '<div><i>todo 1</i><i>false</i><i>1</i><i>user 1</i><i>note 1 x</i><i>1</i><i>u1</i></div>',
        );
        expect(on.sent[0]!.variables).toEqual({
          detailed: true,
          on: true,
          show: true,
          shown: true,
          detailed_2: true,
          on_2: true,
        });
        expect((await run('HookCaller')).html).toBe('<b>todo 2/true/1</b>');
        expect((await run('Provider')).html).toBe('<b>user 0/u0/1</b>');
        expect((await run('DefinitionReader')).html).toBe('<b>todo 3/false</b>');
        // Off: nothing behind the conditions is fetched, nor read.
        settings.CFG.detailed = false;
        settings.CFG.deep.on = false;
        settings.show.value = false;
        const off = await run('Wrapped');
        expect(off.html).toBe('<div><i></i><i>no</i><i></i><i></i><i></i><i>none</i><i>off</i></div>');
        expect(off.sent[0]!.variables).toEqual({
          detailed: false,
          on: false,
          show: false,
          shown: false,
          detailed_2: false,
          on_2: false,
        });
        expect((await run('HookCaller')).html).toBe('<b>//1</b>');
        expect((await run('Provider')).html).toBe('<b>//1</b>');
        expect((await run('DefinitionReader')).html).toBe('<b>/</b>');
      } finally {
        Object.assign(settings.CFG, { detailed: true, deep: { on: true } });
        settings.show.value = true;
      }
    });

    it('sends the value read when an ambient value is written only by handlers, effects, or after the read', async () => {
      const { out, errors } = compileFixtures(compiler, 'ambient/writes');
      expect(errors.map((error) => `${error.file.split('/src/')[1]}:${error.line} ${error.code}`).sort()).toEqual(
        [7, 15, 28, 34, 43, 51, 60, 69, 78, 88, 96]
          .map((line) => `ambient/writes/writes.tsx:${line} TACTIQL1004`)
          .sort(),
      );
      const { html, errors: thrown, sent } = await render(join(out, 'fine.tsx'), 'Fine');
      expect(thrown).toEqual([]);
      expect(sent[0]!.variables).toEqual({ size: 32, currency: 'EUR', show: false });
      // `After` writes the signal after its read: what it renders is what was sent.
      expect(html).toBe('<div><button>avatar-32</button><div><i></i><i>note 1 EUR</i></div></div>');
    });

    it("sends a value every query can compute that a component receiving data passes on as a child's prop", async () => {
      const { out, errors } = compileFixtures(compiler, 'ambient/passed');
      expect(errors.map((error) => `${error.file.split('/src/')[1]}:${error.line} ${error.code}`)).toEqual([
        'ambient/passed/passedErrors.tsx:11 TACTIQL1004',
        'ambient/passed/passedErrors.tsx:23 TACTIQL1004',
        'ambient/passed/passedErrors.tsx:34 TACTIQL1137',
        'ambient/passed/passedErrors.tsx:44 TACTIQL1012',
      ]);
      // With the argument check on: each child reads with what the query was started with.
      const rows = await render(join(out, 'passed.tsx'), 'Rows');
      expect(rows.errors).toEqual([]);
      expect(rows.sent[0]).toMatchObject({
        operation: 'passed_RowsQuery',
        variables: { avatar: 32, shown: true, page: 2, first: 3 },
      });
      expect(rows.html).toContain('avatar-32');
      const twice = await render(join(out, 'passed.tsx'), 'Twice');
      expect(twice.errors).toEqual([]);
      expect(twice.sent[0]!.variables).toEqual({ size: 40 });
      expect(twice.html).toContain('avatar-40');
    });

    it("renders what a reader reads after checking its data context, which the provider's query selects regardless", async () => {
      const { out, errors } = compileFixtures(compiler, 'context/checked');
      expect(errors).toEqual([]);
      const { html, errors: thrown } = await render(join(out, 'checked.tsx'), 'Checked');
      expect(thrown).toEqual([]);
      expect(html).toBe('<b>user 0</b>');
    });

    it('names the context when a condition read from it is false under a provider the compiler cannot see', async () => {
      const { out, errors } = compileFixtures(compiler, 'ambient/providers');
      expect(errors.map((error) => error.code)).toEqual(Array(5).fill('TACTIQL1137'));
      const { errors: thrown, sent } = await render(join(out, 'hidden.tsx'), 'Hidden', { layout: 'main' });
      expect(sent[0]!.variables).toEqual({ shown: false });
      expect(thrown).toEqual([
        'tactiql: "text" was read from the data of hidden_HiddenQuery at todo_34f5949c, but the response has no "text": the operation selects it only ' +
          'under a condition read from Detailed where the query starts, and hidden_HiddenQuery was started with $shown = false. A provider ' +
          'of Detailed between that component and this one gives this read another value. Provide Detailed above the component that starts ' +
          'the query, or pass the value as a prop.',
      ]);
    });

    it("reads a context of the component that starts the query again where it starts, and a fragment's peeked signal as its value", async () => {
      const { out, errors } = compileFixtures(
        compiler,
        'ambient/own',
        'ambient/session.ts',
        'ambient/guards/settings.ts',
      );
      expect(errors.map((error) => `${error.file.split('/src/')[1]}:${error.line} ${error.code}`)).toEqual([
        'ambient/own/ownErrors.tsx:8 TACTIQL1004',
      ]);
      const module = join(out, 'own.tsx');
      const owner = await render(module, 'Owner');
      expect(owner.errors).toEqual([]);
      expect(owner.html).toBe('<div><b>note 1 en</b><i>note 1 entodo 1</i></div>');
      expect(owner.sent[0]!.variables).toEqual({ locale: 'en', limit: 1, locale_2: 'en', shown: true });
      const inline = await render(module, 'Inline');
      expect(inline.errors).toEqual([]);
      expect(inline.html).toBe('<b>note 2 en/user 0</b>');
      const settings = (await import(/* @vite-ignore */ join(out, '../guards/settings.ts'))) as {
        show: { value: boolean };
      };
      try {
        const peeked = await render(module, 'PeekOwner');
        expect(peeked.errors).toEqual([]);
        expect(peeked.html).toBe('<i>1/false</i>');
        settings.show.value = false;
        const changed = await render(module, 'PeekOwner');
        expect(changed.errors).toEqual([]);
        expect(changed.html).toBe('<i>2/</i>');
        expect(changed.sent[0]!.variables).toEqual({ first: 2, show: false });
      } finally {
        settings.show.value = true;
      }
    });
  });

  describe('screen fixtures', () => {
    it('renders each screen on the mockClient fixture printed for it', async () => {
      const screens: { dir: string; file: string; name: string; code: string; operations: string[] }[] = [];
      const walk = (path: string): string[] =>
        statSync(path).isDirectory() ? readdirSync(path).flatMap((name) => walk(join(path, name))) : [path];
      for (const dir of dirs) {
        for (const file of walk(join(app, 'src', dir))) {
          if (!/\.tsx$/.test(file) || /errors|preact/i.test(file)) continue;
          for (const match of readFileSync(file, 'utf8').matchAll(/export function ([A-Z]\w*)\(\)/g)) {
            const fixture = screenFixtureOf(compiler, match[1]!, { files: [file] });
            if (fixture)
              screens.push({ dir, file, name: match[1]!, code: fixture.code, operations: fixture.operations });
          }
        }
      }
      const results: { screen: string; errors: string[]; html: string }[] = [];
      for (const dir of dirs) {
        const { out, errors: failed } = compileFixtures(compiler, dir, 'helpers.ts', 'TodoItem.tsx');
        // A module the compiler reports an error in is not compiled: its screen is not rendered.
        for (const screen of screens.filter(
          (each) => each.dir === dir && !failed.some((error) => error.file === each.file),
        )) {
          const module = join(out, screen.file.slice(join(app, 'src', dir).length));
          const errors: string[] = [];
          let html = '';
          try {
            const exports = (await import(/* @vite-ignore */ module)) as Record<string, () => unknown>;
            const tree = React.createElement(
              Provider,
              { value: evaluate(screen.code) },
              React.createElement(
                React.Suspense,
                { fallback: 'pending' },
                React.createElement(exports[screen.name] as never),
              ),
            );
            const { prelude } = await prerender(tree, {
              onError: (error: unknown) => void errors.push(String((error as Error)?.message ?? error)),
            });
            html = (await new Response(prelude).text()).replace(/<!--.*?-->/g, '');
          } catch (error) {
            errors.push(String((error as Error)?.message ?? error));
          }
          results.push({ screen: `${screen.file.split('/src/')[1]}#${screen.name}`, errors, html });
        }
      }
      // Each directory listed has screens to render.
      expect(dirs.filter((dir) => !results.some((result) => result.screen.startsWith(`${dir}/`)))).toEqual([]);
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
          "hooks/aliases.tsx#Aliased",
          "hooks/aliases.tsx#Property",
          "hooks/aliases.tsx#Renamed",
          "hooks/aliases.tsx#Namespace",
          "hooks/aliases.tsx#Local",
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
      expect(
        results.filter((result) => result.errors.length || result.html === '' || result.html.includes('pending')),
      ).toEqual([]);
    });
  });
});
