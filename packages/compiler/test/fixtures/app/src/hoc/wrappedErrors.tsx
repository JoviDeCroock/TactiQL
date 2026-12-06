import { startQuery, type Todo } from '../graphql';

function Item({ todo }: { todo: Todo }) {
  return <li>{todo.text}</li>;
}

// Adds a prop: not the same props, so not seen through.
function withTitle<P extends object>(Inner: ComponentType<P & { title: string }>) {
  return (props: P) => <Inner {...props} title="x" />;
}

const Connected = connect(Item);
const Titled = withTitle(Item);

export function List() {
  const todos = startQuery().todos();
  return todos.map((todo) => [<Connected todo={todo} />, <Titled todo={todo} />]);
}
