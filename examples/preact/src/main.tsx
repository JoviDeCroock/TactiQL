import { Provider } from '@tactiql/runtime/preact';
import { render } from 'preact';
import { App } from './App';
import { createClient } from './client';
import { connect } from './graphql';
import { titleFor, viewer } from './Viewer';

const client = createClient();
// Started before the first render, which then finds it in flight or cached.
void connect(client).preload(viewer);
void titleFor(client).then((title) => (document.title = title));

render(
  <Provider value={client}>
    <App />
  </Provider>,
  document.getElementById('root')!,
);
