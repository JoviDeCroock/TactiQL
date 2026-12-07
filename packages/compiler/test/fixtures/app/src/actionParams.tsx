import { startMutation, startQuery, useAction, defineQuery, type Todo } from './graphql';

const list = defineQuery((query) => query.todos({}));

// An action whose parameter is schema data: what it reads of it is read where `run` is called.
export function Toggles() {
  const todos = startQuery(list, undefined);
  const mutation = startMutation();
  const [toggle] = useAction(async (todo: Todo) => {
    await mutation.updateTodo({ input: { id: todo.id, text: `${todo.text}!` } });
  });
  return todos.map((todo) => <button onClick={() => void toggle(todo)}>Toggle</button>);
}

function Row({ todo, onSave }: { todo: Todo; onSave: (todo: Todo) => void }) {
  return <button onClick={() => onSave(todo)}>{todo.done ? 'done' : 'open'}</button>;
}

// `run` handed to a child as a callback prop: what the action reads is read where the child calls it.
export function Saves() {
  const todos = startQuery(list, undefined);
  const mutation = startMutation();
  const [save] = useAction((todo: Todo) => mutation.updateTodo({ input: { id: todo.id, text: todo.text.trim() } }));
  return todos.map((todo) => <Row todo={todo} onSave={save} />);
}
