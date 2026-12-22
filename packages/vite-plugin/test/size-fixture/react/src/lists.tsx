// One query and one mutation that takes its object out of every list while it runs.
import { createRoot } from 'react-dom/client';
import { Provider } from '@tactiql/runtime/react';
import { client } from './client';
import { startMutation, startQuery } from './graphql';

function Todo({ id }: { id: string }) {
  const todo = startQuery().todo({ id });
  const mutation = startMutation();
  return <button onClick={() => todo && mutation.deleteTodo({ id }, { remove: todo })}>{todo?.status}</button>;
}

createRoot(document.body).render(<Provider value={client}><Todo id="1" /></Provider>);
