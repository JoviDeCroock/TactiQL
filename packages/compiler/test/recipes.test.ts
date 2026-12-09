/**
 * The help of the optimistic, remove, insert and call-shape diagnostics: each recipe's
 * `before` is compiled in a small project and has to produce its code, and its `after`
 * has to compile without it (without any diagnostic at all), so a help never shows a fix
 * for another case than the one it is chosen for, or one that does not compile.
 *
 * The recipes are written against one world: a todo list whose rows read text, done, the
 * author's name and the labels, notifications marked read by a mutation that returns a
 * Boolean, issues changed through a payload wrapper, and a board without key fields.
 */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { BackendName } from '../src/backend.ts';
import { Compiler, infoOf, resolveConfig, type Diagnostic } from '../src/index.ts';

/** The codes whose help is chosen per cause, with the recipes this test compiles. */
const CODES = [
  'NOGQL1032', 'NOGQL1070', 'NOGQL1071', 'NOGQL1072', 'NOGQL1073', 'NOGQL1074', 'NOGQL1075',
  'NOGQL1125', 'NOGQL1126', 'NOGQL1127', 'NOGQL1128', 'NOGQL1129',
];

const SDL = `
type Query {
  todos(limit: Int): [Todo!]!
  viewer: User!
  search(text: String!): [SearchResult!]!
  notifications: [Notification!]!
  board: Board!
}
interface Node { id: ID! }
type Todo implements Node {
  id: ID!
  text: String!
  done: Boolean!
  pinned: Boolean!
  author: User
  labels: [Label!]!
  steps: [Step!]!
  comments(first: Int): [Comment!]!
}
"""No key fields: a list of them cannot be written from itself."""
type Step { text: String! }
type User implements Node { id: ID! name: String! }
type Label { id: ID! name: String! }
type Comment { id: ID! body: String! }
type Notification { id: ID! read: Boolean! }
type Issue { id: ID! title: String! }
type IssuePayload { issue: Issue clientMutationId: String }
"""No key fields: its lists cannot be told apart, and nothing finds it on screen."""
type Board { name: String! todos: [Todo!]! }
type Banner { text: String! }
union SearchResult = Todo | User
type Mutation {
  addTodo(text: String!): Todo!
  addTodos(texts: [String!]!): [Todo!]!
  toggleTodo(id: ID!): Todo!
  renameTodo(id: ID!, text: String!): Todo!
  removeLabel(todoId: ID!, labelId: ID!): Todo!
  labelTodo(id: ID!, name: String!): Todo!
  assignTodo(id: ID!, userId: ID): Todo!
  deleteTodo(id: ID!): Boolean!
  archiveTodo(id: ID!): Boolean!
  markAllRead: Boolean!
  pin(id: ID!): Node!
  updateIssue(id: ID!, title: String!): IssuePayload!
  dismiss(text: String!): Boolean!
  reorderSteps(id: ID!): Todo!
}
`;

/** A component of the world with `snippet` in an event handler. */
const module = (snippet: string) => `import { startMutation, startQuery, temporaryId, type Notification, type Todo, type User } from './graphql';

function Row({ todo }: { todo: Todo }) {
  return <li>{todo.text} {todo.done ? 'done' : ''} {todo.author?.name} {todo.labels.map((label) => label.name).join(', ')}</li>;
}

export function Recipe(props: {
  todo: Todo;
  item: Todo;
  user: User | null;
  unread: Notification[];
  picked: string[];
  text: string;
  title: string;
  id: string;
  limit: number;
  options: { context?: object; optimistic?: { id: string; done?: boolean } };
}) {
  const { todo, item, user, unread, picked, text, title, id, limit, options } = props;
  const query = startQuery();
  const mutation = startMutation();
  const viewer = query.viewer;
  const todos = query.todos({ limit: 10 });
  const run = () => {
${snippet.split('\n').map((line) => `    ${line};`).join('\n')}
  };
  void [todo, item, user, unread, picked, text, title, id, limit, options, viewer, run];
  return (
    <ul>
      {todos.map((each) => <Row key={each.id} todo={each} />)}
      {query.todos({ limit }).map((each) => <Row key={each.id} todo={each} />)}
      <li>{query.search({ text }).map((hit) => hit.id).join(', ')}</li>
    </ul>
  );
}
`;

interface Case {
  code: string;
  cause: string;
  title: string;
  before: string;
  after: string;
  file: string;
}

const cases: Case[] = CODES.flatMap((code) => infoOf(code)!.recipes.map((recipe, index) => ({
  code,
  cause: recipe.cause ?? '',
  title: recipe.title,
  before: recipe.before,
  after: recipe.after,
  file: `${code}_${index}`,
})));

describe.each<BackendName>(['typescript', 'tsrs'])('the help of each cause, compiled on %s', (backend) => {
  let compiler: Compiler;
  let root: string;
  const results = new Map<string, Diagnostic[]>();
  beforeAll(async () => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'nogql-recipes-')));
    mkdirSync(join(root, 'src'));
    writeFileSync(join(root, 'schema.graphql'), SDL);
    writeFileSync(join(root, 'tsconfig.json'), JSON.stringify({
      compilerOptions: { target: 'es2023', module: 'esnext', moduleResolution: 'bundler', jsx: 'react-jsx', strict: true, noEmit: true, skipLibCheck: true, types: [] },
      include: ['src'],
    }));
    for (const each of cases) {
      writeFileSync(join(root, 'src', `${each.file}_before.tsx`), module(each.before));
      writeFileSync(join(root, 'src', `${each.file}_after.tsx`), module(each.after));
    }
    const config = resolveConfig({ root, schema: 'schema.graphql', backend });
    compiler = await Compiler.create(config);
    compiler.writeSchemaModule();
    compiler.update({ created: [config.output] });
    for (const diagnostic of compiler.check().diagnostics) {
      const name = diagnostic.file.split('/').pop()!.replace(/\.tsx$/, '');
      results.set(name, [...results.get(name) ?? [], diagnostic]);
    }
  }, 240_000);
  afterAll(() => {
    compiler?.close();
    rmSync(root, { recursive: true, force: true });
  });

  it('has a cause for every recipe of these codes, and a recipe for every cause', () => {
    expect(cases.filter((each) => !each.cause).map((each) => `${each.code} ${each.title}`)).toEqual([]);
  });

  it.each(cases.map((each) => [`${each.code} ${each.cause}: ${each.title}`, each] as const))('%s', (_name, each) => {
    const before = results.get(`${each.file}_before`) ?? [];
    const after = results.get(`${each.file}_after`) ?? [];
    // The before has the diagnostic, with this cause's help; the after compiles clean.
    expect(before.map((diagnostic) => diagnostic.code)).toContain(each.code);
    expect(before.filter((diagnostic) => diagnostic.code === each.code).some((diagnostic) => diagnostic.help?.includes(`${each.title}:`))).toBe(true);
    expect(after.map((diagnostic) => `${diagnostic.code} ${diagnostic.message}`)).toEqual([]);
  });
});
