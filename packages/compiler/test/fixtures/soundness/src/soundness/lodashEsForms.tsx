import { countBy, groupBy, keyBy, orderBy, partition, sortBy } from 'lodash-es';
import { startQuery, type Todo } from '../graphql';

// The same rule on @types/lodash-es, and a record whose values are schema data: its keys are strings the code made, its
// values the todos, so reading them reads the todos' fields (no TACTIQL1351).
export function SortBy() {
  return sortBy(startQuery().todos({ limit: 2 }), 'text').map((todo) => todo.id);
}

export function OrderBy() {
  return orderBy(startQuery().todos({ limit: 2 }), ['done'], ['desc']).map((todo) => todo.id);
}

export function KeyByKeys() {
  return Object.keys(keyBy(startQuery().todos({ limit: 2 }), 'text'));
}

function Filters({ todos }: { todos: readonly Todo[] }) {
  const byAuthor = groupBy(todos, (todo) => todo.author?.name);
  return Object.entries(byAuthor).map(([name, values]) => (
    <fieldset key={name}>
      {values.map(({ id, text }) => <label key={id}>{text}</label>)}
    </fieldset>
  ));
}

export function Grouped() {
  return <Filters todos={startQuery().todos({ limit: 2 })} />;
}

export function Counted() {
  return Object.entries(countBy(startQuery().todos({ limit: 2 }), 'done')).join();
}

export function Parted() {
  const [done, open] = partition(startQuery().todos({ limit: 2 }), 'done');
  return done.map((todo) => todo.text).concat(String(open.length));
}

export function KeyedValues() {
  return Object.values(keyBy(startQuery().todos({ limit: 2 }), 'text')).map((todo) => todo.tags.join());
}

export function ObjectGroupBy() {
  return Object.entries(Object.groupBy(startQuery().todos({ limit: 2 }), (todo) => String(todo.done))).map(([key, todos]) => key + (todos ?? []).map((todo) => todo.text).join());
}

export function MapGroupBy() {
  return [...Map.groupBy(startQuery().todos({ limit: 2 }), (todo) => todo.done).entries()].map(([key, todos]) => key + todos.map((todo) => todo.text).join());
}

export function Reduced() {
  const byDone = startQuery().todos({ limit: 2 }).reduce<Record<string, Todo[]>>((record, todo) => {
    (record[String(todo.done)] ??= []).push(todo);
    return record;
  }, {});
  return Object.entries(byDone).map(([key, todos]) => key + todos.map((todo) => todo.text).join());
}
