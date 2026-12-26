/**
 * The helpers a test suite writes around the mock client: what a test puts in a fixture is the test's own, no data of a
 * query, so a helper that takes or makes one is no fragment and reads nothing. Against the real runtime's types.
 */
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import { copyExample } from './example-copy.ts';
import { Compiler, resolveConfig, type BackendName } from '../src/index.ts';

const todos = join(import.meta.dirname, '..', '..', '..', 'examples', 'todos');
const IMPORTS = `import { mock } from '@tactiql/runtime/testing';
import { Provider } from '@tactiql/runtime/react';
import type { ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import type { Todo, User } from './graphql';
import { defineFixture, mockClient, type ClientFixture } from './graphql.testing';
export function renderWith(ui: ReactNode, fixture: ClientFixture) {
  const root = createRoot(document.createElement('div'));
  root.render(<Provider value={mockClient(fixture)}>{ui}</Provider>);
  return root;
}
`;

describe.each<BackendName>(['typescript', 'tsrs'])('the helpers of a test, on %s', (backend) => {
  let root: string;
  let compiler: Compiler;
  beforeAll(async () => {
    root = copyExample(todos, realpathSync(mkdtempSync(join(tmpdir(), `tactiql-helpers-${backend}-`))));
    writeFileSync(join(root, 'src', 'helpers.tsx'), IMPORTS);
    compiler = await Compiler.create(
      resolveConfig({ root, schema: 'schema.graphql', output: 'src/graphql.ts', backend }),
    );
  }, compileLimit(6));
  afterAll(() => {
    compiler?.close();
    rmSync(root, { recursive: true, force: true });
  });
  const said = (body: string) =>
    compiler
      .transform(join(root, 'src', 'helpers.tsx'), IMPORTS + body)!
      .diagnostics.map((each) => `${each.severity} ${each.code} ${each.message}`);

  it.each([
    [
      'takes a fixture and an option',
      `export function renderAt(ui: ReactNode, { fixture = {}, at = '/' }: { fixture?: ClientFixture; at?: string } = {}) {
  history.pushState(null, '', at);
  return renderWith(ui, { ...fixture, query: { ...fixture.query } });
}`,
    ],
    [
      'makes a fixture of data it is given',
      `export function listFixture(todos: Todo[]) {
  return defineFixture({ query: { todos } });
}
export const one = renderWith(null, listFixture([mock<Todo>({ id: '1', text: 'a' })]));`,
    ],
    [
      'makes a client of data it is given',
      `export function clientOf(todos: Todo[], viewer: User) {
  return mockClient({ query: { todos: ({ limit }) => (limit === 0 ? [] : todos), viewer } });
}`,
    ],
    [
      'takes a world of its own',
      `const world = () => ({ fixture: { query: { viewer: { name: 'a' } } } as ClientFixture });
export function renderWorld(w = world()) {
  return mockClient(w.fixture);
}`,
    ],
  ])('compiles one that %s', (_, body) => {
    expect(said(body)).toEqual([]);
  });

  it('still says when a helper hands the data to a place out of sight', () => {
    expect(
      said(`declare function anywhere(value: { query: unknown }): void;
export function sent(todos: Todo[]) {
  anywhere({ query: { todos } });
}`),
    ).toEqual([expect.stringMatching(/^error TACTIQL1352 .*holds Todo data handed to "anywhere"/)]);
  });
});
