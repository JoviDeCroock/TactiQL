'use client';
import type { Todo } from '../../graphql';
import { use } from 'react';

/** Kept where the compiler cannot follow it: use() of it is reported, naming the promise. */
const waiting = new Map<string, Promise<Todo | null>>();

export function Stored({ id }: { id: string }) {
  const value = use(waiting.get(id)!);
  return <p>{value?.text}</p>;
}

/** A promise mapped with .then() in the server component: what the callback returns is followed. */
export function Mapped({ author }: { author: Promise<Todo['author']> }) {
  const value = use(author);
  return <p>{value?.name}</p>;
}
