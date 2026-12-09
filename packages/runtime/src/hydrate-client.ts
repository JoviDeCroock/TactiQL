'use client';
/**
 * The browser side of `<Hydrate>`, a client component: restores what the server sent into
 * the tab's client before its children render, and provides that client to them.
 */
import { createContext, createElement, useContext, useLayoutEffect, useState, type ReactNode } from 'react';
import { Context, Provider } from 'urql';
import type { Client } from '@urql/core';
// `@nogql/next` puts Next.js's `useServerInsertedHTML` here (see `insert-html.ts`).
import { useInsertHTML, type InsertHTML } from '@nogql/runtime/insert-html';
import { replacedInSession } from './client.ts';
import { flush, htmlPassClient, isClient, mountBoundary, nameTab, openStream, restore, streamedScript, tabId, type HydrationPayload } from './hydration.ts';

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

export function HydrateClient({ results, sentAt, request, session, config, visitor, withheld, children }: HydrateClientProps): ReactNode {
  const outer = useContext(Hydrating);
  // A client the app provides itself (a urql Provider in a client layout) is the tab's client.
  const provided = useContext(Context) as unknown;
  const insert = useInsertHTML();
  const [kept] = useState<Kept>(() => ({ tab: undefined }));
  // The client of every render: the one a `<Hydrate>` above or the Provider gives now (it
  // changes when the app switches clients, signing out), else the tab's client for the config.
  const id = tabId(config);
  let client: Client;
  if (outer) client = outer;
  else if (isClient(provided)) client = provided;
  else {
    // On a server: the visitor's options when `<Hydrate>` filed them, else the browser's config.
    if (kept.tab?.id !== id) kept.tab = { id, client: htmlPassClient(config, visitor, withheld) };
    client = kept.tab.client;
  }
  // What the server streams for this boundary is named for its tab, and read by its client here.
  streamFrom(insert, client, id);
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
  // (React runs no effects on a server.)
  useLayoutEffect(() => mountBoundary(client, id), [client, id]);
  useLayoutEffect(() => flush(client));
  if (outer) return children;
  return createElement(Hydrating.Provider, { value: client }, client === provided ? children : createElement(Provider, { value: client }, children));
}
