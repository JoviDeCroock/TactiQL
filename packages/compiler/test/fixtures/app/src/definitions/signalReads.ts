import { computed, signal } from '@preact/signals';
import { defineQuery } from '../graphql';

const limit = signal(10);
const doubled = computed(() => limit.value * 2);
const shown = signal(false);

// Signals are state: known in a component when its query starts, but a definition runs
// outside components, from its argument and module constants alone (TACTIQL1092).
export const byValue = defineQuery((query) => query.todos({ limit: limit.value }));
export const byPeek = defineQuery((query) => query.todos({ limit: doubled.peek() }));
export const byGuard = defineQuery((query) => (shown.value ? query.viewer : null));
export const inExpression = defineQuery((query, page: number) => query.todos({ limit: limit.value * page }));
// A signal passed as the argument is the argument.
export const fromArgument = defineQuery((query, size: { readonly value: number }) => query.todos({ limit: size.value }));
