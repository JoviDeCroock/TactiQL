import { Component, type HTMLAttributes } from 'react';
import type { Tagged } from 'acme-table';
import { startQuery, type Todo } from '../graphql';

// A prop typed with some of a schema type's fields (pickedProps.tsx) inside a list, a tuple, a map or a promise, as a
// class component's props, or beside a library's HTMLAttributes (an interface that extends them, an intersection with
// them: more members than are looked into). Each is refused where the field is read and where the data is passed; a
// check that skips library types must leave them so (pickedPropsInTypes.tsx has the shapes that are followed).
type Picked = Pick<Todo, 'text' | 'author'>;

function ListedRows({ todos }: { todos: ReadonlyArray<Picked> }) {
  return <ul>{todos.map((todo) => <li key={todo.text}>{todo.text}{todo.author?.name}</li>)}</ul>;
}
export function ReadonlyListed() {
  const todos = startQuery().todos({ limit: 34 });
  return <ListedRows todos={todos.slice(0, 1)} />;
}

function PairRow({ pair }: { pair: readonly [Picked, number] }) {
  return <li>{pair[0].text}{pair[0].author?.name}</li>;
}
export function Paired() {
  const todo = startQuery().todos({ limit: 35 })[0]!;
  return <PairRow pair={[todo, 1]} />;
}

function MappedRow({ byText }: { byText: ReadonlyMap<string, Picked> }) {
  const todo = byText.get('todo 1');
  return <li>{todo?.text}{todo?.author?.name}</li>;
}
export function Mapped() {
  const todo = startQuery().todos({ limit: 36 })[0]!;
  return <MappedRow byText={new Map([[todo.text, todo]])} />;
}

async function PromisedRow({ todo }: { todo: Promise<Picked> }) {
  const resolved = await todo;
  return <li>{resolved.text}{resolved.author?.name}</li>;
}
export function Promised() {
  const todo = startQuery().todos({ limit: 37 })[0]!;
  return <PromisedRow todo={Promise.resolve(todo)} />;
}

class ClassRow extends Component<{ todo: Picked }> {
  render() {
    const { todo } = this.props;
    return <li>{todo.text}{todo.author?.name}</li>;
  }
}
export function Classed() {
  const todo = startQuery().todos({ limit: 38 })[0]!;
  return <ClassRow todo={todo} />;
}

interface ExtendingProps extends HTMLAttributes<HTMLLIElement> {
  todo: Picked;
}
function ExtendingRow({ todo, ...rest }: ExtendingProps) {
  return <li {...rest}>{todo.text}{todo.author?.name}</li>;
}
export function Extending() {
  const todo = startQuery().todos({ limit: 39 })[0]!;
  return <ExtendingRow todo={todo} title="row" />;
}

function IntersectedRow({ todo, ...rest }: HTMLAttributes<HTMLLIElement> & { todo: Picked & Tagged }) {
  return <li {...rest}>{todo.text}{todo.author?.name}{todo.tag}</li>;
}
export function Intersected() {
  const todo = startQuery().todos({ limit: 40 })[0]!;
  return <IntersectedRow todo={todo} title="row" />;
}
