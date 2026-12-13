'use client';
/**
 * The browser side of `<Hydrate>`, a client component: restores what the server sent into
 * the tab's client before its children render, and provides that client to them.
 */
import { createContext, createElement, useContext, useLayoutEffect, useState, type ReactNode } from 'react';
import { Context, Provider } from 'urql';
import type { Client } from '@urql/core';
// `@tactiql/next` puts Next.js's `useServerInsertedHTML` here (see `insert-html.ts`).
import { useInsertHTML, type InsertHTML } from '@tactiql/runtime/insert-html';
import { replacedInSession } from './client.ts';
import { differingDirectives, sameDirectives } from './directives.ts';

declare const process: { env: { NODE_ENV?: string } };

const warnedDirectives = new WeakMap<Client, Set<string>>();

/**
 * Development: the values of the config's operation directives the server's api sent with its
 * requests (by fingerprint) differ from this client's. Each of those queries is another request
 * here: the server's results are not used, and each asks once. Names only, never a value.
 */
function warnDirectives(client: Client, server: Readonly<Record<string, string>> | undefined): void {
  const differing = differingDirectives(server, client);
  if (!differing.length) return;
  let said = warnedDirectives.get(client);
  if (!said) warnedDirectives.set(client, (said = new Set()));
  const named = differing.join(', ');
  if (said.has(named)) return;
  said.add(named);
  console.warn(
    `tactiql: the server's api sent ${named} of the config's operation directives with another value than this page's client ` +
      'sends (<Hydrate directives>, or the client of a Provider): the server\'s results of the queries that carry them are not ' +
      'used here, and each asks once. Give <Hydrate directives> the values the server\'s api was made with, read where both are ' +
      'known (a cookie, the URL): <Hydrate api={api} url="/graphql" directives={{ inContext: { country } }}>. A value the page must ' +
      'not hold (a token) stays out of <Hydrate directives>: what is read under it belongs in server components only.',
  );
}
import { flush, followRest, htmlPassClient, isClient, mountBoundary, nameTab, openStream, restore, servesThisRequest, streamedScript, tabId, visitorClient, type HydrationPayload, type SentResult } from './hydration.ts';

/** The client a `<Hydrate>` above provides: a nested one restores into the same client. */
const Hydrating = createContext<Client | undefined>(undefined);

export interface HydrateClientProps extends HydrationPayload {
  /**
   * The handle of the visitor's options `<Hydrate>` filed on the server for this request
   * (`clientComponentsAsVisitor`): the server's HTML pass makes its client from them. The
   * browser never looks it up.
   */
  visitor?: string;
  /**
   * Development: the api above has options the HTML pass goes without (`fetchOptions`,
   * `fetch`, `exchanges`; see the note in `hydration.ts`). Only that it has some: the page
   * holds nothing of the server's options, not even their names.
   */
  withheld?: boolean;
  /**
   * The server render (request) the boundary is part of, an opaque id `<Hydrate>` takes
   * from React's render scope: on a server, a Provider's client that served another one is
   * not rendered from (see `servesThisRequest`).
   */
  render?: string;
  /**
   * On a server that streams: the rest of the first parts in `results`, once each response
   * ended (see `restOfHydration`). React streams it to the browser when it resolves, after the
   * first parts; the HTML pass and the browser restore it then.
   */
  rest?: Promise<Record<string, SentResult>>;
  children?: ReactNode;
}

/** The clients each server render (its framework's way to insert HTML) streams the results of already. */
const streaming = new WeakMap<InsertHTML, WeakSet<Client>>();

/**
 * While a server renders the tab's client components to HTML: each time it flushes HTML,
 * a script ahead of it sends what their queries fetched since the last one, named for the
 * boundary's tab (`tab`), whichever client the boundary has (its own, or a Provider's).
 */
function streamFrom(insert: InsertHTML | undefined, client: Client, tab: string): void {
  if (!insert || typeof window !== 'undefined') return;
  let clients = streaming.get(insert);
  if (!clients) streaming.set(insert, (clients = new WeakSet()));
  if (clients.has(client)) return;
  clients.add(client);
  if (!openStream(client)) return;
  insert(() => {
    const script = streamedScript(client, tab);
    return script === undefined ? null : createElement('script', { dangerouslySetInnerHTML: { __html: script } });
  });
}

/** What a mounted boundary keeps between renders. */
interface Kept {
  /** The tab's client it made for its config (on a server, each boundary makes one: see `htmlPassClient`). */
  tab: { id: string; client: Client } | undefined;
}

export function HydrateClient({ results, sentAt, request, session, config, visitor, withheld, render, rest, directives, children }: HydrateClientProps): ReactNode {
  const outer = useContext(Hydrating);
  // A client the app provides itself (a urql Provider in a client layout) is the tab's client.
  const provided = useContext(Context) as unknown;
  const insert = useInsertHTML();
  const [kept] = useState<Kept>(() => ({ tab: undefined }));
  // The client of every render: the one a `<Hydrate>` above or the Provider gives now (it
  // changes when the app switches clients, signing out), else the tab's client for the config.
  // On a server two things come first. A boundary whose api is the visitor's
  // (`clientComponentsAsVisitor`) renders from a client made from its options, also under
  // another `<Hydrate>` (a layout's service api) or a Provider: each boundary's HTML pass is
  // its own api's. And a Provider's client is used only while it serves this request alone
  // (one made once for the server process would hand this visitor the last one's data).
  const id = tabId(config);
  const own = visitorClient(config, visitor);
  let client: Client;
  if (own) client = own;
  // A boundary inside another renders from its client, unless it gives other values of the
  // config's operation directives (`<Hydrate directives>`): those are its own tab's client's.
  else if (outer && (config.directives === undefined || sameDirectives(outer, config.directives))) client = outer;
  // A Provider's client too (the Provider of a `<Hydrate>` above is its client's): only with the values it gives.
  else if (isClient(provided) && (config.directives === undefined || sameDirectives(provided, config.directives)) && servesThisRequest(provided, render ?? insert ?? request?.id)) client = provided;
  else {
    // On a server: the visitor's options when `<Hydrate>` filed them, else the browser's config.
    if (kept.tab?.id !== id) kept.tab = { id, client: htmlPassClient(config, visitor, withheld) };
    client = kept.tab.client;
  }
  // What the server streams for this boundary is named for its tab, and read by its client here.
  streamFrom(insert, client, id);
  // Development, in the browser: the server's api sent other values of the config's operation directives.
  if (typeof window !== 'undefined' && process.env.NODE_ENV !== 'production') warnDirectives(client, directives);
  // A client that replaced another (this boundary's, or a `connect(signal)`'s last) takes
  // only what names its session, or was restored into it before (see `nameTab`).
  if (typeof window !== 'undefined') nameTab(client, id, replacedInSession(client));
  // Before the children render: their first render reads it without a request. What is newer
  // than what components on screen show reaches them once this render committed. A payload
  // is the server's answer for the client the page had when it first arrived: after a switch
  // it is not restored into the new client (it may be another account's data), also when
  // this boundary mounts again with it, nor is one that first arrives after the switch (a
  // navigation the last account started), unless it names the new client's session. The
  // same holds for what the HTML pass streamed (see `claimStreamed`).
  restore(client, { results, sentAt, request, session }, undefined, id);
  // The rest of first parts it sent, when it is in: their `<Later>`s show the parts then, asking nothing.
  if (rest) followRest(client, rest, { sentAt, request, session }, id);
  // (React runs no effects on a server.)
  useLayoutEffect(() => mountBoundary(client, id), [client, id]);
  useLayoutEffect(() => flush(client));
  if (client === outer) return children;
  return createElement(Hydrating.Provider, { value: client }, client === provided ? children : createElement(Provider, { value: client }, children));
}
