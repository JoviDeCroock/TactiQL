import { useState } from 'preact/hooks';
import { startMutation } from './graphql';

export function AddTodo() {
  const mutation = startMutation();
  const [added, setAdded] = useState<string>();

  async function onSubmit(event: SubmitEvent) {
    event.preventDefault();
    const form = event.currentTarget as HTMLFormElement;
    const text = String(new FormData(form).get('text') ?? '');
    const todo = await mutation.addTodo({ text: text.trim() });
    setAdded(`Added “${todo.text}” for ${todo.author.name}`);
    form.reset();
  }

  return (
    <form onSubmit={onSubmit}>
      <input name="text" placeholder="What needs doing?" required /> <button>Add</button> {added}
    </form>
  );
}
