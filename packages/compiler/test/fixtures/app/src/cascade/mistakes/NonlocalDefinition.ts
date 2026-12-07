import { signal } from '@preact/signals';
import { startQuery, startPages, startMutation, startSubscription, refetch, errorsOf, defineQuery, connect, type Todo, type Client } from '../../graphql';
const count = signal(3);
export const NonlocalDefinition = defineQuery((q) => q.todos({ limit: count.value })); // mistake
