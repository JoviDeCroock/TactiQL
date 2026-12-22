// A page rendered on the server, hydrated from what the server sent.
import { hydrateRoot } from 'react-dom/client';
import { Hydrate } from '@tactiql/runtime/react';
import { connect, defineQuery, startQuery, type Api } from './graphql';

const viewer = defineQuery((query) => query.viewer);

function Viewer() {
  return <p>{startQuery(viewer).name}</p>;
}

function Page({ api }: { api: Api }) {
  return <Hydrate api={api} url="/graphql"><Viewer /></Hydrate>;
}

hydrateRoot(document.body, <Page api={connect({ url: '/graphql' })} />);
