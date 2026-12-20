import { get } from 'lodash';
import { startQuery, type Todo } from '../graphql';

// A prop typed with some of a schema type's fields (pickedProps.tsx), taken out of the props object below a function
// written above it that hands the prop on where the compiler does not follow it (a library given a path, JSON.stringify):
// refused as where the use is written below (pickedPropsUnfollowed.tsx), whatever the order.
type Ahead = { todo: Pick<Todo, 'author'> };

function AheadGetRow(props: Ahead) {
  const name = () => String(get(todo, 'author.name'));
  const { todo } = props;
  return <output>{name()}</output>;
}
export function AheadGet() {
  const todo = startQuery().todos({ limit: 71 })[0];
  return todo && <AheadGetRow todo={todo} />;
}

function AheadJsonRow(props: Ahead) {
  function text() {
    return JSON.stringify(todo);
  }
  const { todo } = props;
  return <output>{text()}</output>;
}
export function AheadJson() {
  const todo = startQuery().todos({ limit: 72 })[0];
  return todo && <AheadJsonRow todo={todo} />;
}

function AheadListRow(props: Ahead) {
  const names = () => [todo].map((row) => String(get(row, 'author.name')));
  const { todo } = props;
  return <output>{names().join(',')}</output>;
}
export function AheadList() {
  const todo = startQuery().todos({ limit: 73 })[0];
  return todo && <AheadListRow todo={todo} />;
}

function AheadRenamedRow(props: Ahead) {
  const name = () => String(get(item, 'author.name'));
  const { todo: item } = props;
  return <output>{name()}</output>;
}
export function AheadRenamed() {
  const todo = startQuery().todos({ limit: 74 })[0];
  return todo && <AheadRenamedRow todo={todo} />;
}
