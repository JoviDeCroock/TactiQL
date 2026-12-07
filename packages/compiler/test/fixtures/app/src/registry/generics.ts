import { startQuery, type Todo } from '../graphql';

// Whether a generic type of the project holds data of its type argument is read off its
// structure: a property, an element, an index signature or what a method returns.

/** Consumes a `Todo`: it holds none. */
interface Formatter<Row> {
  label: string;
  format: (row: Row) => string;
}

/** Holds one, in a property, or behind a method. */
interface Holder<Row> {
  value: Row;
}
interface Getter<Row> {
  get(): Row;
}

function applyFormat(formatter: Formatter<Todo>, todo: Todo) {
  return formatter.label + formatter.format(todo);
}

/** A formatter written here, handed on with the data: only the data is fetched. */
export function Formatted() {
  const todo = startQuery().todo({ id: '1' })!;
  const formatter: Formatter<Todo> = { label: 'x', format: (row) => row.text };
  return applyFormat(formatter, todo);
}

function holderText(holder: Holder<Todo>) {
  return holder.value.text;
}

function getterDone(getter: Getter<Todo>) {
  return getter.get().done;
}

/** What a holder holds is the data it was made with. */
export function Held() {
  const todo = startQuery().todo({ id: '2' })!;
  return holderText({ value: todo });
}

export function Got() {
  const todo = startQuery().todo({ id: '3' })!;
  return getterDone({ get: () => todo });
}
