// One query reading one field, in Preact.
import { render } from 'preact';
import { Provider } from '@tactiql/runtime/preact';
import { client } from './client';
import { startQuery } from './graphql';

function Viewer() {
  return <p>{startQuery().viewer.name}</p>;
}

render(<Provider value={client}><Viewer /></Provider>, document.body);
