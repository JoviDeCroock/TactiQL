import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import type { BackendName } from '../src/checker/backend.ts';
import { Compiler, eventLines, resolveConfig } from '../src/index.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'app');
const file = (name: string) => join(root, 'src', name);
/** The optimistic values' own fixtures, in a project of their own: each is read by one test, and the whole app by every CLI run. */
const small = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'optimistic');

/**
 * A compiler's cold start: the backend's process, the project, and the analysis of every
 * module the first transform needs (a mutation selects what all the project's queries read).
 * Seconds alone, much longer while the rest of the suite runs in parallel: done once here,
 * under a limit that only catches a hang, so no test's time depends on how busy the machine is.
 */
const COLD_START = compileLimit(19);

// Mutation results and subscription events patch what is on screen: payload wrappers,
// the fields other queries read, `remove`, `insert` and typed patches.
describe.each<BackendName>(['typescript', 'tsrs'])('cache updates on %s', (backend) => {
  let compiler: Compiler;
  let own: Compiler;
  let values: Compiler;
  beforeAll(async () => {
    compiler = await Compiler.create(
      resolveConfig({ root, schema: 'schema.graphql', backend, mutationResults: 'shared' }),
    );
    values = await Compiler.create(
      resolveConfig({ root: small, schema: 'schema.graphql', backend, mutationResults: 'shared' }),
    );
    own = await Compiler.create(resolveConfig({ root, schema: 'schema.graphql', backend, mutationResults: 'own' }));
    compiler.transform(file('executors/lists.tsx'));
    own.transform(file('executors/lists.tsx'));
  }, COLD_START);
  afterAll(() => {
    compiler.close();
    own.close();
    values.close();
  });

  const transform = (name: string, by = compiler) =>
    by.transform(by === values ? join(small, 'src', name) : file(name))!;
  const operation = (name: string, operationName: string, by = compiler) =>
    transform(name, by).operations.find((candidate) => candidate.name === operationName)!;
  const artifact = (code: string, name: string) => {
    const line = code.split('\n')[0]!;
    const start = line.indexOf(`const $tactiql_${name} = `) + `const $tactiql_${name} = `.length;
    const end = line.indexOf('};', start) + 1;
    return JSON.parse(line.slice(start, end)) as Record<string, unknown>;
  };

  it('selects on every keyed object of a result what other queries read, and marks it in print', () => {
    const wrapper = operation('executors/lists.tsx', 'lists_Wrapper_saveTodoMutation');
    expect(wrapper.annotated).toMatchInlineSnapshot(`
      "mutation lists_Wrapper_saveTodoMutation($id: ID!) {
        saveTodo(input: {id: $id}) {
          __typename
          todo {  # in an optimistic value
            __typename
            author {  # for other queries
              __typename
              id
            }
            done  # in an optimistic value
            id  # in an optimistic value
            tags  # for other queries
            text  # for other queries
          }
        }
      }
      "
    `);
    // `InsertNested` reads nothing of its query (it only names the list to insert into): the warning says so. The insert
    // with refetch: false writes comments and note, which take arguments and no result carries: its list is asked anyway.
    expect(transform('executors/lists.tsx').diagnostics.map(({ code, line }) => `${code}:${line}`)).toEqual([
      'TACTIQL1175:67',
      'TACTIQL1360:79',
    ]);
  });

  it('selects only what the code reads with mutationResults: own, and the keyed objects of a payload', () => {
    expect(operation('executors/lists.tsx', 'lists_Plain_saveTodoMutation', own).annotated).toMatchInlineSnapshot(`
      "mutation lists_Plain_saveTodoMutation($id: ID!) {
        saveTodo(input: {id: $id, text: "a"}) {
          __typename
          todo {  # selected for the cache
            __typename
            id
          }
        }
      }
      "
    `);
    expect(operation('executors/lists.tsx', 'lists_Wrapper_saveTodoMutation', own).document).toMatchInlineSnapshot(`
      "mutation lists_Wrapper_saveTodoMutation($id: ID!) {
        saveTodo(input: {id: $id}) {
          __typename
          todo {
            __typename
            done
            id
          }
        }
      }
      "
    `);
  });

  it('selects what other queries read on the objects of subscription events', () => {
    expect(operation('executors/lists.tsx', 'lists_Events_todoAddedSubscription').annotated).toMatchInlineSnapshot(`
      "subscription lists_Events_todoAddedSubscription {
        todoAdded {
          __typename
          author {  # for other queries
            __typename
            id
            name  # for other queries
          }
          done  # for other queries
          id
          tags  # for other queries
          text  # for other queries
        }
      }
      "
    `);
  });

  it('tells the runtime which objects a result patches, and how to find what an optimistic value names', () => {
    const { code } = transform('executors/lists.tsx');
    const pick = (name: string) => {
      const { optimistic, entities } = artifact(code!, name);
      return { optimistic, entities };
    };
    expect(pick('lists_Wrapper_saveTodoMutation')).toMatchInlineSnapshot(`
      {
        "entities": {
          "Todo": {
            "fields": [
              "author",
              "done",
              "id",
              "tags",
              "text",
            ],
            "keys": [
              "id",
            ],
          },
          "User": {
            "fields": [],
            "keys": [
              "id",
            ],
          },
        },
        "optimistic": {
          "fields": {
            "todo": {
              "keys": {
                "Todo": [
                  "id",
                ],
              },
            },
          },
          "keys": {},
        },
      }
    `);
    expect(pick('lists_archive_deleteTodoMutation')).toMatchInlineSnapshot(`
      {
        "entities": undefined,
        "optimistic": {
          "keys": {},
          "typed": {
            "Todo": {
              "keys": {
                "Todo": [
                  "id",
                ],
              },
            },
          },
        },
      }
    `);
    expect(pick('lists_drop_deleteTodoMutation')).toMatchInlineSnapshot(`
      {
        "entities": {
          "Todo": {
            "fields": [],
            "keys": [
              "id",
            ],
          },
        },
        "optimistic": undefined,
      }
    `);
  });

  it('resolves insert.into to the parent object, the response key and the item type', () => {
    const { code } = transform('executors/lists.tsx');
    expect(code!.match(/into: .*?(?=, value: )/g)).toMatchInlineSnapshot(`
      [
        "into: { parent: null, key: "todos_de8f7383", type: "Todo", args: {"limit":10,"status":"OPEN"} }",
        "into: { parent: viewer, key: "todos", type: "Todo" }",
        "into: { feed: feed, type: "Todo", edge: "TodoEdge" }",
        "into: { parent: null, key: "todos_10fafee0", type: "Todo", paths: ["limit","limit"], args: { limit } }",
        "into: { parent: user, key: "todoPages_115ad97c", type: "Todo", edge: "TodoEdge", fields: ["first"], args: { first } }",
        "into: { parent: null, key: "todos", type: "Todo" }",
        "into: { parent: null, key: "todos_10fafee0", type: "Todo", paths: ["limit","limit"], args: { limit } }",
      ]
    `);
    // The runtime finds the list whose query has the values the call passes: `paths` pairs where
    // each variable is in the arguments with its name.
    expect(code).toContain('paths: ["limit","limit"], args: { limit } }');
    // Where a fragment reads the list, its variables are named by each query that spreads it:
    // `fields` are the paths into the arguments, which the runtime compares with the field's
    // arguments in the document of each query on screen.
    expect(operation('executors/lists.tsx', 'lists_InsertFragmentHostQuery').document).toMatch(
      /todoPages_115ad97c: todoPages\(first: \$\w+\)/,
    );
    // A nested object of an insert gets the field's type written in.
    expect(code).toContain(`author: { __typename: "User", id: 'u2', name: 'Bea', avatar: null }`);
    // A list read with runtime arguments is read like the list on screen: one field, one response key.
    expect(operation('executors/lists.tsx', 'lists_InsertShownQuery').document).toMatchInlineSnapshot(`
      "query lists_InsertShownQuery($limit: Int) {
        todos_10fafee0: todos(limit: $limit) {
          __typename
          id
        }
      }
      "
    `);
    // The list named in `into` is not a read: nothing is selected for it.
    expect(operation('executors/lists.tsx', 'lists_InsertQuery').document).toMatchInlineSnapshot(`
      "query lists_InsertQuery {
        viewer {
          __typename
          id
          name
        }
      }
      "
    `);
  });

  it('takes lists in an inserted value: [], literals and map, each item checked and typed like the value', () => {
    const { code, diagnostics } = transform('inserts/Thread.tsx', values);
    expect(diagnostics).toEqual([]);
    // Items of a list get their type written in, in a map's callback too.
    expect(code).toContain(
      'comments: bodies.map((body) => ({ __typename: "Comment", id: temporaryId(), body, author: viewer }))',
    );
    expect(code).toContain(
      `comments: [{ __typename: "Comment", id: temporaryId(), body: 'first', author: { __typename: "User", id: 'u5', name: 'Eve' } }]`,
    );
    // A list of a union has the shape of its items per type, for a list that is still empty.
    const found = artifact(code!, 'Thread_FoundQuery').nullable as Record<string, unknown>;
    expect(Object.keys(found).filter((path) => path.includes('|'))).toEqual([
      'search_7a447010|Todo',
      'search_7a447010|User',
    ]);
    expect(found['search_7a447010|User']).toEqual({ __typename: 0, id: 0, name: 0 });
  });

  it('reports an inserted value that lacks a field the items of its list read, naming the reader', () => {
    const diagnostics = transform('executors/insertListErrors.tsx', values).diagnostics;
    expect(
      diagnostics.map(
        (diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code}: ${diagnostic.message}`,
      ),
    ).toMatchInlineSnapshot(`
      [
        "24:138 TACTIQL1129: Write "comments" of the value addTodo() inserts as a list the compiler can see the items of: [] for none yet, a list of object literals ([{ id: temporaryId(), ... }]) or picked.map((item) => ({ ... })), not "picked": each Comment is checked like the value, against what the list's items read of it.",
        "25:160 TACTIQL1129: The Comment in comments in the value addTodo() inserts has no id: write id: temporaryId() for an object the server has not made yet (temporaryId() from the runtime makes one that cannot collide).",
        "29:82 TACTIQL1129: The value addTodo() inserts is a Board, and Board has no key fields (the keyFields config, \`id\` by default): nothing tells it from the Board the server returns, so the list cannot show it while the mutation runs. Leave insert out: the list refreshes when the mutation returns.",
        "22:96 TACTIQL1129: The value addTodo() inserts into query.todos({ limit: 14 }) has no "comments", which insertListErrors_InsertListErrorsQuery (insertListErrors.tsx:19) reads on each Todo of that list: without it the list cannot show the new object until the server answers. Write comments in it (once: a new object has the same value whatever arguments it is read with): comments: [] for none yet, or its items (object literals, or xs.map((x) => ({ ... }))). (Other lists of the same type show it only where it has every field their items read.)",
        "23:139 TACTIQL1129: The value addTodo() inserts into query.todos({ limit: 14 }) has no "comments.author", which insertListErrors_Body_comment (insertListErrors.tsx:4) reads on the comments of each item of that list: without it the list cannot show the new object until the server answers. Write author in it. (Other lists of the same type show it only where it has every field their items read.)",
        "26:103 TACTIQL1129: The value addTodo() inserts into query.search({ text: 'missing' }) has no "name", which insertListErrors_MissingHit_hit (insertListErrors.tsx:8) reads on each User of that list: without it the list cannot show the new object until the server answers. Write name in it. (Other lists of the same type show it only where it has every field their items read.)",
        "27:149 TACTIQL1129: author: viewer in the value addTodo() inserts into query.todos({ limit: 14 }) is query data without "name", which insertListErrors_Body_comment (insertListErrors.tsx:4) reads on the comments.author of each item of that list: without it the list cannot show the new object until the server answers. Read viewer.name where viewer comes from (so its query fetches it), or write author as an object literal: { id: viewer.id, name: viewer.name }.",
      ]
    `);
    const [first] = diagnostics.filter((diagnostic) => diagnostic.message.includes('has no "comments"'));
    expect(first!.related).toEqual([expect.objectContaining({ line: 19, message: 'comments is read here' })]);
    expect(first!.help).toContain('labels: []');
  });

  it('checks a field of a union or interface in an inserted value against the member it is, and gives the list the shape of each member', () => {
    const { code, diagnostics } = transform('inserts/Related.tsx', values);
    expect(diagnostics).toEqual([]);
    // The shape of the list's items gives a field of an interface or union per member: the row is complete or
    // not by what the query selects on its own member, also where the list is still empty.
    const nullable = artifact(code!, 'RelatedQuery').nullable as Record<string, Record<string, unknown>>;
    const [items] = Object.keys(nullable).filter((path) => !path.includes('.'));
    expect(nullable[items!]).toEqual({
      __typename: 0,
      id: 0,
      links: 0,
      owner: {
        '|Team': { __typename: 0, id: 0, name: 0, size: 0 },
        '|User': { __typename: 0, id: 0, name: 0, email: 0 },
      },
      related: { '|Todo': { __typename: 0, id: 0, text: 0 }, '|User': { __typename: 0, id: 0, name: 0 } },
    });
    // A list of a union under the row by path; a link of one per member too, for a patch that writes it where a row has null.
    expect(
      Object.keys(nullable)
        .filter((path) => path !== items)
        .sort(),
    ).toEqual([`${items}.links|Todo`, `${items}.links|User`, `${items}.owner`, `${items}.related`]);
    expect(nullable[`${items}.related`]).toEqual(nullable[items!]!.related);
    // A list whose items may be null has the shape of its items too.
    expect(Object.values(artifact(code!, 'Related_MaybeQuery').nullable as object)).toEqual([
      { __typename: 0, id: 0, text: 0 },
    ]);
  });

  it('reports an inserted value whose field of a union or interface lacks what the list reads on its member, naming the member', () => {
    const diagnostics = transform('executors/insertUnionErrors.tsx', values).diagnostics;
    expect(
      diagnostics.map(
        (diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code}: ${diagnostic.message}`,
      ),
    ).toMatchInlineSnapshot(`
      [
        "20:106 TACTIQL1129: related: viewer in the value addTodo() inserts into query.todos({ limit: 41 }) is query data without "name", which insertUnionErrors_InsertUnionErrorsQuery (insertUnionErrors.tsx:15) reads on the related of each item of that list when it is a User: without it the list cannot show the new object until the server answers. Read viewer.name where viewer comes from (so its query fetches it), or write related as an object literal: { __typename: 'User', id: viewer.id, name: viewer.name }.",
        "22:103 TACTIQL1129: related: hit in the value addTodo() inserts into query.todos({ limit: 41 }) is query data without "name", which insertUnionErrors_InsertUnionErrorsQuery (insertUnionErrors.tsx:15) reads on the related of each item of that list when it is a User: without it the list cannot show the new object until the server answers. Read it where hit comes from, hit.__typename === 'User' ? hit.name : null (so its query fetches it).",
        "24:136 TACTIQL1129: related: viewer in the value addTodo() inserts into query.todos({ limit: 42 }) is query data without "name", which insertUnionErrors_InsertUnionErrorsQuery (insertUnionErrors.tsx:16) reads on the related.related of each item of that list when it is a User: without it the list cannot show the new object until the server answers. Read viewer.name where viewer comes from (so its query fetches it), or write related as an object literal: { __typename: 'User', id: viewer.id, name: viewer.name }.",
        "25:176 TACTIQL1129: The value addTodo() inserts into query.todos({ limit: 42 }) has no "related.related.name", which insertUnionErrors_InsertUnionErrorsQuery (insertUnionErrors.tsx:16) reads on the related.related of each item of that list when it is a User: without it the list cannot show the new object until the server answers. Write name in it. (Other lists of the same type show it only where it has every field their items read.)",
        "27:168 TACTIQL1129: The value addTodo() inserts into query.todos({ limit: 43 }) has no "links.name", which insertUnionErrors_InsertUnionErrorsQuery (insertUnionErrors.tsx:17) reads on the links of each item of that list when it is a User: without it the list cannot show the new object until the server answers. Write name in it. (Other lists of the same type show it only where it has every field their items read.)",
        "29:102 TACTIQL1129: owner: me in the value addTodo() inserts into query.todos({ limit: 44 }) is query data without "email", which insertUnionErrors_InsertUnionErrorsQuery (insertUnionErrors.tsx:18) reads on the owner of each item of that list when it is a User: without it the list cannot show the new object until the server answers. Read it where me comes from, me.__typename === 'User' ? me.email : null (so its query fetches it).",
        "30:124 TACTIQL1129: The value addTodo() inserts into query.todos({ limit: 44 }) has no "owner.email", which insertUnionErrors_InsertUnionErrorsQuery (insertUnionErrors.tsx:18) reads on the owner of each item of that list when it is a User: without it the list cannot show the new object until the server answers. Write email in it, or email: null. (Other lists of the same type show it only where it has every field their items read.)",
        "31:124 TACTIQL1129: The value addTodo() inserts into query.todos({ limit: 44 }) has no "owner.name", which insertUnionErrors_InsertUnionErrorsQuery (insertUnionErrors.tsx:18) reads on the owner of each item of that list when it is a Team: without it the list cannot show the new object until the server answers. Write name in it. (Other lists of the same type show it only where it has every field their items read.)",
        "39:84 TACTIQL1129: The value addTodo() inserts into hits has no "name", which insertUnionErrors_SearchFeedErrors_hitsPagesQuery (insertUnionErrors.tsx:40) reads on each User of that list: without it the list cannot show the new object until the server answers. Write name in it. (Other lists of the same type show it only where it has every field their items read.)",
      ]
    `);
    expect(diagnostics.map((diagnostic) => diagnostic.related?.[0]?.message)).toMatchInlineSnapshot(`
      [
        "name is read here",
        "name is read here",
        "name is read here",
        "name is read here",
        "name is read here",
        "email is read here",
        "email is read here",
        "name is read here",
        "name is read here",
      ]
    `);
    // Each advice taken: the field read where the data comes from, or the object written as a literal.
    expect(transform('inserts/RelatedAdvice.tsx', values).diagnostics).toEqual([]);
  });

  it("takes an optimistic value and a typed patch that write a link of a union or interface, with the query's shape there per member", async () => {
    const { code, diagnostics } = transform('patches/RelatedPatch.tsx', values);
    expect(diagnostics).toEqual([]);
    // Each object names its member; the runtime finds it by that member's key fields.
    expect(artifact(code!, 'RelatedPatch_relate_updateTodoMutation').optimistic).toEqual({
      keys: { Todo: ['id'] },
      fields: { related: { keys: { User: ['id'] } }, owner: { keys: { Team: ['id'] } } },
    });
    expect(artifact(code!, 'RelatedPatch_typed_clearCompletedMutation').optimistic).toEqual({
      keys: {},
      typed: { Todo: { keys: { Todo: ['id'] }, fields: { related: { keys: { Todo: ['id'] } } } } },
    });
    // Where the todo holds null, the object written shows when it has what the query selects on its member.
    const nullable = artifact(code!, 'RelatedPatchQuery').nullable as Record<string, unknown>;
    expect(
      Object.fromEntries(Object.entries(nullable).map(([path, shape]) => [path.replace(/_\w+/, ''), shape])),
    ).toEqual({
      'todo.owner': {
        '|Team': { __typename: 0, id: 0, name: 0, size: 0 },
        '|User': { __typename: 0, id: 0, name: 0, email: 0 },
      },
      'todo.related': { '|Todo': { __typename: 0, id: 0, text: 0 }, '|User': { __typename: 0, id: 0, name: 0 } },
    });
  });

  it('inserts into and removes from a feed whose pages are a list of a union, checking the value against its member', () => {
    const { code, diagnostics } = transform('inserts/SearchFeed.tsx', values);
    expect(diagnostics).toEqual([]);
    expect(code).toContain('into: { feed: hits, type: "SearchResult" }');
    expect(code).toContain('from: { feed: hits, type: "SearchResult" }');
  });

  it('takes a typed patch made with map, filter(...).map or flatMap, and reports one it cannot see the objects of', () => {
    const { code, diagnostics } = transform('patches/Bulk.tsx', values);
    expect(diagnostics).toEqual([]);
    // Each callback's literal is the shape of every object its list has; an empty list patches nothing.
    const typed = ['', '2', '3', '4', '5'].map((at) => artifact(code!, `Bulk_clearCompletedMutation${at}`).optimistic);
    expect(typed.map((shape) => JSON.stringify(shape))).toEqual([
      ...Array<string>(3).fill('{"keys":{},"typed":{"Todo":{"keys":{"Todo":["id"]}}}}'),
      '{"keys":{},"typed":{}}',
      '{"keys":{},"typed":{"Todo":{"keys":{"Todo":["id"]}}}}',
    ]);
    const errors = transform('patches/BulkErrors.tsx', values).diagnostics;
    expect(
      errors.map((diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code}: ${diagnostic.message}`),
    ).toMatchInlineSnapshot(`
      [
        "8:49 TACTIQL1125: clearCompleted() returns Int!, not an object, so its optimistic value names the objects it changes: write each as an object literal, like { __typename: 'Todo', id: todo.id, done: true }, or a list of them made with todos.map((todo) => ({ __typename: 'Todo', id: todo.id, done: true })), not "todos.map(done)", so the compiler sees which type each is and which fields it writes.",
        "9:69 TACTIQL1125: clearCompleted() returns Int!, so its optimistic value cannot be shaped like the result: write which object it changes, with its type, its key fields and the fields to show, like { __typename: 'Todo', id: todo.id, done: true }.",
      ]
    `);
    expect(errors.map((diagnostic) => diagnostic.help?.split('\n')[0])).toMatchInlineSnapshot(`
      [
        "Write each object as a literal, or map a list to one:",
        "Name the object with __typename and its key fields:",
      ]
    `);
  });

  it('names an argument the list reads as the reader wrote it, a value every query computes included (not its variable)', () => {
    const [diagnostic, ...others] = transform('inserts/AmbientInsert.tsx', values).diagnostics;
    expect(others).toEqual([]);
    expect(diagnostic!.code).toBe('TACTIQL1129');
    expect(diagnostic!.message).toContain('Read me.avatar({ size: AVATAR }) where me comes from');
    expect(diagnostic!.message).toContain('{ id: me.id, avatar: me.avatar({ size: AVATAR }) }');
    expect(`${diagnostic!.message}\n${diagnostic!.help}`).not.toContain('ambient_');
  });

  it("with refetch: false, leaves an insert's list alone where the result has an object to take the row's place, and warns where it has none (TACTIQL1360)", () => {
    const { operations, diagnostics } = transform('inserts/Promised.tsx', values);
    expect(diagnostics.map((diagnostic) => `${diagnostic.code} ${diagnostic.severity} ${diagnostic.line}`)).toEqual([
      'TACTIQL1360 warning 11',
      'TACTIQL1360 warning 12',
    ]);
    expect(diagnostics[0]!.message).toBe(
      "addTodos() inserts into query.todos({ limit: 1360 }) with refetch: false, but addTodos returns [Todo!]!, no Todo to take the row's place: " +
        'the row would stay as the value wrote it, so the list is asked again once the mutation succeeds, whatever refetch says. ' +
        'Call a mutation that returns the new Todo (addTodo), or leave refetch: false out.',
    );
    expect(diagnostics[1]!.message).toContain('but deleteTodo returns Boolean!, no Todo');
    // Quiet where the result has the object: the row stays at insert.at, as tactiql print says.
    const quiet = (name: string) =>
      operations.find((operation) => operation.name === name)!.insertsInto?.map((target) => target.quiet);
    expect([quiet('Promised_kept_addTodoMutation'), quiet('Promised_wrapped_saveTodoMutation')]).toEqual([
      ['you said refetch: false; the row is at the start until the list is next asked'],
      ['you said refetch: false; the row is at the end until the list is next asked'],
    ]);
  });

  it(
    'selects what an inserted value writes on the object that takes its place, and asks the list where the value writes a field with arguments (TACTIQL1360)',
    async () => {
      // mutationResults: 'own' (the default): the result selects only what the code reads of it, and what the value writes.
      const ownValues = await Compiler.create(resolveConfig({ root: small, schema: 'schema.graphql', backend }));
      try {
        const { operations, diagnostics } = ownValues.transform(join(small, 'src', 'inserts/Selected.tsx'))!;
        const printed = (name: string) => operations.find((operation) => operation.name === name)!.annotated;
        expect(printed('Selected_added_addTodoMutation')).toMatchInlineSnapshot(`
        "mutation Selected_added_addTodoMutation($text: String!) {
          addTodo(text: $text) {
            __typename
            author {  # selected for the inserted value
              __typename
              id  # selected for the inserted value
            }
            done  # selected for the inserted value
            id  # selected for the inserted value
            text  # selected for the inserted value
          }
        }
        "
      `);
        expect(printed('Selected_saved_saveTodoMutation')).toMatchInlineSnapshot(`
        "mutation Selected_saved_saveTodoMutation($text: String) {
          saveTodo(input: {id: "n", text: $text}) {
            __typename
            todo {  # selected for the inserted value
              __typename
              author {  # selected for the inserted value
                __typename
                id  # selected for the inserted value
                name  # selected for the inserted value
              }
              done  # selected for the inserted value
              id  # selected for the inserted value
              text  # selected for the inserted value
            }
          }
        }
        "
      `);
        expect(diagnostics.map((diagnostic) => `${diagnostic.code} ${diagnostic.severity} ${diagnostic.line}`)).toEqual(
          ['TACTIQL1360 warning 12'],
        );
        expect(diagnostics[0]!.message).toMatchInlineSnapshot(
          `"addTodo() inserts into query.todos({ limit: 1371 }) with refetch: false, but the value writes Todo.note, which takes arguments: addTodo cannot return it for the row, which would keep the value's, so the list is asked again once the mutation succeeds, whatever refetch says. Leave refetch: false out, or leave note out of the value (the row shows the server's once the list is next asked)."`,
        );
        const quiet = (name: string) =>
          operations.find((operation) => operation.name === name)!.insertsInto?.map((target) => target.quiet);
        expect([
          quiet('Selected_added_addTodoMutation'),
          quiet('Selected_saved_saveTodoMutation'),
          quiet('Selected_noted_addTodoMutation'),
        ]).toEqual([
          ['you said refetch: false; the row is at the start until the list is next asked'],
          ['you said refetch: false; the row is at the end until the list is next asked'],
          [undefined],
        ]);
      } finally {
        ownValues.close();
      }
    },
    COLD_START,
  );

  it('puts each event of a subscription with insert into the list: the subscription selects what the rows read, and nothing is asked', () => {
    const { code, operations, diagnostics } = transform('inserts/Events.tsx', values);
    expect(diagnostics).toEqual([]);
    const linked = (name: string) => operations.find((operation) => operation.name === name)!;
    // The rows' reads, a field with arguments as they read it; under the payload's todo for a payload.
    const added = linked('Events_todoAddedSubscription');
    expect(added.document).toContain('note_a6c47aec: note(locale: "en")');
    expect(added.annotated).toContain('name  # selected for query.todos({ limit: 1361 })');
    expect(linked('Events_todoSavedSubscription').annotated).toMatch(
      /todoSaved \{\n\s+__typename\n\s+todo \{  # selected for query\.todos\(\{ limit: 1361 \}\)/,
    );
    expect(added.insertsInto).toEqual([
      {
        list: 'Query.todos',
        type: 'Todo',
        key: 'todos_dee03ee7',
        quiet: "an event's row: it is at the end until the list is next asked",
      },
    ]);
    // Nothing is asked: what an event cannot bring of what other queries read stays as it was, and print says what and how to ask.
    // Of this fixture: comments(first:) and note({ locale }) with a variable, links (objects with keys), avatar(size:), owner.size and owner.email on Named's members.
    expect(eventLines('todoAdded', added)).toEqual([
      "# each todoAdded event inserts into Query.todos at its end: asked again: nothing (an event's row: it is at the end until the list is next asked)",
      '# a todoAdded event cannot bring what queries read of: Todo.comments, Todo.links, Todo.note, Todo.related, User.avatar, what queries read on the members of Named (Team, User); ' +
        "a screen that shows it keeps the former value where an event changes it (development warns where an event moves a link): refetch: ['Todo', 'User', 'Team'] asks the queries that hold one",
    ]);
    expect(eventLines('todoDeleted', linked('Events_todoDeletedSubscription'))).toEqual([
      '# each todoDeleted event removes the Todo it names from every list on screen: asked again: nothing',
    ]);
    // `into` becomes what the runtime finds the list by, as for a mutation's insert.
    expect(code).toContain(
      'subscription($tactiql_Events_todoAddedSubscription, "todoAdded", undefined, { insert: { into: { parent: null, key: "todos_dee03ee7", type: "Todo", args: {"limit":1361} }, at: \'end\' } })',
    );
    expect(code).toContain("{ remove: 'Todo' }");
  });

  it("compiles connect(client).subscription with insert and remove as a component's subscription: the list as the runtime finds it, and what its rows read", () => {
    const { code, operations, diagnostics } = transform('inserts/ConnectEvents.tsx', values);
    expect(diagnostics).toEqual([]);
    expect(code).toContain(
      'connect(client).subscription($tactiql_ConnectEvents_listen_todoAddedSubscription, "todoAdded", undefined, ' +
        '{ insert: { into: { parent: null, key: "todos_02390586", type: "Todo", args: {"limit":1364} }, at: \'end\' } })',
    );
    expect(code).toContain(
      'connect(client).subscription($tactiql_ConnectEvents_forget_todoDeletedSubscription, "todoDeleted", undefined, { remove: \'Todo\' })',
    );
    const added = operations.find((operation) => operation.name === 'ConnectEvents_listen_todoAddedSubscription')!;
    expect(added.annotated).toContain('text  # selected for query.todos({ limit: 1364 })');
    expect(added.insertsInto).toEqual([
      {
        list: 'Query.todos',
        type: 'Todo',
        key: 'todos_02390586',
        quiet: "an event's row: it is at the end until the list is next asked",
      },
    ]);
    expect(
      operations.find((operation) => operation.name === 'ConnectEvents_forget_todoDeletedSubscription')!.removes,
    ).toEqual(['Todo']);
  });

  // The config's keys: an inserted row (an event's, a mutation's) is told from the list's rows by the key it sets.
  const withKeys = async (keys: Record<string, string[] | null>, names: readonly string[]) => {
    const keyed = await Compiler.create(
      resolveConfig({ root: small, schema: 'schema.graphql', backend, keys, mutationResults: 'shared' }),
    );
    try {
      return names.map((name) => keyed.transform(join(small, 'src', name))!);
    } finally {
      keyed.close();
    }
  };
  const entitiesOf = (code: string, name: string) =>
    artifact(code, name).entities as Record<string, { keys: string[] }>;

  it(
    "finds an inserted or removed row by the key the config sets for its type (keys: { Todo: ['text'] })",
    async () => {
      const [own, events] = await withKeys({ Todo: ['text'] }, ['inserts/EventKeys.tsx', 'inserts/Events.tsx']);
      expect(own!.diagnostics).toEqual([]);
      // The event's object, the payload's todo a remove takes out, and the mutation's value: by text.
      expect(entitiesOf(own!.code!, 'EventKeys_todoAddedSubscription').Todo!.keys).toEqual(['text']);
      expect(entitiesOf(own!.code!, 'EventKeys_todoSavedSubscription').Todo!.keys).toEqual(['text']);
      expect(entitiesOf(own!.code!, 'EventKeys_add_addTodoMutation').Todo!.keys).toEqual(['text']);
      expect(
        own!.operations.find((operation) => operation.name === 'EventKeys_todoAddedSubscription')!.document,
      ).toContain('\n    text\n  }');
      // remove: 'Todo' takes each event as a Todo's key: a text now, and todoDeleted's events are IDs.
      expect(
        events!.diagnostics.map(
          (diagnostic) => `${diagnostic.code}[${diagnostic.recipe}] ${diagnostic.line}: ${diagnostic.message}`,
        ),
      ).toEqual([
        "TACTIQL1362[event-remove] 17: remove: 'Todo' takes each event as the ID of the Todo to remove, a String as its text is, but each todoDeleted() event is ID!. " +
          "Subscribe to a field that returns the Todo's text.",
      ]);
    },
    COLD_START,
  );

  it(
    "inserts and removes no row of a type the config gives no key (keys: { Todo: null }): TACTIQL1362 for events, TACTIQL1129 for a mutation's value",
    async () => {
      const [none, events] = await withKeys({ Todo: null }, ['inserts/EventKeys.tsx', 'inserts/Events.tsx']);
      const found = (result: typeof none) =>
        result!.diagnostics.map((diagnostic) => `${diagnostic.code}[${diagnostic.recipe}] ${diagnostic.line}`);
      expect(found(none)).toEqual([
        'TACTIQL1362[event-key] 9',
        'TACTIQL1362[event-remove] 11',
        'TACTIQL1129[keyless] 12',
      ]);
      for (const diagnostic of none!.diagnostics)
        expect(diagnostic.message).toContain('the config says Todo has no key (keys: { Todo: null })');
      expect(none!.diagnostics[0]!.message).toContain(
        "Leave insert out and refetch the list on each event (refetch: ['Todo']), or give Todo key fields.",
      );
      expect(found(events)).toEqual([
        'TACTIQL1362[event-key] 13',
        'TACTIQL1362[event-key] 15',
        'TACTIQL1362[event-remove] 17',
      ]);
      expect(events!.diagnostics[2]!.message).toBe(
        "remove: 'Todo' takes each event of todoDeleted() as the ID of the Todo to remove: the config says Todo has no key (keys: { Todo: null }). " +
          "Refetch the lists on each event (refetch: ['Todo']), or give Todo key fields in keys.",
      );
    },
    COLD_START,
  );

  it('refuses a row read the events cannot be asked with (TACTIQL1361), and an insert or remove the events have no object for (TACTIQL1362)', () => {
    const { diagnostics } = transform('inserts/EventErrors.tsx', values);
    expect(
      diagnostics.map(
        (diagnostic) => `${diagnostic.code}[${diagnostic.recipe}] ${diagnostic.severity} ${diagnostic.line}`,
      ),
    ).toEqual([
      'TACTIQL1362[event-type] error 16',
      'TACTIQL1362[event-remove] error 17',
      'TACTIQL1362[event-remove] error 18',
      'TACTIQL1361[constant] error 8',
    ]);
    expect(diagnostics[3]!.message).toBe(
      'Each todoAdded() event goes into query.todos({ limit: 1362 }), whose items EventErrors_LocalizedQuery (EventErrors.tsx:9) reads with a value of ' +
        "its own query: note({ locale }). The subscription cannot ask for the event's note with that value, so the row would show without it. " +
        "Read note with literals or constants (the same in every query), or leave insert out and refetch the list on each event: refetch: ['Todo'].",
    );
    expect(diagnostics[0]!.message).toContain('Each tick() event is Int!, with no Todo in it');
  });

  it('takes patch beside any mutation, checked like a typed patch, and the root by its type', () => {
    const { code, diagnostics } = transform('patches/PatchOption.tsx', values);
    expect(diagnostics).toEqual([]);
    const patch = (name: string) => JSON.stringify(artifact(code!, name).patch);
    // An object, with optimistic beside it (the optimistic value keeps its own shape), with insert and with remove.
    expect(patch('PatchOption_updateTodoMutation')).toBe('{"keys":{},"typed":{"Todo":{"keys":{"Todo":["id"]}}}}');
    expect(patch('PatchOption_updateTodoMutation2')).toBe(
      '{"keys":{},"typed":{"Todo":{"keys":{"Todo":["id"]}},"Query":{"keys":{"Query":[]}}}}',
    );
    expect(artifact(code!, 'PatchOption_updateTodoMutation2').optimistic).toEqual({ keys: { Todo: ['id'] } });
    expect(patch('PatchOption_addTodoMutation')).toBe('{"keys":{},"typed":{"Query":{"keys":{"Query":[]}}}}');
    // A list, a payload wrapper and a scalar.
    expect(patch('PatchOption_addTodosMutation')).toBe('{"keys":{},"typed":{"Query":{"keys":{"Query":[]}}}}');
    expect(patch('PatchOption_saveTodoMutation')).toBe('{"keys":{},"typed":{"User":{"keys":{"User":["id"]}}}}');
    expect(patch('PatchOption_deleteTodoMutation')).toBe('{"keys":{},"typed":{"Query":{"keys":{"Query":[]}}}}');
    expect(patch('PatchOption_clearCompletedMutation')).toBe('{"keys":{},"typed":{"Todo":{"keys":{"Todo":["id"]}}}}');
    // Nothing is selected for a patch: a scalar mutation's document is its field alone.
    expect(operation('patches/PatchOption.tsx', 'PatchOption_clearCompletedMutation', values).document).toBe(
      'mutation PatchOption_clearCompletedMutation {\n  clearCompleted\n}\n',
    );
    const errors = transform('patches/PatchErrors.tsx', values).diagnostics;
    expect(
      errors.map((diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code}: ${diagnostic.message}`),
    ).toMatchInlineSnapshot(`
      [
        "8:105 TACTIQL1125: clearCompleted() returns Int!, so its optimistic value and patch are the same thing: a typed patch of the objects it changes. Keep patch (it says what it is next to any mutation) and move the objects of optimistic into it: { patch: [{ __typename: 'Todo', id: todo.id, done: true }, ...] }.",
        "9:45 TACTIQL1070: Write the patch as an object literal in the call, { patch: { __typename: 'Todo', id: todo.id, done: true } }, not as a variable: the compiler checks every object and field written in it, so it has to see them.",
        "10:52 TACTIQL1125: The patch of addTodo() names each object it changes by its type: write which object it changes, with its type, its key fields and the fields to show, like { __typename: 'Todo', id: todo.id, done: true }.",
        "11:52 TACTIQL1071: The Todo in the patch of addTodo() has no id: objects on screen are found by their key fields, so without it the value changes nothing; write id in it. An object that is being created has no id yet: show it with insert: { into, value } next to optimistic.",
        "12:75 TACTIQL1073: "todos" takes arguments, so its value depends on them and cannot be patched. Leave it out: the queries that read it are asked again when the mutation returns.",
        "13:75 TACTIQL1075: Query.viewer is an object: write a patch of the User itself, { __typename: 'User', id: …, ... }, or insert into the list (insert: { into, value }); the root takes fields whose values are not objects.",
        "14:87 TACTIQL1073: "note" takes arguments, so its value depends on them and cannot be patched. Leave it out: the queries that read it are asked again when the mutation returns.",
      ]
    `);
    expect(errors.map((diagnostic) => diagnostic.help?.split('\n')[0])).toMatchInlineSnapshot(`
      [
        "Keep patch, with every object in it:",
        "Write the literal in the call instead of a variable:",
        "Name the object with __typename and its key fields:",
        "Write the id of the object that changes:",
        "Leave the field out:",
        "Patch the object by its own type and key fields:",
        "Leave the field out:",
      ]
    `);
  });

  it('reads the refetch a mutation call gives, for what print says is asked again after it (QA #19)', () => {
    const { operations, diagnostics } = transform('patches/PatchRefetch.tsx', values);
    expect(diagnostics).toEqual([]);
    expect(
      operations.filter((operation) => operation.kind === 'mutation').map((operation) => operation.refetch),
    ).toEqual([
      { kind: 'false' },
      { kind: 'types', types: [] },
      { kind: 'types', types: ['Todo'] },
      { kind: 'unknown', text: 'refetch' },
      { kind: 'false' },
      { kind: 'types', types: ['Todo'] },
      { kind: 'unknown', text: 'GROWING' },
    ]);
  });

  it("counts the fields of a patch's nested objects with key fields as theirs, as deep as they go (QA #18)", () => {
    const { operations, diagnostics } = transform('patches/NestedPatch.tsx', values);
    expect(diagnostics).toEqual([]);
    expect(operations.filter((operation) => operation.kind === 'mutation').map((operation) => operation.patch)).toEqual(
      [
        { Todo: ['author'], User: ['name'] },
        { Todo: ['related', 'author'], User: ['name'] },
        { Todo: ['done', 'author'], User: ['email'] },
      ],
    );
  });

  it('takes optimistic and patch on a scalar mutation where one of them is nothing, or may be (QA #20)', () => {
    const { operations, diagnostics } = transform('patches/PatchUndefined.tsx', values);
    // Both from variables: each is a variable the compiler cannot see, not both given.
    expect(diagnostics.map((diagnostic) => `${diagnostic.line} ${diagnostic.code} ${diagnostic.recipe}`)).toEqual([
      '20 TACTIQL1125 literal',
      '20 TACTIQL1125 literal',
    ]);
    expect(diagnostics.map((diagnostic) => diagnostic.message.slice(diagnostic.message.lastIndexOf('not "')))).toEqual([
      'not "first", so the compiler sees which type each is and which fields it writes.',
      'not "second", so the compiler sees which type each is and which fields it writes.',
    ]);
    const mutations = operations.filter((operation) => operation.kind === 'mutation');
    expect(mutations.map((operation) => operation.patch)).toEqual([
      { Query: ['openCount'] },
      { Query: ['openCount'] },
      undefined,
      undefined,
    ]);
  });

  it('reads a patch written after a spread of the options, and refuses a spread that may replace it (QA #24)', () => {
    const { operations, diagnostics } = transform('patches/PatchSpread.tsx', values);
    expect(diagnostics.map((diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code}`)).toEqual([
      '23:90 TACTIQL1070',
      '25:102 TACTIQL1070',
    ]);
    expect(diagnostics[0]!.message).toContain('"options" may hold a patch, which would replace the one written here');
    expect(diagnostics[1]!.message).toContain('"more" may hold a patch, which would replace the one written here');
    expect(diagnostics[1]!.message).toContain('or write it in the call after the spread, where it wins');
    // The patch after one spread, after two, after a known object, and a known object's own: read.
    const patches = operations.filter((operation) => operation.kind === 'mutation').map((operation) => operation.patch);
    expect(patches).toEqual([
      { Query: ['openCount'] },
      { Query: ['openCount'] },
      { Query: ['openCount'] },
      { Query: ['openCount'] },
      undefined,
      undefined,
    ]);
  });

  it('takes optimistic and inserted values written as conditions, each arm checked alone', () => {
    const { code, diagnostics } = transform('choices/Choices.tsx', values);
    expect(diagnostics).toEqual([]);
    // Both arms are selected: done from one, text from the other; a nested arm's object has its keys.
    expect(operation('choices/Choices.tsx', 'Choices_updateTodoMutation', values).document).toContain('text');
    expect(artifact(code!, 'Choices_updateTodoMutation4').optimistic).toEqual({
      keys: { Todo: ['id'] },
      fields: { author: { keys: { User: ['id'] } } },
    });
    expect(artifact(code!, 'Choices_clearCompletedMutation2').optimistic).toEqual({
      keys: {},
      typed: { Todo: { keys: { Todo: ['id'] } } },
    });
    // A nested object in an arm of an inserted value gets its type written in.
    expect(code).toContain(`author: quick ? { __typename: "User", id: 'u9', name: 'Ann' } : viewer`);
    const errors = transform('choices/ChoiceErrors.tsx', values).diagnostics;
    expect(
      errors.map((diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code}: ${diagnostic.message}`),
    ).toMatchInlineSnapshot(`
      [
        "14:94 TACTIQL1071: The Todo in the optimistic value of updateTodo() has no id: objects on screen are found by their key fields, so without it the value changes nothing; write id in it. An object that is being created has no id yet: show it with insert: { into, value } next to optimistic.",
        "15:56 TACTIQL1070: Write the optimistic value of updateTodo() as an object literal with the fields to show, like { id: todo.id, done: true } (or a condition between literals, c ? { ... } : null), not "patch": the compiler selects every field written in it, so it has to see them.",
        "16:110 TACTIQL1125: clearCompleted() returns Int!, so its optimistic value cannot be shaped like the result: write which object it changes, with its type, its key fields and the fields to show, like { __typename: 'Todo', id: todo.id, done: true }.",
        "21:93 TACTIQL1129: An item of a list in the value addTodo() inserts cannot be nothing ("(body ? { id: temporaryId(), body, author: { id: 'u1', name: 'Al' } } : null)" may be null, undefined or false): the list would hold it. Write the items it has, like xs.filter((x) => x.ready).map((x) => ({ ... })).",
        "17:153 TACTIQL1129: The value addTodo() inserts into query.todos({ limit: 16 }) has no "author", which ChoiceErrors_Row_todo (ChoiceErrors.tsx:4) reads on each Todo of that list: without it the list cannot show the new object until the server answers. Write author in it, or author: null. (Other lists of the same type show it only where it has every field their items read.)",
      ]
    `);
    expect(errors.map((diagnostic) => diagnostic.help?.split('\n')[0])).toMatchInlineSnapshot(`
      [
        "Write the id of the object that changes:",
        "Write the value as a literal, or a condition between literals:",
        "Name the object with __typename and its key fields:",
        "Leave out the items that are not there, before the map:",
        "Write every field the list's items read: null or [] for what the new object has none of yet:",
      ]
    `);
  });

  it('reports payload wrappers, typed patches, remove and insert it cannot read', () => {
    expect(
      transform('executors/listErrors.tsx').diagnostics.map(
        (diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code}: ${diagnostic.message}`,
      ),
    ).toMatchInlineSnapshot(`
        [
          "10:68 TACTIQL1071: SaveTodoPayload in saveTodo() has no key fields, so nothing finds it on screen and its own fields ("clientMutationId") cannot be shown: it only leads to the objects inside it that have them. Leave it out, and write the objects with an id, like { issue: { id: issue.id, status: 'DONE' } }.",
          "11:57 TACTIQL1125: deleteTodo() returns Boolean!, so its optimistic value cannot be shaped like the result: write which object it changes, with its type, its key fields and the fields to show, like { __typename: 'Todo', id: todo.id, done: true }.",
          "12:57 TACTIQL1125: deleteTodo() returns Boolean!, so its optimistic value cannot be shaped like the result: write which object it changes, with its type, its key fields and the fields to show, like { __typename: 'Todo', id: todo.id, done: true } ("TodoInput" is not an object type of the schema).",
          "13:53 TACTIQL1126: Cannot tell which object "{ id: props.id }" removed by deleteTodo() is: pass an object read from query data, or write its type and key fields, { __typename: 'Comment', id: comment.id }.",
          "14:53 TACTIQL1126: The Todo removed by deleteTodo() has no id: lists on screen find it by its key fields. Write { __typename: 'Todo', id: ... }, or pass the object read from query data.",
          "15:53 TACTIQL1126: SaveTodoPayload has no key fields (the keyFields config, \`id\` by default), so nothing finds it in the lists on screen: deleteTodo() cannot remove it while it runs. Leave remove out; the lists refresh when the mutation returns.",
          "16:55 TACTIQL1127: "todos.filter((todo) => !todo.done)" is not a list the compiler can find on screen, so addTodo() cannot insert into it: it is not read from query data where it is named, and no definition returns it as it is (a list made in the code, like feed.pages.flatMap(...), a filtered or sorted copy, or a fallback such as ?? [] written here, is in no query). Name the list where it is read from query data: a field of an object with key fields (into: todo.comments({ first: 20 })), of the query root (into: query.todos({ limit: 10 })), what startPages() returned (into: feed), or a list a definition returns, as startQuery(), api.live() or a member of what they return hand it out (into: timeline, where timeline = startQuery(timelineQuery, id); into: data.messages; into: current.data.value).",
          "17:39 TACTIQL1127: Write the insert option of addTodo() as an object literal in the call, { into: todo.comments({ first: 20 }), value: { ... } }, not "insert": the compiler resolves the list it names when it compiles the call.",
          "18:37 TACTIQL1070: Write the options of addTodo() as an object literal in the call, like { insert: { into: query.todos(), value: { id: temporaryId(), text } } }, not "props.options": its type allows an insert, and the compiler has to see that: it resolves the list insert.into names.",
          "19:39 TACTIQL1070: "props.options" may hold an insert, which would be hidden when the options of addTodo() are spread: the compiler reads it in the call (it resolves the list insert.into names). Spread only options without one (a type without an "insert" property, like { context }), or write it in the call after the spread, where it wins: { ...rest, insert: { into: query.todos(), value: { id: temporaryId(), text } } }.",
          "20:90 TACTIQL1129: The value addTodo() inserts has no id: write id: temporaryId() for an object the server has not made yet (temporaryId() from the runtime makes one that cannot collide).",
          "21:111 TACTIQL1129: Todo has no field "isDone" (the nearest is "done"), so the value addTodo() inserts cannot have one.",
          "23:91 TACTIQL1129: The value addTodo() inserts is a SearchResult, which can be Todo or User: write which one it is, { __typename: 'Todo', ... }.",
          "22:90 TACTIQL1129: The value addTodo() inserts into query.todos({ limit: 10 }) has no "text", which ArgItem_todo (ArgItem.tsx:18) reads on each Todo of that list: without it the list cannot show the new object until the server answers. Write text in it. (Other lists of the same type show it only where it has every field their items read.)",
          "22:90 TACTIQL1129: The value addTodo() inserts into query.todos({ limit: 10 }) has no "author", which ArgItem_todo (ArgItem.tsx:19) reads on each Todo of that list: without it the list cannot show the new object until the server answers. Write author in it, or author: null. (Other lists of the same type show it only where it has every field their items read.)",
          "22:90 TACTIQL1129: The value addTodo() inserts into query.todos({ limit: 10 }) has no "done", which ArgItem_todo (ArgItem.tsx:20) reads on each Todo of that list: without it the list cannot show the new object until the server answers. Write done in it. (Other lists of the same type show it only where it has every field their items read.)",
        ]
      `);
  });
});
