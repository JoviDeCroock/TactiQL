// One query and one mutation without an optimistic value.
import { createRoot } from 'react-dom/client';
import { Provider } from '@tactiql/runtime/react';
import { client } from './client';
import { startMutation, startQuery } from './graphql';

function Todo({ id }: { id: string }) {
  const todo = startQuery().todo({ id });
  const mutation = startMutation();
  return <button onClick={() => mutation.toggleTodo({ id })}>{todo?.status}</button>;
}

createRoot(document.body).render(<Provider value={client}><Todo id="1" /></Provider>);
