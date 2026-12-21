import { startQuery } from '../graphql';
import { RowFactory, type Row } from './rowFactory';

function Card({ row }: { row: Row }) {
  return <i>{row.id}</i>;
}

export function Plain() {
  const props = { row: RowFactory.make().build() };
  return <Card {...props} />;
}

export function Caption() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  return RowFactory.make().captionFor(todo);
}
