import { render } from 'preact';
import { App } from './App';
import { Root } from './Root';

render(
  <Root>
    <App />
  </Root>,
  document.getElementById('root')!,
);
