import { startQuery, type Todo } from '../graphql';

// A component hands its rows by name to the function it was given: given by its name, the function is followed as if
// called with the row; written in place where it is given, it is followed there, its reads in the component's fragment.
function Items(props: { todos: readonly Todo[]; renderItem: (todo: Todo, index: number) => React.JSX.Element }) {
  return <ul>{props.todos.map(props.renderItem)}</ul>;
}

const label = (todo: { text: string }, index: number) => <li key={index}>{todo.text}</li>;
const loose = (todo: any) => <li>{String(todo.done)}</li>;

export function Named() {
  return <Items todos={startQuery().todos({ limit: 3 })} renderItem={label} />;
}

export function InPlace() {
  return <Items todos={startQuery().todos({ limit: 3 })} renderItem={(todo, index) => <li key={index}>{todo.tags.join()}</li>} />;
}

export function Loose() {
  return <Items todos={startQuery().todos({ limit: 3 })} renderItem={loose} />;
}
