'use client';
import { startQuery } from '../../../graphql';
import { slowOpenTodos } from '../../../queries';

export function OpenList() {
  return <ul id="open">{startQuery(slowOpenTodos).map((todo) => <li key={todo.id}>{todo.text}</li>)}</ul>;
}
