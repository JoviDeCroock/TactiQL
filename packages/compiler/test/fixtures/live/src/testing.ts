import { signal, type ReadonlySignal } from '@preact/signals';
import { mock } from '@tactiql/runtime/testing';
import type { Todo } from './graphql';

/** What a component that takes the signal of a live query's data (`todo.data`) reads. */
export function summary(data: ReadonlySignal<Todo | undefined>) {
  const todo = data.value;
  return todo ? `${todo.text}: ${todo.comments({ first: 3 }).length} comments` : 'Loading';
}

// A test gives it a fixture in a signal.
const fixture = signal(mock<Todo>({ text: 'Write tests', comments: ({ first }: { first: number }) => Array.from({ length: first }, () => ({})) }));

export function rendered() {
  return summary(fixture);
}
