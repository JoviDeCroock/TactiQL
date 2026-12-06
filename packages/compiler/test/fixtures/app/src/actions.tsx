import { startMutation, useAction } from './graphql';

// Reads on the awaited result inside the action, and on what `run` resolves to outside it.
export function AddButton({ text }: { text: string }) {
  const mutation = startMutation();
  const [save, saving, error] = useAction(async (value: string) => {
    const todo = await mutation.addTodo({ text: value });
    console.log(todo.text);
    return todo;
  });
  const onClick = async () => {
    const todo = await save(text);
    if (todo) console.log(todo.done);
  };
  return <button disabled={saving} title={error?.message} onClick={onClick}>Add</button>;
}

// The action returns a value read from the result.
export function AddId({ text }: { text: string }) {
  const mutation = startMutation();
  const [add] = useAction(async () => {
    const todo = await mutation.addTodo({ text });
    return todo.id;
  });
  return <button onClick={() => void add()}>Add</button>;
}
