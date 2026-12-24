import { startMutation, startQuery, temporaryId } from './graphql';

// One mutation call per scenario, without a patch: an optimistic value, an insert, a remove,
// the rule alone, a list result, a result that moves a link, and the refetch a call can give
// (an insert with refetch: false included).
export function Calls({ out }: { out: Record<string, unknown> }) {
  const query = startQuery();
  const mutation = startMutation();
  out.optimistic = () => mutation.setDone({ id: 't1', done: true }, { optimistic: { id: 't1', done: true } });
  out.plain = () => mutation.rename({ id: 't1', text: 'renamed' });
  out.insert = () => mutation.addTodo({ text: 'new' }, { insert: { into: query.todos({ limit: 3 }), value: { id: temporaryId(), text: 'new', done: false } } });
  out.added = () => mutation.addTodo({ text: 'plain' });
  out.remove = () => mutation.deleteTodo({ id: 't2' }, { remove: { __typename: 'Todo', id: 't2' } });
  out.removed = () => mutation.deleteTodo({ id: 't2' }, { refetch: false });
  out.all = () => mutation.setAll({ done: true });
  out.moved = () => mutation.assign({ id: 't1', author: 'u2' });
  out.quiet = () => mutation.setDone({ id: 't1', done: true }, { optimistic: { id: 't1', done: true }, refetch: false });
  out.typed = () => mutation.rename({ id: 't3', text: 'typed' }, { refetch: ['Todo'] });
  // A union result: narrowed to Todo, it carries what other queries read of the todo; not
  // narrowed, only its key.
  out.narrowed = async () => {
    const result = await mutation.retitle({ id: 't1', text: 'retitled' });
    return result.__typename === 'Todo' ? result.text : result.reason;
  };
  out.unnarrowed = () => mutation.star({ id: 't1' });
  // refetch: false with an insert: the todo the server returns takes the row's place, and the list is not asked.
  // refetch: [] with an insert: the list is asked to confirm the row.
  out.insertNone = () => mutation.addTodo({ text: 'none' }, { insert: { into: query.todos({ limit: 3 }), value: { id: temporaryId(), text: 'none', done: false } }, refetch: [] });
  out.insertQuiet = () => mutation.addTodo({ text: 'kept' }, { insert: { into: query.todos({ limit: 3 }), value: { id: temporaryId(), text: 'kept', done: false } }, refetch: false });
  // The list the insert goes to, as the component shows it.
  return query.todos({ limit: 3 }).map((todo) => todo.text).join(' ');
}
