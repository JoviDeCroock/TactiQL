// One query whose comments come in a later part of its response (`<Later>`, `@defer`).
import { createRoot } from 'react-dom/client';
import { Provider } from '@tactiql/runtime/react';
import { client } from './client';
import { Later, startQuery, type Todo } from './graphql';

function Comments({ todo }: { todo: Todo }) {
  return <ul>{todo.comments({ first: 20 }).map((comment) => <li key={comment.id}>{comment.body}</li>)}</ul>;
}

function Page() {
  const todo = startQuery().todo({ id: '1' });
  if (!todo) return <p>Not found</p>;
  return (
    <article>
      <h1>{todo.text}</h1>
      <Later pending={<p>Loading comments</p>}><Comments todo={todo} /></Later>
    </article>
  );
}

createRoot(document.body).render(<Provider value={client}><Page /></Provider>);
