// What a query with parts needs, installed above it as the compiler writes it (features.ts),
// and what runs `api.preload()`, which the compiler installs in each server module that calls it
// (they all import this one).
import { installApiCalls } from '@tactiql/runtime/api-calls';
import { installLater } from '@tactiql/runtime/later';

installLater();
installApiCalls();

// `defineQuery((query, limit: number) => query.todos({ limit }))` as the compiler emits it,
// read by `Status` (a fragment on the todo) and by `Count`.
export const todosOf = {
  artifact: {
    kind: 'query',
    name: 'queries_todosQuery',
    id: 'todos',
    document:
      'query queries_todosQuery($limit: Int) { todos_1: todos(limit: $limit) { __typename id text author { __typename id name } } }',
    typenames: ['Todo', 'User'],
  },
  arity: 1,
  variables: (limit) => [{ limit }, limit],
  read: (data) => data.todos_1,
};

// `defineQuery((query, id: string) => query.todo({ id }))` over a page whose comments come in a
// part (`@defer`, see test/later.ts): read by the server component page and by `LiveComments`.
export const todoPage = {
  artifact: {
    kind: 'query',
    id: 'todo-page',
    name: 'TodoPageQuery',
    document: `query TodoPageQuery($id: ID!) { viewer { __typename id name } todo(id: $id) { __typename id text ...Comments_todo @defer(label: "TodoPage_Comments") } }
    fragment Comments_todo on Todo { comments(first: 20) { __typename body id } id }`,
    parts: [{ label: 'TodoPage_Comments', fragment: 'Comments_todo', path: ['todo'] }],
  },
  arity: 1,
  variables: (id) => [{ id }, id],
  read: (data) => data,
};
