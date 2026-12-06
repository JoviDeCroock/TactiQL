import { Provider } from '@nogql/runtime/preact';
import { render } from 'preact';
import { App } from './App';
import { createClient } from './client';

render(
  <Provider value={createClient()}>
    <App />
  </Provider>,
  document.getElementById('root')!,
);
