import * as React from 'react';
import { useEffect, useLayoutEffect, useState } from 'react';
import { useClient, useQuery } from 'urql';
import { createBindings } from './bindings.ts';

export { Provider } from 'urql';
export { verifyArguments } from './guard.ts';
export { connect, defineQuery } from './client.ts';
export type {
  Api,
  Client,
  FetchOptions,
  MutationOptions,
  OperationArtifact,
  Pages,
  QueryOptions,
  RefetchOptions,
  StreamOptions,
  SubscriptionOptions,
  WatchState,
  Watching,
} from './index.ts';

interface Dispatcher {
  useState?: unknown;
  useEffect?: unknown;
}

/** React's shared internals: 19 names them one way, 18 another. Only read in development. */
const internals = React as unknown as Record<string, { H?: Dispatcher | null; ReactCurrentDispatcher?: { current: Dispatcher | null } } | undefined>;

/**
 * Whether a component is rendering: React sets a hooks dispatcher while it does, and
 * outside of rendering none, or one whose hooks all throw (the same function).
 */
function isRendering(): boolean {
  const shared = internals.__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE ??
    internals.__SECRET_INTERNALS_DO_NOT_USE_OR_YOU_WILL_BE_FIRED;
  const dispatcher = shared && ('H' in shared ? shared.H : shared.ReactCurrentDispatcher?.current);
  return !!dispatcher && dispatcher.useState !== dispatcher.useEffect;
}

export const { startQuery, startMutation, startSubscription, startPages, refetch } = createBindings({
  useQuery,
  useClient,
  useState,
  useEffect,
  // Layout effects never run on the server, where React 18 warns about them.
  useLayoutEffect: typeof document === 'undefined' ? useEffect : useLayoutEffect,
  isRendering,
});
