/**
 * Data through context, compiled and rendered with React on the server against an
 * executor: every read a compiled program makes is in the query its provider sends,
 * with the development guard and the argument check on.
 */
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { BackendName } from '../../compiler/src/index.ts';
import { cleanCompiled, compileFixtures, executorClient, type Sent } from './compiled.ts';

const React = await import('react');
const { prerender } = await import('react-dom/static');
const { Provider } = await import('../src/react.ts');
// The fixture app declares React's hooks as globals.
Object.assign(globalThis, {
  createContext: React.createContext,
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
  const tree = React.createElement(Provider, { value: executorClient(sent) },
    React.createElement(React.Suspense, { fallback: 'loading' }, React.createElement(exports[name] as never, props)));
  const { prelude } = await prerender(tree, { onError: (error) => void errors.push(String((error as Error)?.message ?? error)) });
  const html = (await new Response(prelude).text()).replace(/<!--.*?-->/g, '');
  return { html, errors, sent };
}

afterAll(() => cleanCompiled());

describe.each<BackendName>(['typescript', 'tsrs'])('context, rendered (%s)', (backend) => {
  it('fetches what a consumer reads through a function it names, written anywhere the compiler can follow', async () => {
    const { out, errors } = await compileFixtures(backend, 'context/consumers');
    // The errors are those of errors.tsx: a child the compiler cannot follow.
    expect(errors.map((error) => `${error.file.split('/src/')[1]}:${error.line} ${error.code}`)).toEqual([
      'context/consumers/errors.tsx:7 NOGQL1139',
      'context/consumers/errors.tsx:16 NOGQL1139',
      'context/consumers/errors.tsx:17 NOGQL1139',
    ]);
    const { html, errors: thrown, sent } = await render(join(out, 'Named.tsx'));
    expect(thrown).toEqual([]);
    expect(sent.map((each) => each.operation)).toEqual(['Named_AppQuery']);
    for (const text of ['user 0', 'u0', 'avatar-1', 'avatar-2', 'avatar-3', 'avatar-4', 'avatar-5', 'avatar-6']) expect(html).toContain(text);
  });

  it('fetches what readers read under the type a provider\'s value was narrowed to', async () => {
    const { out, errors } = await compileFixtures(backend, 'context/narrowed');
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

  it('reads a default that holds no schema data outside every provider, and the provider\'s data inside', async () => {
    const { out, errors } = await compileFixtures(backend, 'context/defaults');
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
    const { out, errors } = await compileFixtures(backend, 'context/again');
    expect(errors).toEqual([]);
    const { html, errors: thrown } = await render(join(out, 'again.tsx'));
    expect(thrown).toEqual([]);
    expect(html).toBe('<i>user 0spread</i><i>user 0member</i><b>u0</b>');
    const swapped = await render(join(out, 'again.tsx'), 'Swapped');
    expect(swapped.errors).toEqual([]);
    expect(swapped.html).toBe('<i>user 1/u0</i>');
  });
});

