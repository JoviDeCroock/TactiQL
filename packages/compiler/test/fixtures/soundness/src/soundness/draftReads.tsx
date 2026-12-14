import { produce, proxy, useSnapshot } from 'draft-kit';
import { startQuery } from '../graphql';

// A read through the draft is a read of the data (a write selects the field too, as a write to a copy of the data does).
// Was: nothing selected for the draft's reads.
export function Trimmed() {
  const todo = startQuery().todos()[0]!;
  const next = produce(todo, (draft) => {
    draft.text = draft.text.trim();
    if (draft.author) draft.author.name = draft.author.name.toUpperCase();
  });
  return <p>{next.done ? 'done' : ''}</p>;
}
export function Written() {
  const todo = startQuery().todos()[0]!;
  const next = produce(todo, (draft) => {
    draft.text = 'new';
  });
  return <p>{next.done ? 'done' : ''}</p>;
}
// Said: a snapshot hook keeps what it is given across renders, as other hooks of a package that hand it back do. Was:
// nothing said of the read (TACTIQL1007 at `proxy`, a function declared without a body here, stays).
export function Snapped() {
  const todos = startQuery().todos();
  const local = useMemo(() => proxy({ todos }), [todos]);
  const snap = useSnapshot(local);
  return <p>{snap.todos[0]?.text}</p>;
}
