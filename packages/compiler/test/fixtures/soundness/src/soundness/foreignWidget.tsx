import { useMemo } from 'react';
import { startQuery } from '../graphql';
import { Widget } from './foreignFactory';

export function List() {
  const todo = startQuery().todo({ id: '1' });
  return todo && <Widget todo={todo} />;
}

// An unresolved component can render ordinary UI without ever receiving schema data.
export function Styled({ width }: { width: number }) {
  return <Widget style={{ width, color: 'red' }} />;
}

export function WithOptions() {
  const todo = startQuery().todo({ id: '2' });
  return <Widget options={{ color: 'red', todo }} />;
}

export function Steps() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  const items = useMemo(() => [{ label: todo.text }], [todo]);
  return <Widget steps={{ current: 1, items }} locale={{ lang: 'en', setLocale: () => undefined }} />;
}

export function NestedData() {
  const todo = startQuery().todos({ limit: 2 })[0]!;
  const rows = useMemo(() => [{ todo }], [todo]);
  const changed = useMemo<unknown[]>(() => [{ label: 'first' }], []);
  changed.push(todo);
  return <>
    <Widget steps={{ rows }} />
    <Widget steps={{ items: changed }} />
    <Widget options={{ get: () => todo }} />
  </>;
}
