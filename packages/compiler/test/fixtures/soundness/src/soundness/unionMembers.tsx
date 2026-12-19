import { startQuery, type Node, type SearchResult, type Todo, type User } from '../graphql';

// Data of a union handed to code out of sight: TACTIQL1007 names the union and the types it can be, and says to type the
// parameter with the fields read of each, or to narrow it where it is passed. Was: "the Todo data" (its first type), and
// "type the parameter with only the fields it reads, like Pick<Todo, 'id' | 'text'>", which a SearchResult is not.
declare function keep(result: SearchResult): void;
export function Whole() {
  const result = startQuery().search({ text: 'a' })[0]!;
  return <button onClick={() => keep(result)}>{result.__typename}</button>;
}
// An interface, as a member of an object: the same. Was: "the Comment data".
declare function keepNode(data: { node: Node | null }): void;
export function Member() {
  const node = startQuery().node({ id: '1' });
  return <button onClick={() => keepNode({ node })}>node</button>;
}
// The two ways out the message gives, followed: the fields read of each type, and the data narrowed where it is passed.
declare function keepPicked(result: Pick<Todo, 'text'> | Pick<User, 'name'>): void;
export function Picked() {
  const result = startQuery().search({ text: 'b' })[0]!;
  return <button onClick={() => keepPicked(result)}>{result.__typename}</button>;
}
declare function keepTodo(todo: Pick<Todo, 'text'>): void;
export function Narrowed() {
  const result = startQuery().search({ text: 'c' })[0]!;
  return <button onClick={() => { if (result.__typename === 'Todo') keepTodo(result); }}>{result.__typename}</button>;
}
