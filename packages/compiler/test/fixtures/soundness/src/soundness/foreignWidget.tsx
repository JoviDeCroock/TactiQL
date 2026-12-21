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
