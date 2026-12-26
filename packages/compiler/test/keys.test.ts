import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import { Compiler, resolveConfig } from '../src/index.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'app');
const file = (name: string) => join(root, 'src', name);

/**
 * A compiler's cold start: the backend's process, the project, and the analysis of every
 * module the first transform needs (a mutation selects what all the project's queries read).
 * Seconds alone, much longer while the rest of the suite runs in parallel: done once here,
 * under a limit that only catches a hang, so no test's time depends on how busy the machine is.
 */
// 12 s: user + sys CPU of this file alone, the backend's native process included, nearly all of
// it this cold start (10.6 to 11.4 s at load 14 to 19, Dec 21). Its threads run side by side, so a
// quiet machine takes less wall time (7 to 9 s then); a busy one takes up to all of it. With the
// machine's swap full the same run took 14 to 16 s of CPU and up to 139 s of wall.
const COLD_START = compileLimit(12);

describe('key fields and typenames', () => {
  let compiler: Compiler;
  beforeAll(async () => {
    compiler = await Compiler.create(
      resolveConfig({ root, schema: 'schema.graphql', backend: 'typescript', mutationResults: 'shared' }),
    );
    // A mutation's transform analyzes the queries of the whole project.
    compiler.transform(file('mutations.tsx'));
  }, COLD_START);
  afterAll(() => compiler.close());

  const operations = (name: string) => compiler.transform(file(name))!.operations;

  it('selects id on every selection set whose type has it, including fragments', () => {
    expect(operations('TodoList.tsx')[0]!.document).toMatchInlineSnapshot(`
      "query TodoListQuery {
        todos_334311d8: todos(limit: 20, status: OPEN) {
          __typename
          id
          ...TodoItem_todo
          ...TodoList_countDone_todos
        }
      }

      fragment TodoItem_Author_user on User {
        __typename
        id
        name
      }

      fragment TodoItem_todo on Todo {
        __typename
        author {
          __typename
          id
          ...TodoItem_Author_user
        }
        done
        id
        text
      }

      fragment TodoList_countDone_todos on Todo {
        __typename
        done
        id
      }
      "
    `);
  });

  it('adds id to inline fragments only when the enclosing type does not have it; a fragment that would only repeat its key is left out', () => {
    // describeNode reads node.id of a Comment: the Node's own `id` fetches it, and the artifact still lists Comment (typenames, reads).
    expect(
      operations('abstract.ts').find((operation) => operation.name === 'abstract_describeNodeQuery')!.typenames,
    ).toEqual(['Comment', 'Todo', 'User']);
    expect(
      operations('abstract.ts')
        .map((operation) => operation.document)
        .join('\n'),
    ).toMatchInlineSnapshot(`
      "query abstract_describeNodeQuery($id: ID!) {
        node_ddac779b: node(id: $id) {
          __typename
          id
          ... on Todo {
            __typename
            text
          }
          ... on User {
            __typename
            name
          }
        }
      }

      query abstract_searchLabelsQuery($text: String!) {
        search_1a8b33e9: search(text: $text) {
          __typename
          ... on Todo {
            __typename
            id
            text
          }
          ... on User {
            __typename
            id
            name
          }
        }
      }
      "
    `);
  });

  it('selects id unconditionally, even where the code reads it conditionally', () => {
    expect(operations('conditions.tsx')[0]!.document).toMatchInlineSnapshot(`
      "query conditions_ConditionalQuery($showAuthor: Boolean!, $not_details: Boolean!, $details: Boolean!) {
        todos_63f06fd0: todos(limit: 3) {
          __typename
          author @include(if: $showAuthor) {
            __typename
            id
            name
          }
          done @include(if: $not_details)
          id
          text
          ...TodoItem_todo @include(if: $details)
        }
      }

      fragment TodoItem_Author_user on User {
        __typename
        id
        name
      }

      fragment TodoItem_todo on Todo {
        __typename
        author {
          __typename
          id
          ...TodoItem_Author_user
        }
        done
        id
        text
      }
      "
    `);
  });

  it('declares no variable for a guard of a key field only, which the id it selects anyway leaves unused', () => {
    const {
      operations: [, deferred],
      diagnostics,
    } = compiler.transform(file('conditions.tsx'))!;
    expect(diagnostics).toEqual([]);
    expect(deferred!.variables).toEqual([]);
    expect(deferred!.document).toMatchInlineSnapshot(`
      "query conditions_DeferredQuery {
        viewer {
          __typename
          id
          name
        }
      }
      "
    `);
  });

  it('gives mutations an id to update a normalized cache with', () => {
    expect(
      operations('mutations.tsx')
        .map((operation) => operation.document)
        .join('\n'),
    ).toMatchInlineSnapshot(`
      "mutation mutations_onSubmit_addTodoMutation($text: String!, $first: Int) {
        addTodo(done: false, text: $text) {
          __typename
          comments_115ad97c: comments(first: $first) {
            __typename
            id
          }
          id
          tags
          ...TodoItem_todo
        }
      }

      fragment TodoItem_Author_user on User {
        __typename
        id
        name
      }

      fragment TodoItem_todo on Todo {
        __typename
        author {
          __typename
          id
          ...TodoItem_Author_user
        }
        done
        id
        text
      }

      mutation mutations_save_addTodoMutation($text: String!, $done: Boolean! = true) {
        addTodo(done: $done, text: $text) {
          __typename
          author {
            __typename
            id
          }
          done
          id
          tags
          text
        }
      }

      mutation mutations_rename_updateTodoMutation($id: ID!, $text: String) {
        updateTodo(input: {id: $id, text: $text}) {
          __typename
          author {
            __typename
            id
          }
          done
          id
          tags
          text
        }
      }

      mutation mutations_clear_clearCompletedMutation {
        clearCompleted
      }
      "
    `);
  });

  it('lists every object type a response can contain', () => {
    const typenames = Object.fromEntries(
      compiler.check().operations.map((operation) => [operation.name, operation.typenames]),
    );
    expect(typenames.TodoListQuery).toEqual(['Todo', 'User']);
    // `search` returns the SearchResult union: both members, whichever the code narrows to.
    expect(typenames.abstract_searchLabelsQuery).toEqual(['Todo', 'User']);
    expect(typenames.mutations_clear_clearCompletedMutation).toEqual([]);
  });
});
