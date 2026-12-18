import { type OptionProps, Select } from 'option-select';
import { startQuery, type Todo } from '../graphql';

// A function of the module given by name to a package's element (react-select's `getOptionLabel`, an `Option`
// component): the package calls it with the rows given beside it, and what it reads is selected on them. Was: silent.
function labelOf(todo: Todo) {
  return todo.author?.name ?? "";
}
function TodoOption(props: OptionProps<Todo>) {
  return <b>{props.data.done ? "x" : ""}</b>;
}
export function Label() {
  const todos = startQuery().todos();
  return <Select options={todos} getOptionLabel={labelOf} />;
}
export function Component() {
  const todos = startQuery().todos();
  return <Select options={todos} getOptionLabel={(todo) => todo.text} Option={TodoOption} />;
}
// Said: nothing beside it carries the data the package may call it with.
export function Nothing() {
  return <Select<Todo> options={[]} getOptionLabel={labelOf} />;
}
