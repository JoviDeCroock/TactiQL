import { Hydrate } from '@tactiql/runtime/react';
import { getApi } from '../../api';
import { QueryBoundary } from '../../graphql';
import { inbox } from '../../queries';
import { Compose } from './Compose';
import { Inbox } from './Inbox';

/** Rendered for each request, with the request's api: in a signed-in app, the member's. */
export const dynamic = 'force-dynamic';

/**
 * A server component: it fetches the inbox's first page with the request's api, and <Hydrate>
 * sends it to the browser's client. Inbox and Compose, client components, read it from there:
 * neither the server's HTML pass nor the browser asks for it again.
 */
export default async function InboxPage() {
  const api = getApi();
  await api.preload(inbox);
  return (
    <main>
      <Hydrate api={api} url="/graphql">
        <QueryBoundary fallback={<p role="alert">Could not load the inbox.</p>}>
          <Compose />
          <Inbox />
        </QueryBoundary>
      </Hydrate>
    </main>
  );
}
