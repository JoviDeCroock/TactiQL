// One query of a union whose types return one field differently (`Todo.status: Status!`, `User.status: String`).
import { createRoot } from 'react-dom/client';
import { Provider } from '@tactiql/runtime/react';
import { client } from './client';
import { startQuery } from './graphql';

function Results() {
  return <ul>{startQuery().search({ text: 'a' }).map((found) => <li key={found.id}>{found.status}</li>)}</ul>;
}

createRoot(document.body).render(<Provider value={client}><Results /></Provider>);
