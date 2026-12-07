'use client';
// A client component as the compiler emits it in development: the snapshot prop is wrapped again.
import { createElement } from 'react';
import { guardSnapshot } from '../../src/snapshot.ts';

export function Status({ todo, read = 'text' }) {
  todo = guardSnapshot(todo, 'Status_todo');
  return createElement('p', null, `${todo.text} by ${todo.author.name}: ${todo[read]}`);
}
