import { startQuery } from '../graphql';
import { Row as RowA } from './rowsA';
import { Row as RowB } from './rowsB';

/** Rows of two modules whose functions have one name: one document, two parts, two labels. */
export function BothRows() {
  return <ul>{startQuery().todos.map((todo) => (todo.done ? <RowA key={todo.id} todo={todo} /> : <RowB key={todo.id} todo={todo} />))}</ul>;
}
