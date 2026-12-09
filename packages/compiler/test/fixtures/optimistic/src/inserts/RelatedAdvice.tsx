import { startMutation, startQuery, temporaryId } from '../graphql';

// insertUnionErrors.tsx with the advice of each error taken: the field read where the data comes
// from (through a check of the member where the data may be another), or the object written as a literal.
export function ReadAdvice() {
  const query = startQuery();
  const mutation = startMutation();
  const viewer = query.viewer;
  const me = query.me;
  const hit = query.search({ text: 'advice' })[0];
  return [
    viewer?.name,
    hit && (hit.__typename === 'User' ? hit.name : null),
    me?.name,
    me && (me.__typename === 'User' ? me.email : null),
    query.todos({ limit: 51 }).map((todo) => (todo.related?.__typename === 'User' ? todo.related.name : null)),
    query.todos({ limit: 52 }).map((todo) => (todo.related?.__typename === 'Todo' && todo.related.related?.__typename === 'User' ? todo.related.related.name : null)),
    query.todos({ limit: 53 }).map((todo) => [todo.owner?.name, todo.owner?.__typename === 'User' ? todo.owner.email : null]),
    () => viewer && mutation.addTodo({ text: 'a' }, { insert: { into: query.todos({ limit: 51 }), value: { id: temporaryId(), related: viewer } } }),
    () => hit && mutation.addTodo({ text: 'a' }, { insert: { into: query.todos({ limit: 51 }), value: { id: temporaryId(), related: hit } } }),
    () => viewer && mutation.addTodo({ text: 'a' }, { insert: { into: query.todos({ limit: 52 }), value: { id: temporaryId(), related: { __typename: 'Todo', id: temporaryId(), related: viewer } } } }),
    () => me && mutation.addTodo({ text: 'a' }, { insert: { into: query.todos({ limit: 53 }), value: { id: temporaryId(), owner: me } } }),
  ];
}

export function LiteralAdvice() {
  const query = startQuery();
  const mutation = startMutation();
  const viewer = query.viewer;
  return [
    viewer?.id,
    query.todos({ limit: 54 }).map((todo) => (todo.related?.__typename === 'User' ? todo.related.name : null)),
    query.todos({ limit: 55 }).map((todo) => todo.links.map((link) => (link.__typename === 'User' ? link.name : link.id))),
    query.todos({ limit: 56 }).map((todo) => [todo.owner?.name, todo.owner?.__typename === 'User' ? todo.owner.email : null]),
    () => viewer && mutation.addTodo({ text: 'a' }, { insert: { into: query.todos({ limit: 54 }), value: { id: temporaryId(), related: { __typename: 'User', id: viewer.id, name: viewer.name } } } }),
    () => mutation.addTodo({ text: 'a' }, { insert: { into: query.todos({ limit: 55 }), value: { id: temporaryId(), links: [{ __typename: 'Todo', id: temporaryId() }, { __typename: 'User', id: 'u1', name: 'Ann' }] } } }),
    () => mutation.addTodo({ text: 'a' }, { insert: { into: query.todos({ limit: 56 }), value: { id: temporaryId(), owner: { __typename: 'User', id: 'u1', name: 'Ann', email: null } } } }),
    () => mutation.addTodo({ text: 'a' }, { insert: { into: query.todos({ limit: 56 }), value: { id: temporaryId(), owner: { __typename: 'Team', id: 'g1', name: 'Ops' } } } }),
  ];
}
