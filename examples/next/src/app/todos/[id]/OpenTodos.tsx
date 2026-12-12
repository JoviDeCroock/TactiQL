import { Hydrate } from '@tactiql/runtime/react';
import { getApi } from '../../../api';
import { slowOpenTodos } from '../../../queries';
import { OpenList } from './OpenList';

/** Streams in later, in its own Suspense boundary, with a <Hydrate> of its own. */
export async function OpenTodos() {
  const api = getApi();
  await api.fetch(slowOpenTodos);
  return (
    <Hydrate api={api} url="/graphql">
      <OpenList />
    </Hydrate>
  );
}
