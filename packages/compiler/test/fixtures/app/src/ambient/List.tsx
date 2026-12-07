import { startQuery } from '../graphql';
import { Row } from './Row';

export function List() {
  return startQuery().todos({ limit: 2 }).map((todo) => <Row todo={todo} />);
}
