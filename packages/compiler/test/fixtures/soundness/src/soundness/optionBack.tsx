import { components, type OptionProps, Select } from 'option-select';
import { Item } from 'option-other';
import { startQuery, type Todo } from '../graphql';

// Props a package hands an `Option` component, spread back into the same package's `components.Option`: the package
// holds the data already, and what the component reads of it is selected. Was: TACTIQL1007 at each spread.
function TodoOption(props: OptionProps<Todo>) {
  return <components.Option {...props}>{props.data.author?.name}</components.Option>;
}
export function Named() {
  const todos = startQuery().todos();
  return <Select options={todos} getOptionLabel={(todo) => todo.text} Option={TodoOption} />;
}
export function Inline() {
  const todos = startQuery().todos();
  return <Select options={todos} getOptionLabel={(todo) => todo.text} Option={(props) => <components.Option {...props}>{props.data.done ? 'x' : ''}</components.Option>} />;
}

// Said: the same props spread into another package's element, which may read anything of the data.
export function Elsewhere() {
  const todos = startQuery().todos();
  return <Select options={todos} getOptionLabel={(todo) => todo.text} Option={(props) => <Item {...props} />} />;
}
// Said: a function the module renders itself, whose props are then the module's (`<Rendered data={todo} />`), and one it
// exports, which another module may render so.
function Rendered(props: OptionProps<Todo>) {
  return <components.Option {...props}>{props.data.text}</components.Option>;
}
export function Renders() {
  const todo = startQuery().todos()[0]!;
  return <Rendered data={todo} label="x" />;
}
export function Exported(props: OptionProps<Todo>) {
  return <components.Option {...props}>{props.data.text}</components.Option>;
}
