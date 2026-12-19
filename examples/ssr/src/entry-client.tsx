import { hydrateRoot } from 'react-dom/client';
import { Page } from './App';
import { connect } from './graphql';

// The tab's api: it takes what the server sent (scripts ahead of the HTML) and asks only for what is new.
hydrateRoot(document.getElementById('root')!, <Page api={connect({ url: '/graphql' })} />);
