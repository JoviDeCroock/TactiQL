import { createRoot } from 'react-dom/client';
import { App } from './App';
import { Root } from './Root';

// `?cache=graphcache`: the same app on Graphcache (see client.ts).
const cache = new URLSearchParams(location.search).get('cache') === 'graphcache' ? 'graphcache' : 'document';

createRoot(document.getElementById('root')!).render(
  <Root cache={cache}>
    <App />
  </Root>,
);
