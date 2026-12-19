import Select from 'react-select';
import { useCombobox, useSelect } from 'downshift';
import { startQuery, type Todo } from '../graphql';
export { __React, __ReactDOM } from './_rt';

// react-select with the rows as options: getOptionLabel and getOptionValue (menu open, so options render).
export function ReactSelectRows() {
  const todos = startQuery().todos({ limit: 2 });
  return <Select options={todos} getOptionLabel={(todo) => todo.text} getOptionValue={(todo) => todo.id} menuIsOpen />;
}

// react-select, the docs' first example: options of { value, label } made from the rows.
export function ReactSelectMapped() {
  const todos = startQuery().todos({ limit: 2 });
  const options = todos.map((todo) => ({ value: todo.id, label: todo.text }));
  return <Select options={options} menuIsOpen />;
}

// react-select with the rows as options and no getters: it reads label and value of each.
export function ReactSelectDefault() {
  const users = startQuery().todos({ limit: 2 }).map((todo) => todo.author!);
  return <Select options={users} formatOptionLabel={(user) => user.name} menuIsOpen />;
}

// downshift useCombobox, the docs' first example: items and itemToString.
export function DownshiftCombobox() {
  const todos = startQuery().todos({ limit: 2 });
  const { getMenuProps, getItemProps, getInputProps } = useCombobox({ items: [...todos], itemToString: (todo) => (todo ? todo.text : ''), isOpen: true });
  return (
    <div>
      <input {...getInputProps()} />
      <ul {...getMenuProps()}>{todos.map((todo, index) => <li key={todo.id} {...getItemProps({ item: todo, index })}>{todo.author?.name}</li>)}</ul>
    </div>
  );
}

// downshift useSelect with a selected item shown by itemToString.
export function DownshiftSelect() {
  const todos = startQuery().todos({ limit: 2 });
  const { getToggleButtonProps, getMenuProps, selectedItem } = useSelect<Todo>({ items: [...todos], itemToString: (todo) => todo?.tags.join(', ') ?? '', initialSelectedItem: todos[0]! });
  return <div><button {...getToggleButtonProps()}>{selectedItem ? selectedItem.done ? 'x' : 'o' : ''}</button><ul {...getMenuProps()} /></div>;
}
