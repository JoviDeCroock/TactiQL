import { useSignal } from '@preact/signals';
import { isRefreshing, startMutation, startQuery } from './graphql';
import { viewer } from './session';

/**
 * The main screen: the signed-in user's notes, asked again every 30 seconds while it is on
 * screen (a note added on another device shows), and a note to add. addNote returns a payload
 * wrapper (`{ note, userErrors }`): a text the server cannot take adds no note, and its
 * message shows next to the field it names. A note added asks the notes again: "Updating…"
 * shows until they are in (`isRefreshing(user)`); the poll's requests do not show it.
 */
export function Notes() {
  const user = startQuery(viewer, { pollInterval: 30_000 });
  const mutation = startMutation();
  const problem = useSignal('');

  async function add(event: SubmitEvent) {
    event.preventDefault();
    const form = event.currentTarget as HTMLFormElement;
    const text = String(new FormData(form).get('text'));
    const result = await mutation.addNote({ text });
    problem.value = result.userErrors.find((error) => error.field === 'text')?.message ?? '';
    if (result.note) form.reset();
  }

  return (
    <section>
      <ul>
        {user.notes.map((note) => (
          <li key={note.id}>{note.text}</li>
        ))}
      </ul>
      {isRefreshing(user) && <p aria-live="polite">Updating…</p>}
      <form onSubmit={add}>
        <input name="text" defaultValue={`A note of ${user.name}`} aria-invalid={problem.value ? 'true' : undefined} />{' '}
        <button>Add a note</button> {problem.value && <span role="alert">{problem.value}</span>}
      </form>
    </section>
  );
}
