// The query app on the client the setup guide makes: connect({ url }), its client in the Provider.
import { createRoot } from 'react-dom/client';
import { Provider } from '@tactiql/runtime/react';
import { connect, startQuery } from './graphql';

const api = connect({ url: '/graphql' });

function Viewer() {
  return <p>{startQuery().viewer.name}</p>;
}

createRoot(document.body).render(<Provider value={api.client}><Viewer /></Provider>);
