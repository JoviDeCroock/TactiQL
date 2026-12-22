// One query and one mutation with an optimistic value.
import { createRoot } from 'react-dom/client';
import { Provider } from '@tactiql/runtime/react';
import { client } from './client';
import { startMutation, startQuery } from './graphql';

function Todo({ id }: { id: string }) {
  const todo = startQuery().todo({ id });
  const mutation = startMutation();
  const done = todo?.status === 'DONE';
  return <button onClick={() => mutation.toggleTodo({ id }, { optimistic: { id, status: done ? 'OPEN' : 'DONE' } })}>{todo?.status}</button>;
}

createRoot(document.body).render(<Provider value={client}><Todo id="1" /></Provider>);
