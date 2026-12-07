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
import { flush, isClient, restore, streamedScript, tabClient, type HydrationPayload } from './hydration.ts';

/** The client a `<Hydrate>` above provides: a nested one restores into the same client. */
const Hydrating = createContext<Client | undefined>(undefined);

export interface HydrateClientProps extends HydrationPayload {
  children?: ReactNode;
}

/** Clients whose results a server sends in inserted HTML already. */
const streaming = new WeakSet<Client>();

/**
 * While a server renders the tab's client components to HTML: each time it flushes HTML,
 * a script ahead of it sends what their queries fetched since the last one.
 */
function streamFrom(insert: InsertHTML | undefined, client: Client): void {
  if (!insert || typeof window !== 'undefined' || streaming.has(client)) return;
  streaming.add(client);
  insert(() => {
    const script = streamedScript(client);
    return script === undefined ? null : createElement('script', { dangerouslySetInnerHTML: { __html: script } });
  });
}

export function HydrateClient({ results, sentAt, config, children }: HydrateClientProps): ReactNode {
  const outer = useContext(Hydrating);
  // A client the app provides itself (a urql Provider in a client layout) is the tab's client.
  const provided = useContext(Context) as unknown;
  const insert = useInsertHTML();
  const [own] = useState(() => outer ?? (isClient(provided) ? provided : tabClient(config)));
  const client = outer ?? own;
  streamFrom(insert, client);
  // Before the children render: their first render reads it without a request. What is newer
  // than what components on screen show reaches them once this render committed.
  restore(client, { results, sentAt });
  // (React runs no effects on a server.)
  useLayoutEffect(() => flush(client));
  if (outer) return children;
  return createElement(Hydrating.Provider, { value: client }, client === provided ? children : createElement(Provider, { value: client }, children));
}
