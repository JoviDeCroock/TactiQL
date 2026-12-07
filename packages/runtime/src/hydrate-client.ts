'use client';
/**
 * The browser side of `<Hydrate>`, a client component: restores what the server sent into
 * the tab's client before its children render, and provides that client to them.
 */
import { createContext, createElement, useContext, useState, type ReactNode } from 'react';
import { Context, Provider } from 'urql';
import type { Client } from '@urql/core';
import { isClient, restore, tabClient, type HydrationPayload } from './hydration.ts';

/** The client a `<Hydrate>` above provides: a nested one restores into the same client. */
const Hydrating = createContext<Client | undefined>(undefined);

export interface HydrateClientProps extends HydrationPayload {
  children?: ReactNode;
}

export function HydrateClient({ results, config, children }: HydrateClientProps): ReactNode {
  const outer = useContext(Hydrating);
  // A client the app provides itself (a urql Provider in a client layout) is the tab's client.
  const provided = useContext(Context) as unknown;
  const [own] = useState(() => outer ?? (isClient(provided) ? provided : tabClient(config)));
  const client = outer ?? own;
  // Before the children render: their first render reads it without a request.
  restore(client, results);
  if (outer) return children;
  return createElement(Hydrating.Provider, { value: client }, client === provided ? children : createElement(Provider, { value: client }, children));
}
