'use client';
import { useState, type FormEvent } from 'react';
import { startMutation, startPages, temporaryId } from '../../graphql';
import { inbox } from '../../queries';

/**
 * Another client component: the new todo shows at the top of the inbox at once (the feed
 * Inbox shows; the same definition and argument are one feed), with every field Inbox
 * reads, until the server answers.
 */
export function Compose() {
  const feed = startPages(inbox);
  const mutation = startMutation();
  const [status, setStatus] = useState('');

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const text = String(new FormData(form).get('text')).trim();
    form.reset();
    setStatus('Sending…');
    try {
      const todo = await mutation.addTodo({ text }, { insert: { into: feed, value: { id: temporaryId(), text } } });
      setStatus(`Added “${todo.text}”`);
    } catch (error) {
      setStatus(`Could not add it: ${(error as Error).message}`);
    }
  }

  return (
    <form id="compose" onSubmit={onSubmit}>
      <input name="text" placeholder="New todo" required /> <button>Add</button> <output id="compose-status">{status}</output>
    </form>
  );
}
