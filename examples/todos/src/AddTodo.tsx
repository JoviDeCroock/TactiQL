import { useState, type FormEvent } from 'react';
import { startMutation } from './graphql';

export function AddTodo() {
  const mutation = startMutation();
  const [status, setStatus] = useState('');

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const text = String(new FormData(form).get('text'));
    // Arguments are evaluated right here, when the mutation runs.
    const todo = await mutation.addTodo({ text: text.trim() });
    // What is read from the result is what the mutation selects.
    setStatus(`Added “${todo.text}” for ${todo.author.name}`);
    form.reset();
  }

  return (
    <form onSubmit={onSubmit}>
      <input name="text" placeholder="What needs doing?" required /> <button>Add</button> <output>{status}</output>
    </form>
  );
}
