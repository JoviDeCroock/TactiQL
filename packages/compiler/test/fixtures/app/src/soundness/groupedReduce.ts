import { startQuery, type Todo } from '../graphql';

// A group-by written with reduce, copying the accumulator into the object it returns (flows/fill.ts d6): its values are
// lists of the items, and reads on one group, on every group and on a group picked by a key select. The same reads on
// Object.groupBy and Map.groupBy.
export function OneGroup() {
  const grouped = startQuery().todos({ limit: 3 }).reduce(
    (acc, todo) => ({ ...acc, [String(todo.done)]: [...(acc[String(todo.done)] ?? []), todo] }),
    {} as Record<string, Todo[]>,
  );
  return grouped['false']?.map((todo) => todo.text);
}
export function EveryGroup() {
  const grouped = startQuery().todos({ limit: 3 }).reduce(
    (acc, todo) => ({ ...acc, [String(todo.done)]: [...(acc[String(todo.done)] ?? []), todo] }),
    {} as Record<string, Todo[]>,
  );
  return Object.values(grouped).flat().map((todo) => todo.author?.name);
}
export function ByKey(key: string) {
  const grouped = startQuery().todos({ limit: 3 }).reduce<Record<string, Todo[]>>(
    (acc, todo) => ({ ...acc, [todo.done ? 'yes' : 'false']: [...(acc[todo.done ? 'yes' : 'false'] ?? []), todo] }),
    {},
  );
  return grouped[key]?.[0]?.text;
}
export function GroupBy() {
  const grouped = Object.groupBy(startQuery().todos({ limit: 3 }), (todo) => String(todo.done));
  return [grouped['false']?.map((todo) => todo.text), Object.values(grouped).flat().map((todo) => todo!.author?.name)];
}
export function MapGroupBy() {
  const grouped = Map.groupBy(startQuery().todos({ limit: 3 }), (todo) => todo.done);
  return [grouped.get(false)?.map((todo) => todo.text), [...grouped.values()].flat().map((todo) => todo.author?.name)];
}
// The accumulator also handed to a function of the project that keeps it, where nothing puts other data in.
const kept: Record<string, Todo[]>[] = [];
function keep(groups: Record<string, Todo[]>) {
  kept.push(groups);
}
export function Kept() {
  const grouped = startQuery().todos({ limit: 3 }).reduce(
    (acc, todo) => {
      keep(acc);
      return { ...acc, [String(todo.done)]: [...(acc[String(todo.done)] ?? []), todo] };
    },
    {} as Record<string, Todo[]>,
  );
  return grouped['false']?.map((todo) => todo.text);
}
