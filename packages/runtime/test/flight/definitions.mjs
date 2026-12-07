// `defineQuery((query, limit: number) => query.todos({ limit }))` as the compiler emits it,
// read by `Status` (a fragment on the todo) and by `Count`.
export const todosOf = {
  artifact: {
    kind: 'query',
    name: 'queries_todosQuery',
    id: 'todos',
    document: 'query queries_todosQuery($limit: Int) { todos_1: todos(limit: $limit) { __typename id text author { __typename id name } } }',
    typenames: ['Todo', 'User'],
  },
  arity: 1,
  variables: (limit) => [{ limit }, limit],
  read: (data) => data.todos_1,
};
