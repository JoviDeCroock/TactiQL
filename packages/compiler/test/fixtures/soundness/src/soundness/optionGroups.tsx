import { Select } from 'option-select';
import { startQuery, type Todo } from '../graphql';

// Options in groups (`{ label, options }`, react-select's): the rows are inside the objects the code makes, and what the
// functions given beside them read is selected on them.
export function Labelled() {
  const todos = startQuery().todos();
  return <Select<Todo> options={[{ label: 'Todos', options: todos }]} getOptionLabel={(todo) => todo.text} />;
}
// Said: nothing beside the groups names a field, and the package reads its default label of each row.
export function Bare() {
  const todos = startQuery().todos();
  return <Select<Todo> options={[{ label: 'Todos', options: todos }]} />;
}
