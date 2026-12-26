/**
 * A package's class whose type names the project's api (a router typed with its context, `RootRoute<..., { api: Api }>`)
 * holds none of the data the api's calls return: its generated code puts such a route under `any` (TanStack's
 * `routeTree.gen.ts`), and nothing of a query is lost there.
 */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import { copyExample } from './example-copy.ts';
import { Compiler, resolveConfig, type BackendName } from '../src/index.ts';

const todos = join(import.meta.dirname, '..', '..', '..', 'examples', 'todos');
const ROUTER = `export interface Options<TParent, TContext> { getParentRoute?: () => TParent; context?: TContext; beforeLoad?: (given: { context: TContext }) => void }
export declare class Route<TParent, TContext> {
  constructor(options?: Options<TParent, TContext>);
  options: Options<TParent, TContext>;
  parentRoute: TParent;
  types: { context: TContext; parent: TParent };
  update(options: Options<TParent, TContext>): this;
}
export declare function createRoot<TContext>(): Route<undefined, TContext>;
`;
const IMPORTS = `import { createRoot, Route } from 'router-kit';
import { startQuery, connect, type Api, type Todo } from './graphql';
export const root = createRoot<{ api: Api }>();
export const index = new Route();
`;

describe.each<BackendName>(['typescript', 'tsrs'])('a type that names the api, on %s', (backend) => {
  let root: string;
  let compiler: Compiler;
  beforeAll(async () => {
    root = copyExample(todos, realpathSync(mkdtempSync(join(tmpdir(), `tactiql-api-types-${backend}-`))));
    // (The copy's own node_modules is a link to the example's.)
    const kit = join(root, 'src', 'node_modules', 'router-kit');
    mkdirSync(kit, { recursive: true });
    writeFileSync(join(kit, 'package.json'), JSON.stringify({ name: 'router-kit', types: 'index.d.ts' }));
    writeFileSync(join(kit, 'index.d.ts'), ROUTER);
    writeFileSync(join(root, 'src', 'routes.ts'), IMPORTS);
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
      .transform(join(root, 'src', 'routes.ts'), IMPORTS + body)!
      .diagnostics.map((each) => `${each.severity} ${each.code}`);

  it('puts a route typed with it under any, as generated route trees do', () => {
    expect(said(`export const tree = index.update({ getParentRoute: () => root } as any);`)).toEqual([]);
  });

  it('still says when data, or an api in sight, is put under any', () => {
    expect(
      said(`export function Lost() {
  const todos = startQuery().todos({ limit: 2 });
  return index.update({ getParentRoute: () => todos } as any);
}`),
    ).toEqual(['error TACTIQL1160']);
    expect(
      said(`export function lost(client: Parameters<typeof connect>[0]) {
  const api = connect(client);
  return { api } as any;
}`),
    ).toEqual(['error TACTIQL1160']);
    expect(
      said(`const typed = createRoot<{ todo: Todo }>();
export const tree = index.update({ getParentRoute: () => typed } as any);`),
    ).toEqual(['error TACTIQL1160']);
  });
});
