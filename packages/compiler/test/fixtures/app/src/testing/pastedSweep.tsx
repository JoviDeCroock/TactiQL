import { mock } from '@tactiql/runtime/testing';
import { startMutation, useAction, type Todo, type User } from '../graphql';

// Pasted fixtures given to components that group what they get and read it through a
// registry's callbacks, a value every query computes passed on as an argument, and an
// action: each selects nothing, and the components compile.
const columns = [
  { title: 'Text', cell: (todo: Todo) => todo.text },
  { title: 'Author', cell: (todo: Todo) => todo.author?.name },
];
const SIZES = { avatar: 40 as number };
function Avatar({ user, size }: { user: User; size: number }) {
  return <img src={user.avatar({ size: size * 2 }) ?? ''} />;
}

export function PastedGrouped({ todos }: { todos: readonly Todo[] }) {
  const mutation = startMutation();
  const [remove] = useAction((todo: Todo) => mutation.deleteTodo({ id: todo.done ? todo.id : '' }, { refetch: false }));
  const groups = new Map<boolean, Todo[]>();
  for (const todo of todos) {
    const list = groups.get(todo.done) ?? [];
    groups.set(todo.done, list);
    list.push(todo);
  }
  return (
    <ul>
      {[...groups.values()].flat().map((todo) => (
        <li onClick={() => remove(todo)}>
          {columns.map(({ cell }) => String(cell(todo)))}
          {todo.author && <Avatar user={todo.author} size={SIZES.avatar} />}
        </li>
      ))}
    </ul>
  );
}

// An empty list as the prop: its methods are no callbacks it holds (was TACTIQL1055 naming "concat").
export function PastedPlain({ todos }: { todos: readonly Todo[] }) {
  return <ul>{todos.map((todo) => <li>{todo.text}</li>)}</ul>;
}

export const pasted = [
  <PastedGrouped todos={[mock<Todo>({ text: 'a', done: false, id: '1', author: { name: 'name', avatar: () => 'x' } })]} />,
  <PastedGrouped todos={[]} />,
  <PastedPlain todos={[]} />,
];
