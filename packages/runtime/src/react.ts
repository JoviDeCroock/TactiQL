import { useEffect, useState } from 'react';
import { useClient, useQuery } from 'urql';
import { createBindings } from './bindings.ts';

export { Provider } from 'urql';
export type { MutationOptions, OperationArtifact, SubscriptionOptions } from './index.ts';

export const { startQuery, startMutation, startSubscription } = createBindings({ useQuery, useClient, useState, useEffect });
