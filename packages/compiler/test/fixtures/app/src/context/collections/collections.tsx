import { createContext, useContext } from 'react';
import { startQuery, type Todo } from '../../graphql';

// A Map, a Set or a record keyed by strings is not followed: each reader is an error that says so.
const ById = createContext<Map<string, Todo> | null>(null);
const All = createContext<Set<Todo> | null>(null);
const Keyed = createContext<Record<string, Todo> | null>(null);

function FromMap() {
  return <i>{useContext(ById)?.get('t1')?.text}</i>;
}
function FromSet() {
  return <i>{[...(useContext(All) ?? [])].map((todo) => todo.text)}</i>;
}
function FromRecord() {
  return <i>{useContext(Keyed)?.t1?.text}</i>;
}

export function Collections() {
  const todos = startQuery().todos({ limit: 2 });
  return (
    <ById value={new Map(todos.map((todo) => [todo.id, todo] as const))}>
      <All value={new Set(todos)}>
        <Keyed value={Object.fromEntries(todos.map((todo) => [todo.id, todo]))}>
          <FromMap />
          <FromSet />
          <FromRecord />
        </Keyed>
      </All>
    </ById>
  );
}
