import { startMutation, startQuery, temporaryId } from '../graphql';

// What the list reads, and what an inserted value writes, is selected on the object that takes its place: addTodo's Todo,
// saveTodo's todo (of query data, author: query.viewer, its key). The server's values then replace the value's where the
// list is not asked again. A field with arguments (note) no result carries: its list is asked anyway, and a warning says so.
export function SelectedInserts({ text }: { text: string }) {
  const query = startQuery();
  const mutation = startMutation();
  const todos = query.todos({ limit: 1371 });
  const added = () => mutation.addTodo({ text }, { insert: { into: query.todos({ limit: 1371 }), value: { id: temporaryId(), text, done: false, author: query.viewer } }, refetch: false });
  const saved = () => mutation.saveTodo({ input: { id: 'n', text } }, { insert: { into: query.todos({ limit: 1371 }), value: { id: temporaryId(), text, done: false, author: null }, at: 'end' }, refetch: false });
  const noted = () => mutation.addTodo({ text }, { insert: { into: query.todos({ limit: 1371 }), value: { id: temporaryId(), text, done: false, author: null, note: text } }, refetch: false });
  return [query.viewer?.name, todos.map((todo) => `${todo.text} ${todo.author?.name ?? ''}`).join(' '), added, saved, noted];
}
