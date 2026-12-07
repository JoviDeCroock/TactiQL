'use client';
import type { Todo } from '../../graphql';
import { use } from 'react';

/** Reads the promise a server component started (React's streaming pattern): use() waits for it. */
export function Reader({ todo }: { todo: Promise<Todo | null> }) {
  const value = use(todo);
  return <p>{value?.text}: {value?.author?.name}</p>;
}
