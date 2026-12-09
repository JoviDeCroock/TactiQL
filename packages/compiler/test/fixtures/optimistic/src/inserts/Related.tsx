import { startMutation, startQuery, temporaryId, type Named, type SearchResult } from '../graphql';

// Inserted rows with a field of a union (related, links) or of an interface (owner): each object
// in them is checked against what the list reads on its own member, and the list's shape gives
// each such field per member, so a complete row shows in a list that is still empty.

function Subject({ related }: { related: SearchResult | null }) {
  return <span>{related?.__typename === 'User' ? related.name : related?.__typename === 'Todo' ? related.text : '-'}</span>;
}

function Owner({ owner }: { owner: Named | null }) {
  return <span>{owner?.name} {owner?.__typename === 'User' ? owner.email : owner?.__typename === 'Team' ? owner.size : ''}</span>;
}

export function Related() {
  const query = startQuery();
  const mutation = startMutation();
  const todos = query.todos({ limit: 31 });
  const viewer = query.viewer;
  // A literal of one member (p6-empty-abstract-insert), an empty list of the union, no owner.
  const add = () =>
    mutation.addTodo({ text: 'new' }, {
      insert: { into: query.todos({ limit: 31 }), value: { id: temporaryId(), related: { __typename: 'User', id: 'u2', name: 'New user' }, links: [], owner: null } },
    });
  // Query data of a concrete type that selects what the list reads on that member; a list of literals of each member.
  const mine = () =>
    viewer &&
    mutation.addTodo({ text: 'mine' }, {
      insert: {
        into: query.todos({ limit: 31 }),
        value: {
          id: temporaryId(),
          related: viewer,
          links: [{ __typename: 'Todo', id: temporaryId(), text: 'first' }, { __typename: 'User', id: viewer.id, name: viewer.name }],
          owner: viewer,
        },
      },
    });
  // A member that reads only what the interface has.
  const team = () =>
    mutation.addTodo({ text: 'team' }, {
      insert: { into: query.todos({ limit: 31 }), value: { id: temporaryId(), related: null, links: [], owner: { __typename: 'Team', id: 'g1', name: 'Ops', size: 3 } } },
    });
  return (
    <div>
      <p>{viewer?.name} {viewer?.email}</p>
      <ul id="todos">
        {todos.map((todo) => (
          <li key={todo.id}>
            <Subject related={todo.related} /> {todo.links.map((link) => (link.__typename === 'User' ? link.name : link.text)).join(',')} <Owner owner={todo.owner} />
          </li>
        ))}
      </ul>
      <button id="add" onClick={add}>add</button>
      <button id="mine" onClick={mine}>mine</button>
      <button id="team" onClick={team}>team</button>
    </div>
  );
}

// A list whose items may be null: inserted into and removed from like any other.
export function Maybe({ id }: { id: string }) {
  const query = startQuery();
  const mutation = startMutation();
  const add = () => mutation.addTodo({ text: 'maybe' }, { insert: { into: query.maybeTodos({ limit: 3 }), value: { id: temporaryId(), text: 'maybe' } } });
  const remove = () => mutation.deleteTodo({ id }, { remove: { __typename: 'Todo', id } });
  return [query.maybeTodos({ limit: 3 }).map((todo) => todo?.text ?? '-'), add, remove];
}
