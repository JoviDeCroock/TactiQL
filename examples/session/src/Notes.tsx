import { startMutation, startQuery } from './graphql';
import { viewer } from './session';

/** The main screen: the signed-in user's notes, and a note to add. */
export function Notes() {
  const user = startQuery(viewer);
  const mutation = startMutation();
  return (
    <section>
      <ul>
        {user.notes.map((note) => (
          <li key={note.id}>{note.text}</li>
        ))}
      </ul>
      <button onClick={() => void mutation.addNote({ text: `A note of ${user.name}` })}>Add a note</button>
    </section>
  );
}
