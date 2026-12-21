/**
 * `<Hydrate api={api}>`: sends what a server's client fetched to the browser. Renders the
 * client component `HydrateClient` with the results, which restores them into the tab's client.
 */
import * as React from 'react';
import { createElement, type ReactNode } from 'react';
import type { Client } from '@urql/core';
// `@tactiql/next` puts Next.js's request store and `after()` here (see `request.ts`).
import { afterResponse, currentRender, type RenderScope } from '@tactiql/runtime/request';
import { HydrateClient } from './hydrate-client.ts';
import { processUniqueId } from './clock.ts';
import type { DirectiveValues } from './directives.ts';
import { fileVisitor, isSharedClient, isVisitorClient, restOfHydration, serverOnlyOptions, setRenderScope, settled, sharedRender, takeHydration } from './hydration.ts';

declare const process: { env: { NODE_ENV?: string } };

/**
 * The values of the config's operation directives an api's type has (the generated `Api`'s
 * `'~directives'`, in the types only); `never` for an api without them.
 */
type DirectivesOfApi<A> = A extends { readonly '~directives'?: infer D } ? (unknown extends D ? never : NonNullable<D>) : never;

export type HydrateProps<A extends { readonly client: Client } = { readonly client: Client }> = {
  /** The request's api, made by `connect(options)`. */
  api: A;
  /**
   * The GraphQL endpoint as the browser reaches it, when the server uses another one (an
   * address inside the network). By default the `url` the api was made with.
   */
  url?: string;
  children?: ReactNode;
} & ([DirectivesOfApi<A>] extends [never]
  ? { directives?: DirectiveValues | false }
  : {
      /**
       * What the browser's client sends for the config's operation directives, as `url` is
       * written here: `{ inContext: { country, language } }`. Nothing of the api's own values
       * reaches the page unless given here. The server's results hydrate client components only
       * for the same values (they are variables of each request). `false`: the browser sends
       * none (data under a value the page must not hold, a token, belongs in server components).
       */
      directives: DirectivesOfApi<A> | false;
    });

// React 18 loads this module for ordinary HTML streaming, without a server component
// cache. Call the factory each time there, so no render ever shares another's identity.
const { cache = <T>(make: () => T) => make } = React;

/**
 * The render a server component is in: one object per React render (React's `cache()`
 * scope, which is what keeps one api per request). Not the framework's store: `next dev`
 * with Cache Components renders one request again with new stores, and the same scope.
 */
const thisRender = cache((): object => ({}));
// The render a definition runs in, for what each `<Hydrate>` sends (see hydration.ts): React's
// request with React Server Components, where `cache()` keeps one object per request. Elsewhere
// `cache()` keeps nothing (each call makes another object): no render is known.
setRenderScope(() => {
  const render = thisRender();
  return render === thisRender() ? render : undefined;
});
/**
 * The same render as an id for the HTML pass (`render`), which tells requests apart by it
 * (see `servesThisRequest`). Outside React Server Components there is no such scope.
 */
const renderId = cache((): string => processUniqueId());
/** The render each api's client was first given to a `<Hydrate>` in. */
const firstRender = new WeakMap<Client, object>();
/** Clients seen in more than one render: made once for every request. */
const everyRequest = new WeakSet<Client>();
const told = new WeakSet<Client>();

/** Says something about a client once. */
function tell(client: Client, say: (message: string) => void, message: string): void {
  if (told.has(client)) return;
  told.add(client);
  say(message);
}

/**
 * What the boundary gives the HTML pass besides the payload: the handle of the visitor's
 * options (`clientComponentsAsVisitor`), or in development the names of the options the
 * HTML pass goes without. Refuses to file an api that cannot be the visitor's. Outside a
 * framework that says which render it is (`scope`), two requests are not told apart.
 */
function forHtmlPass(client: Client, scope: RenderScope | undefined): { visitor?: string; withheld?: boolean } {
  if (scope) {
    const render = thisRender();
    const first = firstRender.get(client);
    if (first === undefined) firstRender.set(client, render);
    else if (first !== render) everyRequest.add(client);
  }
  const visitor = isVisitorClient(client);
  if (everyRequest.has(client) && !isSharedClient(client)) {
    if (visitor) {
      tell(client, console.error,
        'tactiql: <Hydrate> was given an api with clientComponentsAsVisitor: true in two requests: it is made once for every request, so ' +
          'it cannot hold one visitor\'s credentials. Client components render without them (as an anonymous visitor). Make it per ' +
          'request: export const getApi = cache(async () => connect({ url, fetchOptions, clientComponentsAsVisitor: true })) from React, ' +
          'reading cookies() or headers() inside.');
      return {};
    }
    if (process.env.NODE_ENV !== 'production') {
      tell(client, console.warn,
        'tactiql: <Hydrate> was given the same api in two requests: it is made once for every request (at module level, or kept ' +
          'outside a request), so its cache answers one request with what another fetched. Make it per ' +
          'request: export const getApi = cache(() => connect({ url })) from React, and call getApi() where you need it. An api of ' +
          'public data made once on purpose says so: connect({ url, shared: true }).');
    }
  }
  if (visitor) {
    // A runtime prefetch and 'use cache: private' render for this visitor (`private`), as the request does.
    if (sharedRender(scope)) {
      tell(client, console.error,
        `tactiql: <Hydrate> was given an api with clientComponentsAsVisitor: true in a render whose output serves other visitors ` +
          `(Next.js's ${scope!.name ?? scope!.kind}: at build time, for revalidation, a static shell, or a 'use cache' scope): there is no ` +
          'visitor, so it was not used, and client components render as an anonymous visitor. An api for prerendered pages holds the ' +
          'server\'s own credentials and must not have the flag; a visitor\'s api reads cookies() or headers(), which makes the route ' +
          'dynamic, and a cached part of it for one visitor is marked \'use cache: private\'.');
      return {};
    }
    const handle = fileVisitor(client, afterResponse);
    return handle === undefined ? {} : { visitor: handle };
  }
  if (process.env.NODE_ENV === 'production') return {};
  return serverOnlyOptions(client).length ? { withheld: true } : {};
}

/**
 * Sends the results of the definitions the request's api fetched and preloaded, since the
 * `<Hydrate>` before it, to the browser: client components below that run them with
 * `startQuery(definition, arg)` render them without a request. In a server component it
 * waits for the preloads started before it. With an api whose options are the visitor's
 * (`clientComponentsAsVisitor`), what client components below fetch while the server
 * renders them to HTML goes out with those options too.
 */
export async function Hydrate<A extends { readonly client: Client }>({ api, url, directives, children }: HydrateProps<A>): Promise<ReactNode> {
  const extra = forHtmlPass(api.client, currentRender());
  await settled(api.client);
  const payload = takeHydration(api.client, url, directives as DirectiveValues | false | undefined);
  // First parts (a server that streams): their rest follows as a promise, which React streams when it resolves.
  const rest = restOfHydration(api.client, payload.results);
  return createElement(HydrateClient, { ...payload, ...extra, ...(rest ? { rest } : {}), render: renderId(), children });
}

/**
 * `<Hydrate>` outside React Server Components (server rendering of your own): sends what
 * is in when it renders; preloads still on their way are left out.
 */
export function HydrateNow<A extends { readonly client: Client }>({ api, url, directives, children }: HydrateProps<A>): ReactNode {
  const payload = takeHydration(api.client, url, directives as DirectiveValues | false | undefined);
  const rest = restOfHydration(api.client, payload.results);
  return createElement(HydrateClient, { ...payload, ...forHtmlPass(api.client, currentRender()), ...(rest ? { rest } : {}), children });
}
