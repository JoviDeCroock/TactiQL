// What a server component passes to a client component, as fetched data: an object, a
// list, a list of lists, a list of union members, null, and a value of a custom scalar an
// exchange of the app parses into a `Date`. Each is guarded data in development.
export const shapes = {
  artifact: {
    kind: 'query',
    name: 'queries_shapesQuery',
    id: 'shapes',
    document:
      'query queries_shapesQuery { todo { __typename id text } todos { __typename id text } grid { __typename id } search { __typename ... on Todo { id text } ... on User { id name } } missing { __typename id } due }',
    typenames: ['Todo', 'User'],
  },
  arity: 0,
  variables: () => [{}, undefined],
  read: (data) => data,
};

export const data = {
  todo: { __typename: 'Todo', id: 't1', text: 't1' },
  todos: [
    { __typename: 'Todo', id: 't1', text: 't1' },
    { __typename: 'Todo', id: 't2', text: 't2' },
  ],
  grid: [
    [{ __typename: 'Todo', id: 't1' }],
    [],
    [
      { __typename: 'Todo', id: 't2' },
      { __typename: 'Todo', id: 't3' },
    ],
  ],
  search: [
    { __typename: 'Todo', id: 't1', text: 't1' },
    { __typename: 'User', id: 'u1', name: 'Ada' },
  ],
  missing: null,
  due: '2025-03-26T17:00:00.000Z',
};
