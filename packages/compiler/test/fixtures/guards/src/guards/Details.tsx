import type { Todo } from '../graphql';

/** What each row guards: a field, and a list with arguments. */
export function Details({ todo }: { todo: Todo }) {
  return (
    <div>
      <p>{todo.text}</p>
      {todo.comments({ first: 3 }).map((comment) => <q key={comment.id}>{comment.body}</q>)}
    </div>
  );
}

/** Its guard is a prop the parent passes: kept as a fragment argument (`@include(if: $detailed)`). */
export function Toggled({ todo, detailed }: { todo: Todo; detailed?: boolean }) {
  return <div>{detailed && <Details todo={todo} />}</div>;
}

/** Its guard is its own state: no query can compute it. */
export function OwnState({ todo }: { todo: Todo }) {
  const [open] = useState(false);
  return <div>{open && <Details todo={todo} />}</div>;
}

/** A hook given the object. */
export function useNote(todo: Todo) {
  return todo.note({ locale: 'en' });
}

/** A function given the object. */
export function summary(todo: Todo) {
  return `${todo.text} (${todo.tags.length})`;
}
