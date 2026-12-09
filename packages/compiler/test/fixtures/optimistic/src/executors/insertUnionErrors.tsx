import { startMutation, startPages, startQuery, temporaryId } from '../graphql';

// Inserts whose value has a field of a union or an interface the list reads per member, and
// lacks what it reads on the member the value is (or on any member it may be).
export function InsertUnionErrors() {
  const query = startQuery();
  const mutation = startMutation();
  const viewer = query.viewer;
  const me = query.me;
  const hit = query.search({ text: 'union' })[0];
  return [
    viewer?.id,
    me?.name,
    hit?.id,
    query.todos({ limit: 41 }).map((todo) => (todo.related?.__typename === 'User' ? todo.related.name : null)),
    query.todos({ limit: 42 }).map((todo) => (todo.related?.__typename === 'Todo' && todo.related.related?.__typename === 'User' ? todo.related.related.name : null)),
    query.todos({ limit: 43 }).map((todo) => todo.links.map((link) => (link.__typename === 'User' ? link.name : link.id))),
    query.todos({ limit: 44 }).map((todo) => [todo.owner?.name, todo.owner?.__typename === 'User' ? todo.owner.email : null]),
    // Query data of a concrete type (the viewer is a User) without what the list reads on a User.
    () => viewer && mutation.addTodo({ text: 'a' }, { insert: { into: query.todos({ limit: 41 }), value: { id: temporaryId(), related: viewer } } }),
    // Query data whose member is not known: checked against each it may be.
    () => hit && mutation.addTodo({ text: 'a' }, { insert: { into: query.todos({ limit: 41 }), value: { id: temporaryId(), related: hit } } }),
    // A union two levels down, as query data and as a literal.
    () => viewer && mutation.addTodo({ text: 'a' }, { insert: { into: query.todos({ limit: 42 }), value: { id: temporaryId(), related: { __typename: 'Todo', id: temporaryId(), related: viewer } } } }),
    () => mutation.addTodo({ text: 'a' }, { insert: { into: query.todos({ limit: 42 }), value: { id: temporaryId(), related: { __typename: 'Todo', id: temporaryId(), related: { __typename: 'User', id: 'u1' } } } } }),
    // A list of the union under the row.
    () => mutation.addTodo({ text: 'a' }, { insert: { into: query.todos({ limit: 43 }), value: { id: temporaryId(), links: [{ __typename: 'Todo', id: temporaryId() }, { __typename: 'User', id: 'u1' }] } } }),
    // An interface: a field read on the interface, one read on a member.
    () => me && mutation.addTodo({ text: 'a' }, { insert: { into: query.todos({ limit: 44 }), value: { id: temporaryId(), owner: me } } }),
    () => mutation.addTodo({ text: 'a' }, { insert: { into: query.todos({ limit: 44 }), value: { id: temporaryId(), owner: { __typename: 'User', id: 'u1', name: 'Ann' } } } }),
    () => mutation.addTodo({ text: 'a' }, { insert: { into: query.todos({ limit: 44 }), value: { id: temporaryId(), owner: { __typename: 'Team', id: 'g1' } } } }),
  ];
}

// A feed whose pages are a list of a union.
export function SearchFeedErrors() {
  const mutation = startMutation();
  const hits = startPages((root, _after: string | null = null) => root.search({ text: 'feed errors' }), () => undefined);
  const add = () => mutation.addTodo({ text: 'a' }, { insert: { into: hits, value: { __typename: 'User', id: temporaryId() } } });
  return [hits.pages.flatMap((page) => page.map((hit) => (hit.__typename === 'Todo' ? hit.text : hit.name))), add];
}
