import { startMutation, startQuery, temporaryId, type Comment, type SearchResult, type Todo } from '../graphql';

// Inserted objects that carry a list: each item is checked like the value, and the list
// shows the new object with its items while the mutation runs.

function CommentLine({ comment }: { comment: Comment }) {
  return <li>{comment.body} by {comment.author.name}</li>;
}

function TodoRow({ todo }: { todo: Todo }) {
  return (
    <li>
      {todo.text} ({todo.author?.name ?? 'nobody'})
      <ul>{todo.comments({ first: 2 }).map((comment) => <CommentLine key={comment.id} comment={comment} />)}</ul>
    </li>
  );
}

export function Thread({ bodies }: { bodies: string[] }) {
  const query = startQuery();
  const mutation = startMutation();
  const todos = query.todos({ limit: 13 });
  const viewer = query.viewer;
  // A list of literals made with map, each with a temporary id and query data in it.
  const add = () =>
    viewer &&
    mutation.addTodo({ text: 'new' }, {
      insert: {
        into: query.todos({ limit: 13 }),
        value: { id: temporaryId(), text: 'new', author: viewer, comments: bodies.map((body) => ({ id: temporaryId(), body, author: viewer })) },
      },
    });
  // A list written out, and an empty one.
  const written = () =>
    mutation.addTodo({ text: 'written' }, {
      insert: {
        into: query.todos({ limit: 13 }),
        at: 'end',
        value: { id: temporaryId(), text: 'written', author: null, comments: [{ id: temporaryId(), body: 'first', author: { id: 'u5', name: 'Eve' } }] },
      },
    });
  const empty = () =>
    mutation.addTodo({ text: 'empty' }, { insert: { into: query.todos({ limit: 13 }), value: { id: temporaryId(), text: 'empty', author: null, comments: [] } } });
  return (
    <div>
      <p>{viewer?.name}</p>
      <ul id="todos">{todos.map((todo) => <TodoRow key={todo.id} todo={todo} />)}</ul>
      <button id="add" onClick={add}>add</button>
      <button id="written" onClick={written}>written</button>
      <button id="empty" onClick={empty}>empty</button>
    </div>
  );
}

function FoundItem({ result }: { result: SearchResult }) {
  return <li>{result.__typename === 'User' ? `user ${result.name}` : `todo ${result.text}`}</li>;
}

// A list of a union, empty when the mutation is called: the item is built to what the
// list's items select on the type it says it is.
export function Found() {
  const query = startQuery();
  const mutation = startMutation();
  const results = query.search({ text: 'inbox' });
  const add = () =>
    mutation.addTodo({ text: 'found' }, { insert: { into: query.search({ text: 'inbox' }), value: { __typename: 'User', id: temporaryId(), name: 'Ann' } } });
  return (
    <div>
      <ul id="results">{results.map((result) => <FoundItem key={result.id} result={result} />)}</ul>
      <button id="add" onClick={add}>add</button>
    </div>
  );
}
