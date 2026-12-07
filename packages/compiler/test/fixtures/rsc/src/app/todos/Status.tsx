'use client';
import type { Todo } from '../../graphql';
import { useState } from '../../react';

/** A client component handed a snapshot: its reads are selected in the server's operation. */
export function Status({ todo }: { todo: Todo }) {
  const [open] = useState(false);
  return <p>{todo.done ? "done" : "open"} {open && todo.author?.name}</p>;
}
