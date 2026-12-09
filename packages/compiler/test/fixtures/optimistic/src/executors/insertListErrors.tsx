import { startMutation, startQuery, temporaryId, type Comment, type SearchResult } from '../graphql';

function Body({ comment }: { comment: Comment }) {
  return `${comment.body} ${comment.author.name}`;
}

function MissingHit({ hit }: { hit: SearchResult }) {
  return hit.__typename === 'User' ? hit.name : hit.text;
}

// What a list's items read, and inserts into it that cannot fill it.
export function InsertListErrors({ bodies, picked }: { bodies: string[]; picked: { id: string }[] }) {
  const query = startQuery();
  const mutation = startMutation();
  const todos = query.todos({ limit: 14 });
  const hits = query.search({ text: 'missing' });
  const viewer = query.viewer;
  return [
    todos.map((todo) => [todo.text, todo.comments({ first: 3 }).map((comment) => Body({ comment }))]),
    hits.map((hit) => MissingHit({ hit })),
    query.boards.map((board) => board.name),
    () => mutation.addTodo({ text: 'a' }, { insert: { into: query.todos({ limit: 14 }), value: { id: temporaryId(), text: 'a' } } }),
    () => mutation.addTodo({ text: 'a' }, { insert: { into: query.todos({ limit: 14 }), value: { id: temporaryId(), text: 'a', comments: [{ id: temporaryId(), body: 'b' }] } } }),
    () => mutation.addTodo({ text: 'a' }, { insert: { into: query.todos({ limit: 14 }), value: { id: temporaryId(), text: 'a', comments: picked } } }),
    () => mutation.addTodo({ text: 'a' }, { insert: { into: query.todos({ limit: 14 }), value: { id: temporaryId(), text: 'a', comments: bodies.map((body) => ({ body })) } } }),
    () => mutation.addTodo({ text: 'a' }, { insert: { into: query.search({ text: 'missing' }), value: { __typename: 'User', id: temporaryId() } } }),
    () => viewer && mutation.addTodo({ text: 'a' }, { insert: { into: query.todos({ limit: 14 }), value: { id: temporaryId(), text: 'a', comments: [{ id: temporaryId(), body: 'b', author: viewer }] } } }),
    // A type without key fields: nothing tells the object shown from the one the server returns.
    () => mutation.addTodo({ text: 'a' }, { insert: { into: query.boards, value: { name: 'New board' } } }),
  ];
}
