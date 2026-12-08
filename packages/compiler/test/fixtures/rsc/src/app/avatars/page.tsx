import { getApi } from '../../api';
import { defineQuery } from '../../graphql';
import { Avatar } from './Avatar';

const profile = defineQuery((query) => query.viewer);

/** A server component rendering one client component twice on one user: the second gets keys of its own across the boundary. */
export default async function Page() {
  const me = await getApi().fetch(profile);
  return me && <header><Avatar user={me} size={24} /><Avatar user={me} size={96} /></header>;
}
