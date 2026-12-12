import { Provider } from '@tactiql/runtime/react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { createClient } from './client';

createRoot(document.getElementById('root')!).render(
  <Provider value={createClient()}>
    <App />
  </Provider>,
);
