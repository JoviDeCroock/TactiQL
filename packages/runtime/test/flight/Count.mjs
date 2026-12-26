'use client';
// Live data in a client component: the definition, which <Hydrate> sent the result of.
import { startQuery } from '../../src/react.ts';
import { todosOf } from './definitions.mjs';

export function Count({ limit }) {
  return startQuery(todosOf, limit)
    .map((todo) => todo.text)
    .join(' ');
}
