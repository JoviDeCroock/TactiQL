/**
 * The rule for an insert with `refetch: false`, over many shapes of the value at once: once the server
 * answers, the row shows the server's value of every field the list reads, or the list is asked and the
 * compiler says so (`asks`). Never a value of the client's kept in silence, and never a row that leaves
 * the screen because the result lacks a field. Each case is a component of one compiled project (the
 * compiler's own documents and artifacts), run against graphql-js on both caches and both bindings, into
 * an empty list and into one with a row. Each case has its own list (`tag`): a value is checked against every reader of its list.
 */
import { rmSync } from 'node:fs';
import { cacheExchange as documentCache, Client, fetchExchange } from '@urql/core';
import { Window } from 'happy-dom';
import { buildSchema, graphql, Kind, parse, type SelectionSetNode } from 'graphql';
import { afterAll, describe, expect, it } from 'vitest';
import { normalizedCache as graphcache } from '../src/graphcache.ts';
import { afterCacheExchange } from '../src/index.ts';
import { until } from './scenarios.ts';
import { build, scratch, viewOf, type Framework } from './compiled-project.ts';

const window = new Window({ url: 'http://localhost/' });
for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event'] as const) {
  Object.defineProperty(globalThis, key, {
    value: key === 'window' ? window : window[key],
    configurable: true,
    writable: true,
  });
}
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const sdl = `
type Query { todos(tag: String!): [Todo!]! page(tag: String!): TodoConnection! viewer: User! owner: User! }
type TodoConnection { edges: [TodoEdge!]! }
type TodoEdge { rank: Int! node: Todo! }
type Two { before: Todo! after: Todo! }
type Todo { id: ID! text: String! author: User! watchers: [User] details: Details! comments(first: Int): [Comment!]! }
type Comment { body: String! }
type User { id: ID! email: String! avatar(size: Int!): String! }
type Details { summary: String! labels: [Label!]! }
type Label { title: String! }
type Payload { todo: Todo errors: [String!]! }
type Mutation { addTodo(text: String!): Todo! saveTodo(text: String!): Payload! both(text: String!): Two! }
`;

/**
 * A value of the insert, and how its row shows: `show` is the row's text (`todo` is the item), `draft` what it
 * shows before the server answers, `server` after. `asks`: the code of the diagnostic that says the list is asked
 * again (the row then settles on the list's answer); without it, nothing is asked. `selects`: paths the mutation
 * selects for the row (from its root field).
 */
interface Case {
  readonly value: string;
  readonly show: string;
  readonly draft: string;
  readonly server: string;
  readonly method?: 'addTodo' | 'saveTodo' | 'both';
  /** The list, and its rows, where it is not `query.todos` (`TAG` is the case's tag); `key` the row's key, `edge` what insert.edge gives. */
  readonly into?: string;
  readonly rows?: string;
  readonly key?: string;
  readonly edge?: string;
  readonly setup?: string;
  readonly top?: string;
  readonly asks?: string;
  /** Asked at run time with no diagnostic: the server named another object than the value's query data, and no data on screen has its fields. */
  readonly asked?: true;
  readonly selects?: readonly string[];
  /** Paths the mutation must not select (what other queries hold at a link, and would be asked for). */
  readonly leaves?: readonly string[];
}

const email = "(todo.watchers?.map((watcher) => watcher?.email ?? '-').join(',') ?? 'none')";
const labels =
  "todo.text + '/' + todo.details.summary + '/' + todo.details.labels.map((label) => label.title).join(',')";
const authorEmail = "todo.text + '/' + todo.author.email";
const cases: Record<string, Case> = {
  // Controls: a literal the list reads all of.
  Literal: {
    value: "{ id: temporaryId(), text: 'draft', author: { id: 'u1', email: 'draft@test' } }",
    show: "todo.text + '/' + todo.author.email",
    draft: 'draft/draft@test',
    server: 'server/server@test',
    selects: ['addTodo.text', 'addTodo.author.email'],
  },
  InPayload: {
    method: 'saveTodo',
    value: "{ id: temporaryId(), text: 'draft', author: { id: 'u1', email: 'draft@test' } }",
    show: "todo.text + '/' + todo.author.email",
    draft: 'draft/draft@test',
    server: 'server/server@test',
    selects: ['saveTodo.todo.text', 'saveTodo.todo.author.email'],
  },
  // Finding 8: null for a nullable list of objects, or an empty one (a null item in it is refused: TACTIQL1129).
  WatchersNull: {
    value: "{ id: temporaryId(), text: 'draft', author: { id: 'u1', email: 'draft@test' }, watchers: null }",
    show: `todo.text + '/' + ${email}`,
    draft: 'draft/none',
    server: 'server/w@test',
    selects: ['addTodo.watchers.email'],
  },
  WatchersEmpty: {
    value: "{ id: temporaryId(), text: 'draft', author: { id: 'u1', email: 'draft@test' }, watchers: [] }",
    show: `todo.text + '/' + ${email}`,
    draft: 'draft/',
    server: 'server/w@test',
    selects: ['addTodo.watchers.email'],
  },
  // Finding 9: an object without key fields holds a list of objects; in an empty list the row is built from the query's shapes.
  UnkeyedNestedList: {
    value:
      "{ id: temporaryId(), text: 'draft', details: { summary: 'draftSummary', labels: [{ title: 'draftLabel' }] } }",
    show: labels,
    draft: 'draft/draftSummary/draftLabel',
    server: 'server/serverSummary/serverLabel',
    selects: ['addTodo.details.summary', 'addTodo.details.labels.title'],
  },
  LabelsFromMap: {
    setup: "const names = ['a', 'b'];",
    value:
      "{ id: temporaryId(), text: 'draft', details: { summary: 'draftSummary', labels: names.map((title) => ({ title })) } }",
    show: labels,
    draft: 'draft/draftSummary/a,b',
    server: 'server/serverSummary/serverLabel',
    selects: ['addTodo.details.labels.title'],
  },
  LabelsEmpty: {
    value: "{ id: temporaryId(), text: 'draft', details: { summary: 'draftSummary', labels: [] } }",
    show: labels,
    draft: 'draft/draftSummary/',
    server: 'server/serverSummary/serverLabel',
    selects: ['addTodo.details.labels.title'],
  },
  // Finding 7: a nested object given by a binding or a helper (a spread is refused: TACTIQL1129): the mutation selects what the list reads of it.
  AuthorBinding: {
    setup: "const author = { id: 'u1', email: 'draft@test' };",
    value: "{ id: temporaryId(), text: 'draft', author }",
    show: authorEmail,
    draft: 'draft/draft@test',
    server: 'server/server@test',
    selects: ['addTodo.author.email'],
  },
  AuthorHelper: {
    top: "const authorOf = (email: string) => ({ id: 'u1', email });",
    value: "{ id: temporaryId(), text: 'draft', author: authorOf('draft@test') }",
    show: authorEmail,
    draft: 'draft/draft@test',
    server: 'server/server@test',
    selects: ['addTodo.author.email'],
  },
  // Query data: its own query selects what the list reads of it, and the mutation its key (the server's author is the viewer)...
  AuthorQueryData: {
    setup: 'handles.seen = query.viewer.email;',
    value: "{ id: temporaryId(), text: 'draft', author: query.viewer }",
    show: authorEmail,
    draft: 'draft/server@test',
    server: 'server/server@test',
    selects: ['addTodo.author.id'],
    leaves: ['addTodo.author.email'],
  },
  // ... and where the server names another, the row keeps the value's until the list, asked, answers.
  AuthorOtherData: {
    setup: 'handles.seen = query.owner.email;',
    value: "{ id: temporaryId(), text: 'draft', author: query.owner }",
    show: authorEmail,
    draft: 'draft/other@test',
    server: 'server/server@test',
    asked: true,
    selects: ['addTodo.author.id'],
    leaves: ['addTodo.author.email'],
  },
  // Finding 10: a field with arguments the list reads below the item: no result carries it, so the list is asked.
  AuthorAvatar: {
    value: "{ id: temporaryId(), text: 'draft', author: { id: 'u1', email: 'd@test', avatar: 'draft.png' } }",
    show: "todo.text + '/' + todo.author.avatar({ size: 2 })",
    draft: 'draft/draft.png',
    server: 'server/server2.png',
    asks: 'TACTIQL1360',
  },
  WatcherAvatarNull: {
    value: "{ id: temporaryId(), text: 'draft', author: { id: 'u1', email: 'd@test' }, watchers: null }",
    show: "todo.text + '/' + (todo.watchers?.map((watcher) => watcher?.avatar({ size: 3 })).join(',') ?? 'none')",
    draft: 'draft/none',
    server: 'server/w3.png',
    asks: 'TACTIQL1360',
  },
  // A field with arguments the list reads without them (`comments()`): the result carries it as the list reads it.
  CommentsUnargued: {
    value: "{ id: temporaryId(), text: 'draft', comments: [] }",
    show: "todo.text + '/' + todo.comments().map((comment) => comment.body).join(',')",
    draft: 'draft/',
    server: 'server/serverComment',
    selects: ['addTodo.comments.body'],
  },
  // Finding 11: an edge's own field insert.edge gives, which no result carries; a result with two objects of the list's type.
  EdgeRank: {
    into: "query.page({ tag: 'TAG' })",
    rows: "query.page({ tag: 'TAG' }).edges",
    key: 'todo.node.id',
    edge: '{ rank: 1 }',
    value: "{ id: temporaryId(), text: 'draft' }",
    show: "todo.node.text + '/' + todo.rank",
    draft: 'draft/1',
    server: 'server/10',
    asks: 'TACTIQL1363',
  },
  TwoObjects: {
    method: 'both',
    value: "{ id: temporaryId(), text: 'draft', author: { id: 'u1', email: 'draft@test' } }",
    show: authorEmail,
    draft: 'draft/draft@test',
    server: 'server/server@test',
    asks: 'TACTIQL1360',
  },
};

/** The server's object for the row, and a row the list may have already. */
const avatar =
  (name: string) =>
  ({ size }: { size: number }) =>
    `${name}${size}.png`;
const comments = (body: string) => () => [{ body }];
const serverTodo = {
  id: 's1',
  text: 'server',
  author: { id: 'u2', email: 'server@test', avatar: avatar('server') },
  watchers: [{ id: 'w1', email: 'w@test', avatar: avatar('w') }],
  comments: comments('serverComment'),
  details: { summary: 'serverSummary', labels: [{ title: 'serverLabel' }] },
};
const existing = {
  id: 'e1',
  text: 'existing',
  author: { id: 'u7', email: 'e@test', avatar: avatar('e') },
  watchers: [{ id: 'w9', email: 'e@test', avatar: avatar('e') }],
  comments: comments('eComment'),
  details: { summary: 'eSummary', labels: [{ title: 'eLabel' }] },
};

const files: Record<string, string> = {};
for (const [id, each] of Object.entries(cases)) {
  files[`${id}.tsx`] = `import { startMutation, startQuery, temporaryId } from './graphql';
${each.top ?? ''}
export const handles: { add?: () => Promise<unknown>; seen?: unknown } = {};
export function Screen() {
  const query = startQuery();
  const mutation = startMutation();
  ${each.setup ?? ''}
  handles.add = () => mutation.${each.method ?? 'addTodo'}({ text: 'draft' }, { refetch: false, insert: { into: ${each.into?.replace('TAG', id) ?? `query.todos({ tag: '${id}' })`}, value: ${each.value}${each.edge ? `, edge: ${each.edge}` : ''} } });
  return <ul>{${each.rows?.replace('TAG', id) ?? `query.todos({ tag: '${id}' })`}.map((todo) => <li key={${each.key ?? 'todo.id'}}>{${each.show}};</li>)}</ul>;
}
`;
}
files['index.tsx'] = Object.keys(cases)
  .map((id) => `export * as ${id} from './${id}';`)
  .join('\n');

/** The paths a document selects from its root, fragments and inline fragments flattened. */
function selected(document: string): Set<string> {
  const paths = new Set<string>();
  const model = parse(document);
  const walk = (set: SelectionSetNode, prefix: string) => {
    for (const node of set.selections) {
      if (node.kind === Kind.FIELD) {
        paths.add(prefix + node.name.value);
        if (node.selectionSet) walk(node.selectionSet, `${prefix}${node.name.value}.`);
      } else if (node.kind === Kind.INLINE_FRAGMENT) walk(node.selectionSet, prefix);
    }
  };
  for (const definition of model.definitions)
    if (definition.kind === Kind.OPERATION_DEFINITION) walk(definition.selectionSet, '');
  return paths;
}

const schema = buildSchema(sdl);

/** graphql-js over a list of todos: the mutation waits for `release`, then puts the server's row at the start. */
function server(initial: readonly object[]) {
  let list = [...initial];
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  const requests: { kind: 'query' | 'mutation'; document: string }[] = [];
  const created = async () => {
    await held;
    list = [serverTodo, ...list];
    return serverTodo;
  };
  const rootValue = {
    todos: () => list,
    page: () => ({ edges: list.map((node, index) => ({ rank: 10 + index, node })) }),
    viewer: () => ({ id: 'u2', email: 'server@test' }),
    owner: () => ({ id: 'u9', email: 'other@test' }),
    addTodo: created,
    saveTodo: async () => ({ todo: await created(), errors: [] }),
    // Two objects of the list's type: the one it created, and another.
    both: async () => ({ after: await created(), before: { ...existing, id: 'b0', text: 'before' } }),
  };
  const fetch = async (_url: unknown, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as { query: string; variables?: Record<string, unknown> };
    requests.push({ kind: body.query.trimStart().startsWith('mutation') ? 'mutation' : 'query', document: body.query });
    const result = await graphql({ schema, source: body.query, variableValues: body.variables, rootValue });
    return new Response(JSON.stringify(result), { headers: { 'content-type': 'application/json' } });
  };
  return { fetch, release: () => release(), requests };
}

const CACHES = ['document cache', 'Graphcache'] as const;

describe.each<Framework>(['react', 'preact'])('an insert with refetch: false (%s)', (framework) => {
  let built: Awaited<ReturnType<typeof build>> | undefined;
  const project = async () =>
    (built ??= await build('insert-settles', framework, sdl, files, 'index.tsx', {}, ['TACTIQL1360', 'TACTIQL1363']));

  describe.each(CACHES)('%s', (cache) => {
    for (const [id, each] of Object.entries(cases)) {
      for (const rows of [[], [existing]] as const) {
        it(`${id}, into ${rows.length ? 'a list with a row' : 'an empty list'}: ${each.asks ? `${each.asks} says the list is asked, and the row settles on its answer` : each.asked ? 'the list is asked, and the row settles on its answer' : 'the row settles on the result, nothing asked'}`, async () => {
          const { exports, notes } = await project();
          const { handles, Screen } = exports[id] as { handles: { add: () => Promise<unknown> }; Screen: unknown };
          const said = notes.filter((note) => note.startsWith(`${id}.tsx:`) && /TACTIQL13(60|63)/.test(note));
          expect(
            said.map((note) => /TACTIQL\d+/.exec(note)![0]),
            said.join('\n'),
          ).toEqual(each.asks ? [each.asks] : []);
          const api = server(rows);
          const client = new Client({
            url: 'http://localhost/graphql',
            exchanges: [
              cache === 'Graphcache' ? graphcache(exports.graphcache ?? {}) : documentCache,
              afterCacheExchange(),
              fetchExchange,
            ],
            fetch: api.fetch as never,
            preferGetMethod: false,
          });
          const view = await viewOf(framework, window as never);
          const { Provider } = view.bindings;
          view.render(
            view.h(
              Provider,
              { value: client },
              view.h(view.bindings.QueryBoundary ?? 'div', { pending: 'loading' }, view.h(Screen as never, {})),
            ),
          );
          // The new row's text: the list's rows but the one it had.
          const row = () =>
            view
              .text()
              .split(';')
              .filter((text) => text && !text.startsWith('existing') && text !== 'loading');
          const trail = () =>
            `requests: ${api.requests.map((request) => request.kind).join(',')}; screen: ${view.text()}`;
          try {
            await until(() =>
              expect(
                [api.requests.length, view.text().startsWith('existing') || (!rows.length && view.text() === '')],
                trail(),
              ).toEqual([1, true]),
            );
            const call = handles.add();
            await until(() => expect(row(), trail()).toEqual([each.draft]));
            // From the server's answer on, the row is on screen in every render until it shows the server's values.
            const seen: string[][] = [];
            const watch = setInterval(() => seen.push(row()), 0);
            api.release();
            await call;
            await until(() => expect(row(), trail()).toEqual([each.server]));
            await new Promise((resolve) => setTimeout(resolve, 30));
            clearInterval(watch);
            seen.push(row());
            expect(
              seen.filter((texts) => texts.length !== 1),
              trail(),
            ).toEqual([]);
            expect(row(), trail()).toEqual([each.server]);
            const mutation = api.requests.find((request) => request.kind === 'mutation')!;
            const paths = selected(mutation.document);
            expect(
              (each.selects ?? []).filter((path) => !paths.has(path)),
              mutation.document,
            ).toEqual([]);
            expect(
              (each.leaves ?? []).filter((path) => paths.has(path)),
              mutation.document,
            ).toEqual([]);
            // The document cache asks the list only where the compiler said it would (Graphcache asks it itself after a new object).
            if (cache === 'document cache')
              expect(api.requests.filter((request) => request.kind === 'query').length, trail()).toBe(
                each.asks || each.asked ? 2 : 1,
              );
          } finally {
            view.unmount();
          }
        });
      }
    }
  });
});

// A result without a field the list reads (the document a compiler wrote before the list read it, a server that
// leaves it out): the row stays on screen with the value's fields, and the list is asked once for the server's.
describe.each<Framework>(['react', 'preact'])(
  'an insert whose result lacks a field the list reads (%s)',
  (framework) => {
    let built: Awaited<ReturnType<typeof build>> | undefined;
    // The mutation as it was compiled before it selected what the list reads of watchers: their keys only.
    const older = (file: string, code: string) =>
      file !== 'WatchersNull.tsx'
        ? code
        : code.replace(/(WatchersNull_add_addTodoMutation = .*?watchers \{\\n\s*__typename\\n\s*)email\\n\s*/, '$1');
    const project = async () =>
      (built ??= await build(
        'insert-settles-older',
        framework,
        sdl,
        files,
        'index.tsx',
        {},
        ['TACTIQL1360', 'TACTIQL1363'],
        undefined,
        older,
      ));

    it.each(CACHES)(
      "%s: the row keeps the value's fields, never leaves the screen, and shows the server's once the list answers",
      async (cache) => {
        const { exports, compiled } = await project();
        expect(compiled['WatchersNull.tsx']).toMatch(
          /WatchersNull_add_addTodoMutation = .*?watchers \{\\n\s*__typename\\n\s*id/,
        );
        const { handles, Screen } = exports.WatchersNull as {
          handles: { add: () => Promise<unknown> };
          Screen: unknown;
        };
        const api = server([existing]);
        const client = new Client({
          url: 'http://localhost/graphql',
          exchanges: [
            cache === 'Graphcache' ? graphcache(exports.graphcache ?? {}) : documentCache,
            afterCacheExchange(),
            fetchExchange,
          ],
          fetch: api.fetch as never,
          preferGetMethod: false,
        });
        const view = await viewOf(framework, window as never);
        view.render(
          view.h(
            view.bindings.Provider,
            { value: client },
            view.h(view.bindings.QueryBoundary, { pending: 'loading' }, view.h(Screen as never, {})),
          ),
        );
        const row = () =>
          view
            .text()
            .split(';')
            .filter((text) => text && !text.startsWith('existing') && text !== 'loading');
        const trail = () =>
          `requests: ${api.requests.map((request) => request.kind).join(',')}; screen: ${view.text()}`;
        const warn = console.warn;
        const warnings: string[] = [];
        console.warn = (...args: unknown[]) => void warnings.push(args.join(' '));
        try {
          await until(() => expect(view.text(), trail()).toMatch(/^existing/));
          const call = handles.add();
          await until(() => expect(row(), trail()).toEqual(['draft/none']));
          const seen: string[][] = [];
          const watch = setInterval(() => seen.push(row()), 0);
          api.release();
          await call;
          await until(() => expect(row(), trail()).toEqual(['server/w@test']));
          clearInterval(watch);
          expect(
            seen.filter((texts) => texts.length !== 1),
            trail(),
          ).toEqual([]);
          expect(
            api.requests.map((request) => request.kind),
            trail(),
          ).toEqual(['query', 'mutation', 'query']);
          expect(warnings.filter((text) => text.includes('has no "email"'))).toHaveLength(1);
        } finally {
          console.warn = warn;
          view.unmount();
        }
      },
    );
  },
);
