// What the guide says not to do, for the end-to-end test: an api made once for the server
// process, as a browser app makes its client, rendered in every request. Built with the app.
import { hydrationStream, Provider } from '@tactiql/runtime/react';
import type { PageRequest } from '../server/index.ts';
import { App, Page } from '../src/App';
import { respond } from '../src/entry-server';
import { connect } from '../src/graphql';

let underBoundaries: ReturnType<typeof connect> | undefined;
let inShell: ReturnType<typeof connect> | undefined;

/** The first visitor's api, kept: its components read it under their boundaries (a Provider, no `<Hydrate>`). */
export function boundaries(request: PageRequest): Promise<void> {
  underBoundaries ??= connect({ url: `${request.origin}/graphql`, fetchOptions: { headers: { cookie: request.cookie ?? '' } } });
  const html = hydrationStream();
  return respond(html.wrap(<Provider value={underBoundaries.client}><App /></Provider>), html, request);
}

/** The first visitor's api, kept, given to `<Hydrate>` above every boundary. */
export function shell(request: PageRequest): Promise<void> {
  inShell ??= connect({ url: `${request.origin}/graphql`, fetchOptions: { headers: { cookie: request.cookie ?? '' } } });
  const html = hydrationStream();
  return respond(html.wrap(<Page api={inShell} />), html, request);
}
