import { startQuery, type Todo } from '../graphql';

// A row that asks its object again, rendered for every item of a list: noted (TACTIQL1349) through map, flatMap, Array.from (QA13).
function Row({ todo }: { todo: Todo }) {
  return <b>{startQuery(todo).text}</b>;
}

export function FromMap() {
  return <>{startQuery().todos({}).map((todo) => <Row todo={todo} />)}</>;
}

export function FromFlatMap() {
  return <>{startQuery().todos({}).flatMap((todo) => [<Row todo={todo} />])}</>;
}

export function FromArray() {
  return <>{Array.from(startQuery().todos({}), (todo) => <Row todo={todo} />)}</>;
}
