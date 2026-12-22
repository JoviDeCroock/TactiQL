// The query app on a normalized cache: normalizedCache() in place of urql's cacheExchange.
import { createRoot } from 'react-dom/client';
import { Provider } from '@tactiql/runtime/react';
import { client } from './normalized-client';
import { startQuery } from './graphql';

function Viewer() {
  return <p>{startQuery().viewer.name}</p>;
}

createRoot(document.body).render(<Provider value={client}><Viewer /></Provider>);
