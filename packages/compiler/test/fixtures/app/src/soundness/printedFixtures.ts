import type { Node, SearchResult, Todo } from '../graphql';

// What `tactiql print --fixture` prints for these must render them (fixtures.test.ts).

function Leaf(item: Todo) {
  return item.text;
}

// The same fragment at two paths: each gets its fields.
export function Repeat(item: Todo) {
  return [Leaf(item), Leaf(item.author!.todos[0]!)];
}

// A union and an interface, read by their typename: printed as one object type, with its fields.
export function Union(item: SearchResult) {
  return item.__typename === 'Todo' ? item.text : item.name;
}

export function Interface(item: Node) {
  return item.__typename === 'Todo' ? item.text : item.name;
}

export function Conditional(item: Todo, show: boolean) {
  return show ? item.comments({ first: 3 }).map((comment) => comment.author.name) : [];
}

function Child(item: Todo, first: number) {
  return item.comments({ first }).map((comment) => comment.body);
}

export function Parent(item: Todo, first: number) {
  return Child(item, first);
}
