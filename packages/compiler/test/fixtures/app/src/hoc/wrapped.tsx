import { startQuery, type Todo } from '../graphql';

function Item({ todo }: { todo: Todo }) {
  return <li>{todo.text}</li>;
}

function Done({ todo }: { todo: Todo }) {
  return <input type="checkbox" checked={todo.done} />;
}

// An app HOC whose body is visible: renders its argument with the same props.
function withLogging<P extends object>(Inner: ComponentType<P>) {
  return function Logged(props: P) {
    return <section><Inner {...props} /></section>;
  };
}

const Guarded = withErrorBoundary(Item);
const Memoized = memo(Item);
const Forwarded = forwardRef((props: { todo: Todo }) => <Item todo={props.todo} />);
const Logged = withLogging(Done);

export function List() {
  const todos = startQuery().todos();
  return todos.map((todo) => [<Guarded todo={todo} />, <Memoized todo={todo} />, <Forwarded todo={todo} />, <Logged todo={todo} />]);
}
