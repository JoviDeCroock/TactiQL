import { startQuery, type Todo } from './graphql';

// Reassigned before it is read: the guard no longer holds what the caller passed.
function Flipped({ todo, show }: { todo: Todo; show?: boolean }) {
  show = !show;
  return <span>{show && todo.text}</span>;
}

// A guard on the props object as a whole cannot be bound from JSX attributes.
function Whole(props: { todo: Todo }) {
  return <span>{props && props.todo.id}</span>;
}

function Flag({ todo, on }: { todo: Todo; on?: boolean }) {
  return <span>{on && todo.done}</span>;
}

// Passes its guard on to one of two spreads of the same fragment.
function Pair({ todo, expanded }: { todo: Todo; expanded?: boolean }) {
  return [<Flag key="a" todo={todo} on={expanded} />, <Flag key="b" todo={todo} />];
}

export function Edge(props: { expanded: boolean }) {
  const query = startQuery();
  const todo = query.todo({ id: '3' });
  return (
    todo && (
      <div>
        <Flipped todo={todo} show />
        <Whole todo={todo} />
        <Pair todo={todo} expanded={props.expanded} />
      </div>
    )
  );
}
