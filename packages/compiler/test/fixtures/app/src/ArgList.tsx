import { startQuery } from './graphql';
import { ArgBoth } from './ArgBoth';
import { ArgItem } from './ArgItem';
import { ArgProps } from './ArgProps';
import { ArgSection } from './ArgSection';

// A hoisted guard, a literal value and a bare attribute.
export function ArgList(props: { detailed: boolean }) {
  const query = startQuery();
  return query.todos({ limit: 5 }).map((todo) => (
    <ArgItem key={todo.id} todo={todo} showAuthor={props.detailed} comments={5} compact />
  ));
}

// A guard that depends on each row cannot be decided when the query starts: it widens.
export function ArgRows() {
  const query = startQuery();
  return query.todos().map((todo) => <ArgItem key={todo.id} todo={todo} showAuthor={todo.done} />);
}

// Two levels of components, a props.x slot, and a slot used as guard and value.
export function ArgPage(props: { expanded: boolean; count: number; first?: number }) {
  const query = startQuery();
  const todos = query.todos({ limit: 10 });
  return (
    <div>
      <ArgSection todos={todos} expanded={props.expanded} first={props.first} />
      {todos.map((todo) => (
        <div key={todo.id}>
          <ArgProps todo={todo} size={32} withAvatar={props.expanded} />
          <ArgBoth todo={todo} limit={props.count} />
        </div>
      ))}
    </div>
  );
}

// A spread attribute after `showAuthor` may override it, so the guard widens;
// `comments` comes after the spread, so it is known.
export function ArgSpread(props: { extra: { showAuthor?: boolean } }) {
  const query = startQuery();
  const todo = query.todo({ id: '1' });
  return todo && <ArgItem todo={todo} showAuthor={false} {...props.extra} comments={4} />;
}

// The same fragment twice with different guards: both specializations are spread.
export function ArgTwice() {
  const query = startQuery();
  const todo = query.todo({ id: '2' });
  return todo && [<ArgItem key="a" todo={todo} showAuthor />, <ArgItem key="b" todo={todo} />];
}
