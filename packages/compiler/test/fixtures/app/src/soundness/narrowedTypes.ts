import { startQuery, type Node, type SearchResult, type Todo, type User } from '../graphql';

// A predicate or assertion narrowing to a type the value can be is selected through an
// inline fragment; a property that is not schema data reads as usual.
function isUser(x: unknown): x is User {
  return (x as { __typename?: string }).__typename === 'User';
}
function assertTodo(x: Node | null): asserts x is Todo {
  if (x?.__typename !== 'Todo') throw new Error('not a todo');
}
function isTodo(x: SearchResult): x is Todo {
  return x.__typename === 'Todo';
}

export function NodePredicate(id: string) {
  const node = startQuery().node({ id });
  if (isUser(node)) return node.name;
  return node?.id ?? null;
}

export function NodeAssertion(id: string) {
  const node = startQuery().node({ id });
  assertTodo(node);
  return node.text;
}

export function SearchPredicate(text: string) {
  return startQuery().search({ text }).map((result) => (isTodo(result) ? result.text : result.name));
}

export function OwnProperty() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  const named: Todo & { name: string } = { ...todo, name: 'own' };
  return `${named.text} ${named.name}`;
}
