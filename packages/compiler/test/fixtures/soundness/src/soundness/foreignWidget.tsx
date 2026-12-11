import { startQuery } from '../graphql';
import { Widget } from './foreignFactory';

export function List() {
  const todo = startQuery().todo({ id: '1' });
  return todo && <Widget todo={todo} />;
}
