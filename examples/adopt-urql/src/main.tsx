import { createRoot } from 'react-dom/client';
import { Provider } from 'urql';
import { App } from './App';
import { createClient } from './client';
import { createServer } from './server';

// `?cache=graphcache` in the address: the app on Graphcache instead of urql's document cache.
const cache = new URLSearchParams(location.search).get('cache') === 'graphcache' ? 'graphcache' : 'document';

createRoot(document.getElementById('root')!).render(
  <Provider value={createClient(createServer().fetch, { cache })}>
    <App />
  </Provider>,
);
