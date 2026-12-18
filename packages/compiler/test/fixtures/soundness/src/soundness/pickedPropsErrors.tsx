import { startQuery, type SearchResult, type Todo, type User } from '../graphql';

type Picked = Pick<Todo, 'text' | 'author'>;

// Out of sight, the type is all there is: its object field is the whole User, which says none of the fields read of it.
// TACTIQL1007 names that field. Was: "the User data passed as todo", with no word of `author`.
declare function save(todo: Picked): void;
export function Saved() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  return <button onClick={() => save(todo)}>{todo.id}</button>;
}
// A type of the project's own holding the data deeper: no fragment, and TACTIQL1001 says to type the parameter, not to
// receive the data as a parameter (it is one). Was: "Receive the data as a parameter", and at the element "only named
// functions do" of a named one.
function Row({ todo }: { todo: { text: string; author: User | null } }) {
  return <li>{todo.text} {todo.author?.name}</li>;
}
export function Structural() {
  const todo = startQuery().todos({ limit: 2 })[0]!;
  return <Row todo={todo} />;
}
// The rest of the data, typed by all but its id: the type includes `note`, which takes arguments, so no plain read of it
// can be selected. One TACTIQL1016 naming the field and the Omit. Was: TACTIQL1007 naming User data, and TACTIQL1016.
function ShowRest({ todo }: { todo: Omit<Todo, 'id'> }) {
  return <li>{todo.text} {todo.author?.name}</li>;
}
export function RestPassed() {
  const { id: _id, ...rest } = startQuery().todos({ limit: 3 })[0]!;
  return <ShowRest todo={rest} />;
}
// A member of a union, out of sight: a Pick of one of its types is no fix, so TACTIQL1007 does not give that one.
declare function keepResult(data: { result: SearchResult }): void;
export function UnionMember() {
  const result = startQuery().search({ text: 'a' })[0]!;
  return <button onClick={() => keepResult({ result })}>{result.__typename}</button>;
}
// The same with no object field left in the Omit (no fragment, the type is all there is): said where it is checked.
function ShowText({ todo }: { todo: Omit<Todo, 'id' | 'author' | 'comments'> }) {
  return <li>{todo.text}</li>;
}
export function TextPassed() {
  const { id: _id, ...rest } = startQuery().todos({ limit: 4 })[0]!;
  return <ShowText todo={rest} />;
}
