import { computed } from '@preact/signals';
import type { Todo } from './graphql';
import { todo } from './queries';

// Plain functions over the live query, run by live.test.ts on what the definition's document fetched.
export function text() {
  return todo.data.value?.text;
}

export function authorName() {
  const { data } = todo;
  return data.peek()?.author?.name;
}

const bodies = computed(() => todo.data.value?.comments({ first: 2 }).map((comment) => comment.body) ?? []);

export function commentBodies() {
  return bodies.value;
}

function describeTodo(value: Todo | undefined) {
  return value ? `${value.text} (${value.done ? 'done' : 'open'}, ${value.tags.length} tags)` : '';
}

export function described() {
  return describeTodo(todo.data.value);
}
