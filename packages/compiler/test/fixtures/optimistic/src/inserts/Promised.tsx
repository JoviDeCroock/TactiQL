import { startMutation, startQuery, temporaryId } from '../graphql';

// refetch: false beside an insert: the list is not asked where the result has an object to take
// the row's place (addTodo's Todo, saveTodo's todo); asked anyway, with a warning, where it has none.
export function Promised({ text }: { text: string }) {
  const query = startQuery();
  const mutation = startMutation();
  const todos = query.todos({ limit: 1360 });
  const kept = () => mutation.addTodo({ text }, { insert: { into: query.todos({ limit: 1360 }), value: { id: temporaryId(), text } }, refetch: false });
  const wrapped = () => mutation.saveTodo({ input: { id: 'n', text } }, { insert: { into: query.todos({ limit: 1360 }), value: { id: temporaryId(), text }, at: 'end' }, refetch: false });
  const many = () => mutation.addTodos({ texts: [text] }, { insert: { into: query.todos({ limit: 1360 }), value: { id: temporaryId(), text } }, refetch: false });
  const flag = () => mutation.deleteTodo({ id: 'x' }, { insert: { into: query.todos({ limit: 1360 }), value: { id: temporaryId(), text } }, refetch: false });
  return [todos.map((todo) => todo.text).join(' '), kept, wrapped, many, flag];
}
