/**
 * Every recipe of the registry, compiled (diagnostics.ts: a recipe per cause of a code).
 * A recipe's `before` is completed into a module of the fixture app (src/recipes/recipe.tsx:
 * its `setup` around it, and the imports of the generated module it uses), and must compile
 * to its code with that recipe chosen; its `after` must compile without it, and select the
 * fields `reads` names, so a recipe cannot pass by deleting the feature or adding a cast.
 * Recipes that cannot be compiled alone are listed below, with the reason.
 *
 * The recipes of the call-shape, optimistic, remove and insert codes are written against
 * a world of their own (WORLD_CODES): a todo list whose rows read text, done, the author's
 * name and the labels, notifications marked read by a mutation that returns a Boolean,
 * issues changed through a payload wrapper, a board without key fields, steps without key
 * fields (written whole), pins that may have them, and a size read with arguments. Each `before`
 * is a snippet in an event handler of that world and has its code with that recipe chosen;
 * each `after` has no diagnostic at all.
 */
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildSchema, parse, TypeInfo, visit, visitWithTypeInfo } from 'graphql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Compiler, findTopic, registry, resolveConfig, TOPIC_NAMES, TOPICS, type BackendName, type NogqlConfig as Config, type Diagnostic, type Recipe } from '../src/index.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'app');
const path = join(root, 'src', 'recipes', 'recipe.tsx');
const schema = buildSchema(readFileSync(join(root, 'schema.graphql'), 'utf8'));

/**
 * Recipes that are not compiled here, by `CODE/id`, and why. Each is either a command or
 * a config change rather than code, or needs more than one module or another schema; the
 * test named in the reason covers the code instead.
 */
export const notCompiled: Record<string, string> = {
  'NOGQL1271/stale-30': "a dev server's note on a 'use cache: private' of a Next.js project (next/cache, next.config's profiles): test/private-cache.test.ts reports it and not the after",
  'NOGQL1276/provide': 'a feed read from a context nothing provides, across modules: test/feeds.test.ts (AddUnprovided) reports it, and a provided one (AddContext) is checked',
  'NOGQL1276/hand-down': 'a feed handed to a component nothing renders, across modules: test/feeds.test.ts (AddLoose) reports it, and one handed down (AddProp) is checked',
  'NOGQL1276/start-in-hook': 'a feed handed to a component nothing renders, across modules: test/feeds.test.ts (AddLoose) reports it, and one started in a hook (AddHook) is checked',
  'NOGQL2005/render-by-name': 'a world of its own (Chip, Feed, Tasks): test/argumentRecipes.test.ts compiles both sides, and the help of each cause shows it',
  'NOGQL2005/destructure-props': 'a world of its own (Chip, Feed, Tasks): test/argumentRecipes.test.ts compiles both sides, and the help of each cause shows it',
  'NOGQL2005/read-in-component': 'a world of its own (Chip, Feed, Tasks): test/argumentRecipes.test.ts compiles both sides, and the help of each cause shows it',
  'NOGQL2005/one-page-size': 'a world of its own (Chip, Feed, Tasks): test/argumentRecipes.test.ts compiles both sides, and the help of each cause shows it',
  'NOGQL2005/one-list-arguments': 'a world of its own (Chip, Feed, Tasks): test/argumentRecipes.test.ts compiles both sides, and the help of each cause shows it',
  'NOGQL2005/read-on-each-prop': 'a world of its own (Chip, Feed, Tasks): test/argumentRecipes.test.ts compiles both sides, and the help of each cause shows it',
  'NOGQL2005/one-reader': 'a world of its own (Chip, Feed, Tasks): test/argumentRecipes.test.ts compiles both sides, and the help of each cause shows it',
  'NOGQL2005/element-each': 'a world of its own (Chip, Feed, Tasks): test/argumentRecipes.test.ts compiles both sides, and the help of each cause shows it',
  'NOGQL1270/per-request': 'a server project with next/headers (fixtures/rsc, app/visitor): test/server.test.ts reports it',
  'NOGQL1270/drop-flag': 'a server project with next/headers (fixtures/rsc, app/visitor): test/server.test.ts reports it',
  'NOGQL1001/pass-by-itself': 'a guard of main (c0b595c): the compiler following a value to data of a type it cannot be with no cast, check or declared type saying so; no program is known to reach it',
  'NOGQL1007/consume-as-source': 'a package.json change, in a monorepo: test/monorepo.test.ts reports a component of a built package and compiles it consumed as source',
  'NOGQL2004/include-module': 'a tsconfig.json change: a project whose include leaves out a module the compiler meets',
  'NOGQL2004/report-bug': 'a compiler bug: no program is known to trigger it',
  'NOGQL1012/read-in-reader': 'a live query: needs the live fixture (live.test.ts "reports live queries out of a module-level const, ...")',
  'NOGQL1033/report-it': 'a compiler bug, not a program: rewrites are made inside out (2769a0f), so no program overlaps two; compiler.test.ts "reports rewrites that would overlap instead of throwing" injects one',
  'NOGQL1094/run-existing': 'reported by check(), which links every module: compiler.test.ts "takes two definitions of node(id) whose readers read different things, or of different types, as two queries (NOGQL1094)"',
  'NOGQL1165/config-refetch': 'a nogql.config.ts change: compiler.test.ts "reports what a nested feed cannot compile", and the config is checked by NOGQL1171',
  'NOGQL1135/export': 'needs the query to start in another module than the value: compiler.test.ts, and its fix in fixes.test.ts',
  'NOGQL1145/module-level-const': 'a live query: needs signals: true and the live fixture (live.test.ts)',
  'NOGQL1146/pass-signal': 'a live query: needs signals: true and the live fixture (live.test.ts)',
  'NOGQL1146/computed-argument': 'a live query: needs signals: true and the live fixture (live.test.ts)',
  'NOGQL1147/turn-option': 'a nogql.config.ts change (signals: true): live.test.ts, and its fix in fixes.test.ts',
  'NOGQL1148/read-where-followed': 'a live query: needs signals: true and the live fixture (live.test.ts)',
  'NOGQL1148/hand-on-needed': 'a live query: needs signals: true and the live fixture (live.test.ts)',
  'NOGQL1149/second-definition': 'a live query: needs signals: true and the live fixture (live.test.ts)',
  'NOGQL1320/query-in-test': 'a test module and an app module: test/test-modules.test.ts applies it to a test that reads what the app does not fetch',
  'NOGQL1320/read-in-app': 'a test module and an app module: test/test-modules.test.ts applies it to the app module of a test that reads what the app does not fetch',
  'NOGQL1171/name-key-field': 'a nogql.config.ts error, thrown when the compiler starts: compiler.test.ts',
  'NOGQL1185/await-in-server': 'a server component: needs the rsc fixture (server.test.ts)',
  'NOGQL1185/use-client': 'a server component: needs the rsc fixture (server.test.ts)',
  'NOGQL1186/cache-per-request': 'a server module: needs the rsc fixture (server.test.ts), and its fix in fixes.test.ts',
  'NOGQL2001/rename': 'two modules or functions of one name: compiler.test.ts "reports colliding fragment names and response keys, unknown keys and guards it cannot hoist"',
  'NOGQL1040/pass-from-start': 'needs a component passing 33 props on: compiler.test.ts "links props passed on through many levels in polynomial time"; the after runs in soundness.test.ts (adviceRecipes.ts)',
  'NOGQL1015/child-with-value': 'needs a required argument of a custom scalar: every other input type has a placeholder to send while the guard does not hold',
  'NOGQL2003/read-in-own-query': 'needs a schema where two union members return one field with different types: diagnostics.test.ts "an invalid document"',
  'NOGQL2003/report-bug': 'a compiler bug: no program is known to trigger it',
  'NOGQL2007/narrow-to-types': 'needs a schema where a type lacks a field of an interface it implements: schema.test.ts reports it and compiles the after',
  'NOGQL2006/download-again': 'a nogql.config.ts change; the schema error is thrown when the compiler starts: schema.test.ts',
  'NOGQL2006/add-definition': 'a schema file change; the schema error is thrown when the compiler starts: schema.test.ts',
  'NOGQL1250/update-graphcache': 'a package.json change: compiler.test.ts and cli.test.ts check an old Graphcache installed',
  'NOGQL1250/stop-generating': 'a nogql.config.ts change',
  'NOGQL1353/install-runtime': 'a package to install: test/unresolved-runtime.test.ts reports a generated module whose runtime does not resolve, and not one whose does',
  'NOGQL1353/import-generated': 'an import that does not resolve breaks the program the recipes compile in: soundness.test.ts reports it (unresolvedGenerated.ts)',
  'NOGQL1260/file-name-case': 'a file on disk in another case than the import: imports.test.ts "reports an import that names a file in other case, with the spelling on disk (NOGQL1260)"',
  'NOGQL1261/persisted-exchange': 'a nogql.config.ts change (documents stripped) and a client module using Graphcache: imports.test.ts "reports Graphcache in a project that strips documents (NOGQL1261)"',
  'NOGQL1340/run-codegen': 'a generated file: snapshot.test.ts and cli.test.ts check a stale snapshot',
  'NOGQL1340/turn-off': 'a nogql.config.ts change',
  'NOGQL1341/run-codegen': 'a generated file: cli.test.ts checks a missing snapshot the config asks for',
  'NOGQL1341/turn-off': 'a nogql.config.ts change',
  'NOGQL1347/config-later': "a nogql.config.ts change (later: 'defer'): later.test.ts compiles a schema without @defer with it and without it",
  'NOGQL1348/config-refetch': 'a nogql.config.ts change: again.test.ts compiles startQuery(board) without the refetch line (NOGQL1348) and with it',
  'NOGQL1348/read-with-parent': 'needs a type with no key (Stats in fixtures/again): again.test.ts reports the before (Count); the after reads the object as any component does',
  'NOGQL1348/given-object': 'a call the compiler cannot follow: again.test.ts reports the before (Picked); the after is startQuery(todo) as again.test.ts compiles it',
  'NOGQL1349/on-demand': 'a note made where operations are linked, on a row of a list: again.test.ts notes the before (List) and not a row behind a guard (DoneOnly)',
  'NOGQL1349/with-the-list': 'a note made where operations are linked, on a row of a list: again.test.ts notes the before (List); the after reads the object as any component does',
  'NOGQL1349/fetch-anyway': 'a note made where operations are linked, on a row of a list: again.test.ts checks the comment silences it (Ignored)',
  'NOGQL1129/edge': "needs a connection whose edges have a field of their own (GitHub's StargazerEdge.starredAt, fixtures/connections): relay-connections.test.ts reports the before (Stargazers) and compiles the after (StargazersEdge)",
  'NOGQL1363/leave-refetch': "needs a connection with a count (GitHub's LabelConnection.totalCount, fixtures/connections): relay-connections.test.ts warns on the before (LabelsCounted) and not without refetch: false",
  'NOGQL1364/refetch-each-event': "needs a subscription into a connection with a count (fixtures/connections): relay-connections.test.ts warns on the before (LabelsLiveCounted) and not with refetch: ['Label'] (LabelsLiveRefetched)",
  'NOGQL1364/count-elsewhere': 'reads the count on a field no list the events change shows (the app has none): relay-connections.test.ts warns where the count is read beside the rows (LabelsLiveCounted)',
};

/** The codes whose recipes are compiled in the world below rather than in the fixture app. */
const WORLD_CODES = new Set([
  'NOGQL1032', 'NOGQL1070', 'NOGQL1071', 'NOGQL1072', 'NOGQL1073', 'NOGQL1074', 'NOGQL1075',
  'NOGQL1125', 'NOGQL1126', 'NOGQL1127', 'NOGQL1128', 'NOGQL1129', 'NOGQL1370', 'NOGQL1371',
]);

const SDL = `
type Query {
  todos(limit: Int): [Todo!]!
  viewer: User!
  search(text: String!): [SearchResult!]!
  notifications: [Notification!]!
  board: Board!
  banners: [Banner!]!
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
  size(unit: String): Int!
  pins: [Pin!]!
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
"""Labels, which have key fields, and banners, which have none."""
union Pin = Label | Banner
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
  reorderPins(id: ID!): Todo!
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

/**
 * Other codes a recipe's `before` is reported with, by `CODE/id`: a second diagnostic of
 * the same mistake, from another point of view.
 */
const alsoReported: Record<string, string[]> = {
  // A key that can name the author: String() of the author reads none of its fields (NOGQL1096).
  'NOGQL1343/narrow-key': ['NOGQL1096'],
  // A function without a body is given the data (NOGQL1007) and returns data (NOGQL1001).
  'NOGQL1001/use-followed-code': ['NOGQL1007'],
  // Props spread from a function whose code is out of sight: the prop (NOGQL1007) and the call's result (NOGQL1001).
  'NOGQL1007/pass-explicitly': ['NOGQL1001'],
  // A higher-order component: what is passed to the wrapper (NOGQL1018) and what is rendered (NOGQL1007).
  'NOGQL1007/render-wrapped': ['NOGQL1018'],
  // A parameter that cannot become a fragment (NOGQL1008): the reads of it are then from nowhere (NOGQL1001).
  'NOGQL1008/split-parameter': ['NOGQL1001'],
  // A definition the compiler cannot build (NOGQL1090) is then run as something it cannot tell (NOGQL1095).
  'NOGQL1090/write-inline': ['NOGQL1095'],
  // A function given to api.query() by name (NOGQL1097) also reads a value that is not its parameter (NOGQL1005).
  'NOGQL1097/write-inline': ['NOGQL1005'],
  // Data typed any (NOGQL1160) is mapped: the callback's parameter then comes from nowhere (NOGQL1001).
  'NOGQL1160/remove-any': ['NOGQL1001'],
  // A higher-order component: what is passed to the wrapper (NOGQL1018) and what is rendered (NOGQL1007).
  'NOGQL1018/render-wrapped': ['NOGQL1007'],
  // A list passed with the callback to code out of sight: the callback (NOGQL1018) and the list (NOGQL1007).
  'NOGQL1018/make-callee-generic': ['NOGQL1007'],
  // A function pushed into a list: its parameter (NOGQL1001) and the call of what the list holds (NOGQL1055).
  'NOGQL1001/write-in-the-list': ['NOGQL1055'],
};

/**
 * Recipes that are a second fix for the cause of another recipe of their code, by
 * `CODE/id`: the compiler cannot tell which applies (whether the child can be changed,
 * say), so the place names the first, its help mentions the second, and `before` is
 * reported with the first.
 */
const alternativeTo: Record<string, string> = {
  'NOGQL1161/return-object': 'call-on-const',
  'NOGQL1175/remove-call': 'read-fields',
  'NOGQL1165/refetch-from': 'config-refetch',
  'NOGQL1096/pass-typed': 'send-fields',
  'NOGQL1100/handle-in-boundary': 'start-partial',
  'NOGQL1056/read-in-callback': 'return-from-parameters',
  'NOGQL1011/literal-default': 'pass-prop',
  'NOGQL1137/pass-as-prop': 'provide-above',
  'NOGQL2005/own-query': 'read-in-parent',
  // Whether showing a part at once is worth its fetch is the author's call: the note names its own query first.
  'NOGQL1342/fetch-anyway': 'own-query',
  // The second way of the note when the type cannot be asked again by its key: the note names startQuery(todo) or the config line.
  'NOGQL1342/query-by-id': 'own-query',
  // A subscription's insert that cannot ask for a row's field: reading it with a constant keeps the insert, refetch drops it.
  'NOGQL1361/refetch': 'constant',
};

/** Config a recipe's program needs, by `CODE/id`. */
const configs: Record<string, Partial<Config>> = {
  'NOGQL1245/pass-signal': { signals: true },
  'NOGQL1362/event-key': { keys: { Todo: null } },
};

const all = Object.entries(registry).flatMap(([code, info]) => info.recipes.map((recipe) => ({ code, recipe, key: `${code}/${recipe.id}` })));
const compiled = all.filter(({ code, key }) => !(key in notCompiled) && !WORLD_CODES.has(code));
const inWorld = all.filter(({ code, key }) => !(key in notCompiled) && WORLD_CODES.has(code));

/** What the generated module exports, for the imports a program needs. */
const exportsOf = (generated: string) =>
  new Set([...generated.matchAll(/^export (?:declare )?(?:const|function|interface|type|class) (\w+)/gm)].map((match) => match[1]!)
    .concat([...generated.matchAll(/^export \{ (\w+) \}/gm)].map((match) => match[1]!)));

/** `before` or `after` in its setup, with the imports it uses from the generated module and does not declare itself. */
export function programOf(recipe: Recipe, text: string, exported: ReadonlySet<string>): string {
  const body = recipe.setup ? recipe.setup.replace('{{recipe}}', () => text) : text;
  const used = [...exported].filter((name) =>
    new RegExp(`(?<![\\w$.'"])${name}(?![\\w$'"])`).test(body) &&
    !new RegExp(`\\b(?:function|const|let|var|class|type|interface)\\s+${name}\\b`).test(body));
  return (used.length ? `import { ${used.join(', ')} } from '../graphql';\n` : '') + body + '\n';
}

/** Every `Type.field` the documents select. */
function selected(documents: readonly string[]): Set<string> {
  const found = new Set<string>();
  for (const document of documents) {
    const info = new TypeInfo(schema);
    visit(parse(document), visitWithTypeInfo(info, {
      Field(node) {
        const parent = info.getParentType();
        if (parent) found.add(`${parent.name}.${node.name.value}`);
      },
    }));
  }
  return found;
}

/** Applies edits of one file, as an agent does: from the last to the first. */
export function applyEdits(text: string, edits: readonly { start: number; end: number; text: string }[]): string {
  return [...edits].sort((a, b) => b.start - a.start || b.end - a.end).reduce((out, edit) => out.slice(0, edit.start) + edit.text + out.slice(edit.end), text);
}

const show = (diagnostics: readonly Diagnostic[]) =>
  diagnostics.map((diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code}[${diagnostic.recipe ?? '-'}] ${diagnostic.message}`);

describe('the recipe list', () => {
  it('names only topics of the agents guide (`nogql agents <topic>`), and each topic is found by its name and its other names', () => {
    for (const [code, info] of Object.entries(registry)) {
      for (const topic of [info.topic, ...info.recipes.map((recipe) => recipe.topic)]) if (topic) expect(TOPIC_NAMES, code).toContain(topic);
    }
    for (const topic of TOPIC_NAMES) {
      expect(findTopic(topic)).toBe(topic);
      for (const alias of TOPICS[topic].aliases) expect(findTopic(alias), alias).toBe(topic);
    }
    // No name finds two topics.
    const names = TOPIC_NAMES.flatMap((topic) => [topic, ...TOPICS[topic].aliases]);
    expect(new Set(names).size).toBe(names.length);
  });

  it('names a recipe that exists for each one not compiled, and every code with several causes says when each is for', () => {
    const keys = new Set(all.map(({ key }) => key));
    for (const key of Object.keys(notCompiled)) expect(keys, key).toContain(key);
    for (const key of [...Object.keys(configs), ...Object.keys(alsoReported), ...Object.keys(alternativeTo)]) expect(keys, key).toContain(key);
    for (const [code, info] of Object.entries(registry)) {
      const ids = info.recipes.map((recipe) => recipe.id);
      expect(new Set(ids).size, code).toBe(ids.length);
      expect(info.rule, code).toBeTruthy();
      for (const id of ids) expect(id, code).toMatch(/^[a-z][a-z0-9-]*$/);
      if (info.recipes.length > 1) for (const recipe of info.recipes) expect(recipe.when, `${code}/${recipe.id}`).toBeTruthy();
    }
  });
});

describe.each<BackendName>(['typescript', 'tsrs'])('recipes on %s', (backend) => {
  const compilers = new Map<string, Promise<Compiler>>();
  const compilerFor = (key: string) => {
    const config = configs[key] ?? {};
    const id = JSON.stringify(config);
    if (!compilers.has(id)) compilers.set(id, Compiler.create(resolveConfig({ root, schema: 'schema.graphql', backend, ...config })));
    return compilers.get(id)!;
  };
  afterAll(async () => {
    for (const compiler of compilers.values()) (await compiler).close();
  });
  let exported: Set<string> | undefined;
  const compile = async (key: string, recipe: Recipe, text: string) => {
    const compiler = await compilerFor(key);
    exported ??= exportsOf(readFileSync(join(root, 'src', 'graphql.ts'), 'utf8'));
    const source = programOf(recipe, text, exported);
    const result = compiler.transform(path, source, { verify: true })!;
    // With the notes of its operations (NOGQL1342), made only when asked: `nogql check` and a dev server ask.
    return { source, result: { ...result, diagnostics: [...result.diagnostics, ...compiler.notes(result.operations)] } };
  };

  it.each(compiled)('$key', async ({ code, recipe, key }) => {
    const before = await compile(key, recipe, recipe.before);
    // Errors, and the code's own warnings: a warning of another code says nothing about this one.
    const reported = before.result.diagnostics.filter((diagnostic) => diagnostic.severity === 'error' || diagnostic.code === code);
    expect(show(reported), before.source).not.toEqual([]);
    expect(reported.filter((diagnostic) => diagnostic.code === code).length, `${before.source}\n${show(reported).join('\n')}`).toBeGreaterThan(0);
    const chosen = alternativeTo[key] ?? recipe.id;
    for (const diagnostic of reported) {
      if (alsoReported[key]?.includes(diagnostic.code)) continue;
      expect(`${diagnostic.code}[${diagnostic.recipe}]`, `${before.source}\n${show(reported).join('\n')}`).toBe(`${code}[${chosen}]`);
    }
    const after = await compile(key, recipe, recipe.after);
    expect(show(after.result.diagnostics.filter((diagnostic) => diagnostic.severity === 'error' || diagnostic.code === code)), after.source).toEqual([]);
    if (recipe.reads) {
      const reads = selected(after.result.operations.map((operation) => operation.document));
      for (const read of recipe.reads) expect([...reads], `${after.source}\nselects ${read}`).toContain(read);
    }
    // A machine fix, applied as it is, does what the after does: no error left, the same fields selected.
    const fixes = reported.filter((diagnostic) => diagnostic.code === code && diagnostic.fix);
    if (fixes.length) {
      const fixed = applyEdits(before.source, fixes.flatMap((diagnostic) => diagnostic.fix!.edits));
      const result = (await compilerFor(key)).transform(path, fixed, { verify: true })!;
      expect(show(result.diagnostics.filter((diagnostic) => diagnostic.severity === 'error' || diagnostic.code === code)), fixed).toEqual([]);
      const reads = selected(result.operations.map((operation) => operation.document));
      for (const read of recipe.reads ?? []) expect([...reads], `${fixed}\nselects ${read}`).toContain(read);
    }
  });
});

describe.each<BackendName>(['typescript', 'tsrs'])('the fixture app on %s', (backend) => {
  // And the fixtures only soundness.test.ts reads, a project of their own (fixtures/soundness).
  it.each([['the app', root], ['the soundness fixtures', join(root, '..', 'soundness')]])('names the recipe for its cause wherever a code with several causes is reported in %s', async (_, project) => {
    const compiler = await Compiler.create(resolveConfig({ root: project, schema: 'schema.graphql', backend }));
    try {
      const unchosen = compiler.check().diagnostics.filter((diagnostic) =>
        (registry[diagnostic.code]?.recipes.length ?? 0) > 1 && diagnostic.recipe === undefined);
      expect(show(unchosen)).toEqual([]);
    } finally {
      compiler.close();
    }
  });
});

describe.each<BackendName>(['typescript', 'tsrs'])('recipes in the world of mutations on %s', (backend) => {
  let compiler: Compiler;
  let world: string;
  const results = new Map<string, Diagnostic[]>();
  const fileOf = (key: string, side: string) => `${key.replace('/', '_')}_${side}`;
  beforeAll(async () => {
    world = realpathSync(mkdtempSync(join(tmpdir(), 'nogql-recipes-')));
    mkdirSync(join(world, 'src'));
    writeFileSync(join(world, 'schema.graphql'), SDL);
    writeFileSync(join(world, 'tsconfig.json'), JSON.stringify({
      compilerOptions: { target: 'es2023', module: 'esnext', moduleResolution: 'bundler', jsx: 'react-jsx', strict: true, noEmit: true, skipLibCheck: true, types: [] },
      include: ['src'],
    }));
    for (const { key, recipe } of inWorld) {
      writeFileSync(join(world, 'src', `${fileOf(key, 'before')}.tsx`), module(recipe.before));
      writeFileSync(join(world, 'src', `${fileOf(key, 'after')}.tsx`), module(recipe.after));
    }
    const config = resolveConfig({ root: world, schema: 'schema.graphql', backend });
    compiler = await Compiler.create(config);
    compiler.writeSchemaModule();
    compiler.update({ created: [config.output] });
    for (const diagnostic of compiler.check().diagnostics) {
      const name = diagnostic.file.split('/').pop()!.replace(/\.tsx$/, '');
      results.set(name, [...results.get(name) ?? [], diagnostic]);
    }
  });
  afterAll(() => {
    compiler?.close();
    rmSync(world, { recursive: true, force: true });
  });

  it.each(inWorld)('$key', ({ code, recipe, key }) => {
    const before = results.get(fileOf(key, 'before')) ?? [];
    const after = results.get(fileOf(key, 'after')) ?? [];
    // The before has the code, with this recipe chosen and shown as its help; the after compiles clean.
    const mine = before.filter((diagnostic) => diagnostic.code === code);
    expect(show(mine), show(before).join('\n')).not.toEqual([]);
    expect(mine.some((diagnostic) => diagnostic.recipe === recipe.id && diagnostic.help?.includes(`${recipe.title}:`)), show(before).join('\n')).toBe(true);
    expect(show(after)).toEqual([]);
  });
});
