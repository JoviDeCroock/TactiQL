/**
 * The help of TACTIQL2005 for each reason a site cannot read under keys of its own
 * (`KeyRefusalCause` in link.ts): each recipe's `before` is compiled in a small project and
 * has to produce TACTIQL2005 with that cause's help, and its `after` has to compile without
 * any diagnostic at all.
 *
 * The world: `Chip` reads a user's avatar at a size, `Feed` pages a user's todos and
 * `Tasks` shows a user's tasks and inserts into them.
 */
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { BackendName } from '../src/checker/backend.ts';
import { Compiler, infoOf, resolveConfig, type Diagnostic } from '../src/index.ts';
import { KEY_RECIPES } from '../src/link/link-functions.ts';
import { runtimeStub } from './projectRuntime.ts';

const SDL = `
type Query { viewer: User node(id: ID!): Node }
interface Node { id: ID! }
type User implements Node {
  id: ID!
  name: String!
  avatar(size: Int!): String
  todoPages(first: Int!, after: String): TodoConnection!
  tasks(limit: Int!): [Todo!]!
}
type Todo implements Node { id: ID! text: String! }
type TodoConnection { edges: [TodoEdge!]! pageInfo: PageInfo! }
type TodoEdge { cursor: String! node: Todo! }
type PageInfo { hasNextPage: Boolean! endCursor: String }
type Mutation { addTask(text: String!): Todo! }
`;

const module = (
  code: string,
) => `import { defineQuery, startMutation, startPages, startQuery, temporaryId, type User } from './graphql';

export function Chip({ user, size }: { user: User; size: number }) {
  return <img src={user.avatar({ size }) ?? ''} />;
}
export function Feed({ user, size }: { user: User; size: number }) {
  const feed = startPages(user, (user, after: string | null = null) => user.todoPages({ first: size, after }), (page) => page.pageInfo.endCursor);
  return <ul>{feed.pages.flatMap((page) => page.edges).map((edge) => <li key={edge.node.id}>{edge.node.text}</li>)}</ul>;
}
export function Tasks({ user, limit }: { user: User; limit: number }) {
  const mutation = startMutation();
  const add = () => mutation.addTask({ text: 'a' }, { insert: { into: user.tasks({ limit }), value: { id: temporaryId(), text: 'a' } } });
  return <ul onClick={add}>{user.tasks({ limit }).map((task) => <li key={task.id}>{task.text}</li>)}</ul>;
}
void defineQuery;

${code}
`;

const recipes = infoOf('TACTIQL2005')!.recipes;
const cases = Object.entries(KEY_RECIPES).map(([cause, id]) => ({
  ...recipes.find((recipe) => recipe.id === id)!,
  cause,
}));

describe.each<BackendName>(['typescript', 'tsrs'])(
  'the help of each reason a site keeps TACTIQL2005, compiled on %s',
  (backend) => {
    let compiler: Compiler;
    let root: string;
    const results = new Map<string, Diagnostic[]>();
    beforeAll(async () => {
      root = realpathSync(mkdtempSync(join(tmpdir(), 'tactiql-key-recipes-')));
      mkdirSync(join(root, 'src'));
      copyFileSync(runtimeStub, join(root, 'src', 'runtime.d.ts'));
      writeFileSync(join(root, 'schema.graphql'), SDL);
      writeFileSync(
        join(root, 'tsconfig.json'),
        JSON.stringify({
          compilerOptions: {
            target: 'es2023',
            module: 'esnext',
            moduleResolution: 'bundler',
            jsx: 'react-jsx',
            strict: true,
            noEmit: true,
            skipLibCheck: true,
            types: [],
          },
          include: ['src'],
        }),
      );
      for (const each of cases) {
        writeFileSync(join(root, 'src', `${each.cause}_before.tsx`), module(each.before));
        writeFileSync(join(root, 'src', `${each.cause}_after.tsx`), module(each.after));
      }
      const config = resolveConfig({ root, schema: 'schema.graphql', backend });
      compiler = await Compiler.create(config);
      for (const diagnostic of compiler.check().diagnostics) {
        const name = diagnostic.file
          .split('/')
          .pop()!
          .replace(/\.tsx?$/, '');
        results.set(name, [...(results.get(name) ?? []), diagnostic]);
      }
    });
    afterAll(() => {
      compiler?.close();
      rmSync(root, { recursive: true, force: true });
    });

    it('has a recipe for every cause', () => {
      expect(cases.map((each) => each.cause).sort()).toEqual([
        'call',
        'element',
        'feed',
        'helper',
        'insert',
        'readers',
        'shared',
        'whole',
      ]);
    });

    it.each(cases.map((each) => [`${each.cause}: ${each.title}`, each] as const))('%s', (_name, each) => {
      const before = results.get(`${each.cause}_before`) ?? [];
      const after = results.get(`${each.cause}_after`) ?? [];
      expect(before.map((diagnostic) => `${diagnostic.code} ${diagnostic.message}`)).toContainEqual(
        expect.stringMatching(/^TACTIQL2005 /),
      );
      expect(
        before.filter((diagnostic) => diagnostic.code === 'TACTIQL2005').map((diagnostic) => diagnostic.help),
      ).toContainEqual(expect.stringContaining(`${each.title}:`));
      expect(after.map((diagnostic) => `${diagnostic.code} ${diagnostic.message}`)).toEqual([]);
    });
  },
);
