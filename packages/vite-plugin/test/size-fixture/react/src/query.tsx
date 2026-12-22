// One query reading one field.
import { createRoot } from 'react-dom/client';
import { Provider } from '@tactiql/runtime/react';
import { client } from './client';
import { startQuery } from './graphql';

function Viewer() {
  return <p>{startQuery().viewer.name}</p>;
}

createRoot(document.body).render(<Provider value={client}><Viewer /></Provider>);
