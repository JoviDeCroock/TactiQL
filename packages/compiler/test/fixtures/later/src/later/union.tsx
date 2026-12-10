import { Later, startQuery, type SearchResult, type Todo } from '../graphql';

function Result({ item }: { item: SearchResult }) {
  return item.__typename === 'Todo' ? <b>{item.text}</b> : <b>{item.name}</b>;
}

// The keys of each member come with the first part.
export function Union() {
  const item = startQuery().result;
  return item && <Later pending="waiting"><Result item={item} /></Later>;
}

function TodoText({ todo }: { todo: Todo }) {
  return <b>{todo.text}</b>;
}

// A member's fragment deferred on the union: its keys come with the first part too.
export function Member() {
  const item = startQuery().result;
  return item && item.__typename === 'Todo' && <Later pending="waiting"><TodoText todo={item} /></Later>;
}
