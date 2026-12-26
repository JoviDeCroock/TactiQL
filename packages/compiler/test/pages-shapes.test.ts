/**
 * A feed's later pages are read with the shapes of what they select (the pages operation's
 * `nullable`), which the runtime builds an optimistic value to where the page has nothing to copy
 * from: a list written whole where the page has an empty one, an object where it has null. Each
 * way later pages find the feed's parent has them: by key through `node(id:)`, through the
 * config's `refetch` field (one that returns an interface, one that returns the object type), and
 * by the path of the parent's query through a union. And a `nullable` past 2 KB, with a shape per
 * member of an interface, written compact and expanded by the runtime, is the same shapes.
 */
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import { compactArtifact as expanding } from '../../runtime/src/compact.ts';
import { compactArtifact, TypeLists } from '../src/link/compact.ts';
import { Compiler, resolveConfig } from '../src/index.ts';

const here = dirname(fileURLToPath(import.meta.url));
const runtime = join(here, '..', '..', 'runtime', 'src');
// In the repository, its runtime resolved as the app's would be: the feeds' types are the runtime's.
const root = join(here, '.scratch', `pages-shapes-${process.pid}`);

/** Fields of a todo the rows read, enough for a `nullable` past 2 KB. */
const wide = Array.from({ length: 160 }, (_, index) => `field${index}`);

const sdl = /* GraphQL */ `
  interface Node { id: ID! }
  interface Actor { id: ID! login: String! }
  interface Owner { id: ID! todos(first: Int, after: String): TodoConnection! }
  type User implements Node & Actor { id: ID! login: String! name: String! todos(first: Int, after: String): TodoConnection! }
  type Bot implements Actor { id: ID! login: String! }
  type Team implements Owner { id: ID! todos(first: Int, after: String): TodoConnection! }
  type Project { id: ID! todos(first: Int, after: String): TodoConnection! }
  type Board { name: String! todos(first: Int, after: String): TodoConnection! }
  union Pinned = Board | Bot
  type Tag { id: ID! name: String! }
  type Todo { id: ID! text: String! assignee: User reviewer: Actor tags: [Tag!]! ${wide.map((name) => `${name}: String!`).join(' ')} }
  type PageInfo { endCursor: String hasNextPage: Boolean! }
  type TodoConnection { nodes: [Todo!]! pageInfo: PageInfo! }
  type Query { node(id: ID!): Node user(id: ID!): User owner(id: ID!): Owner project(id: ID!): Project pinned: Pinned }
`;

/** A feed of `Type`'s todos, its rows reading an assignee, a reviewer and the tags (null and empty on a later page). */
const feed = (name: string, type: string) => `
export function ${name}Todos({ parent }: { parent: ${type} }) {
  const feed = startPages(
    parent,
    (parent, after: string | null = null) => parent.todos({ first: 10, after }),
    (page) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null),
  );
  return feed.pages.flatMap((page) => page.nodes).map((todo) =>
    [todo.text, todo.assignee?.name, todo.reviewer?.login, todo.tags.map((tag) => tag.name).join(), ${wide.map((field) => `todo.${field}`).join(', ')}].join(' '));
}
`;

const source = `import { startPages, startQuery, type Board, type Project, type Team, type User } from './graphql';
${feed('User', 'User')}
${feed('Team', 'Team')}
${feed('Project', 'Project')}
${feed('Board', 'Board')}
export function UserPage(id: string) {
  const user = startQuery().user({ id });
  return user ? UserTodos({ parent: user }) : null;
}
export function TeamPage(id: string) {
  const team = startQuery().owner({ id });
  return team?.__typename === 'Team' ? TeamTodos({ parent: team }) : null;
}
export function ProjectPage(id: string) {
  const project = startQuery().project({ id });
  return project ? ProjectTodos({ parent: project }) : null;
}
export function BoardPage() {
  const pinned = startQuery().pinned;
  return pinned?.__typename === 'Board' ? BoardTodos({ parent: pinned }) : null;
}
`;

let compiler: Compiler;
let code: string;
beforeAll(async () => {
  rmSync(root, { recursive: true, force: true });
  mkdirSync(join(root, 'src'), { recursive: true });
  writeFileSync(join(root, 'schema.graphql'), sdl);
  writeFileSync(
    join(root, 'tsconfig.json'),
    JSON.stringify({
      compilerOptions: {
        target: 'es2023',
        module: 'esnext',
        moduleResolution: 'bundler',
        strict: true,
        noEmit: true,
        skipLibCheck: true,
        types: [],
        paths: { '@tactiql/runtime': [join(runtime, 'index.ts')], '@tactiql/runtime/*': [join(runtime, '*.ts')] },
      },
      include: ['src'],
    }),
  );
  writeFileSync(join(root, 'src', 'feeds.ts'), source);
  const before = process.env.TACTIQL_COMPACT_THRESHOLD;
  process.env.TACTIQL_COMPACT_THRESHOLD = '1e15';
  try {
    compiler = await Compiler.create(
      resolveConfig({
        root,
        schema: 'schema.graphql',
        backend: 'typescript',
        refetch: { Team: 'owner', Project: 'project' },
      }),
    );
    const result = compiler.transform(join(root, 'src', 'feeds.ts'))!;
    expect(result.diagnostics).toEqual([]);
    code = result.code ?? '';
  } finally {
    if (before === undefined) delete process.env.TACTIQL_COMPACT_THRESHOLD;
    else process.env.TACTIQL_COMPACT_THRESHOLD = before;
  }
}, compileLimit(6));
afterAll(() => {
  compiler?.close();
  rmSync(root, { recursive: true, force: true });
});

/** The artifact of an operation, as the compiled module holds it. */
const artifact = (name: string): Record<string, unknown> => {
  const marker = `const $tactiql_${name} = `;
  const start = code.indexOf(marker);
  expect(start, `${name} in\n${code.slice(0, 2000)}`).toBeGreaterThan(-1);
  const line = code.slice(start + marker.length);
  return JSON.parse(line.slice(0, line.indexOf('};') + 1)) as Record<string, unknown>;
};
/** The paths of a `nullable`, each response key's hash left out. */
const paths = (nullable: unknown) =>
  Object.keys(nullable as object)
    .map((path) => path.replace(/_[0-9a-f]{8}/g, ''))
    .sort();

describe("the shapes of a feed's later pages", () => {
  it("by key through node(id:): below the interface's member, a page's list and what an item has null or empty", () => {
    const pages = artifact('feeds_UserTodos_feedPagesQuery');
    expect((pages.feed as { via: string }).via).toBe('node');
    expect(paths(pages.nullable)).toEqual([
      'node|User.todos.nodes',
      'node|User.todos.nodes.assignee',
      'node|User.todos.nodes.reviewer',
      'node|User.todos.nodes.tags',
    ]);
    const nullable = Object.fromEntries(
      Object.entries(pages.nullable as object).map(([path, shape]) => [path.replace(/_[0-9a-f]{8}/g, ''), shape]),
    );
    expect(nullable['node|User.todos.nodes.assignee']).toEqual({ __typename: 0, id: 0, name: 0 });
    expect(nullable['node|User.todos.nodes.tags']).toEqual({ __typename: 0, id: 0, name: 0 });
    // An interface's object written where the page has null: a shape per member.
    expect(nullable['node|User.todos.nodes.reviewer']).toEqual({
      '|Bot': { __typename: 0, id: 0, login: 0 },
      '|User': { __typename: 0, id: 0, login: 0 },
    });
  });

  it("through the config's refetch field that returns an interface: below the member", () => {
    const pages = artifact('feeds_TeamTodos_feedPagesQuery');
    expect(paths(pages.nullable)).toEqual([
      'owner|Team.todos.nodes',
      'owner|Team.todos.nodes.assignee',
      'owner|Team.todos.nodes.reviewer',
      'owner|Team.todos.nodes.tags',
    ]);
  });

  it("through the config's refetch field that returns the object type: as below any object", () => {
    const pages = artifact('feeds_ProjectTodos_feedPagesQuery');
    expect(paths(pages.nullable)).toEqual([
      'project.todos.nodes',
      'project.todos.nodes.assignee',
      'project.todos.nodes.reviewer',
      'project.todos.nodes.tags',
    ]);
  });

  it("by the path of the parent's query through a union: below the member, and in the parent's query too", () => {
    // Its pages operation goes with the parent's query, the route its result notes.
    const parent = artifact('feeds_BoardPageQuery');
    const [route] = parent.routes as { pages: Record<string, unknown> }[];
    const pages = route!.pages;
    expect(pages.name).toBe('feeds_BoardPage_BoardTodos_feedPagesQuery');
    expect(paths(pages.nullable)).toEqual([
      'pinned|Board.todos.nodes',
      'pinned|Board.todos.nodes.assignee',
      'pinned|Board.todos.nodes.reviewer',
      'pinned|Board.todos.nodes.tags',
    ]);
    expect(paths(parent.nullable)).toEqual(paths(pages.nullable));
  });

  it('a nullable past 2 KB with a shape per member of an interface, written compact, expands to the same shapes', () => {
    const pages = artifact('feeds_UserTodos_feedPagesQuery');
    expect(JSON.stringify(pages.nullable).length).toBeGreaterThan(2048);
    const lists = new TypeLists();
    const compact = compactArtifact(pages, lists, 0)!;
    expect(compact.nullable).toBeDefined();
    // The members' shapes are written once per group, not per member.
    expect(JSON.stringify(compact.nullable)).not.toMatch(/"\|\w/);
    const rest = Object.fromEntries(Object.entries(pages).filter(([name]) => !(name in compact)));
    const read = expanding<Record<string, unknown>>(
      JSON.parse(JSON.stringify(rest)),
      JSON.parse(JSON.stringify(compact)),
      lists.lists,
    );
    expect(sorted(read.nullable)).toEqual(sorted(pages.nullable));
  });
});

/** `nullable` is read by key, never in order. */
function sorted(value: unknown): unknown {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(
        Object.entries(value)
          .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
          .map(([key, each]) => [key, sorted(each)]),
      )
    : value;
}
