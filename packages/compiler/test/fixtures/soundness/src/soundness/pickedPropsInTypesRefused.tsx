import { Component } from 'react';
import { startQuery, type Todo } from '../graphql';

// A prop typed with some of a schema type's fields (pickedProps.tsx) inside a list, a tuple, a map or a promise, or as a
// class component's props. Each is refused where the field is read and where the data is passed (a class component's only
// at the read); a check that skips library types must leave them so (pickedPropsInTypes.tsx has the shapes that are followed).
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
