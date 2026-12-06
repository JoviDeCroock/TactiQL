import { useEffect, useState } from 'preact/hooks';
import { useClient, useQuery } from '@urql/preact';
import { createBindings } from './bindings.ts';

export { Provider } from '@urql/preact';
export type { MutationOptions, OperationArtifact, SubscriptionOptions } from './index.ts';

export const { startQuery, startMutation, startSubscription } = createBindings({ useQuery, useClient, useState, useEffect });
