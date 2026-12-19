import { startQuery, type Todo } from '../graphql'; import type { ReactNode } from 'react';

function Section({ title, children }: { title: string; children?: ReactNode }) {
  return <section><h2>{title}</h2>{children}</section>;
}
// Lists in objects written in place, mapped, looped, spread and read through Object.entries, Object.values and a tuple:
// followed already, pinned here beside madeLists.tsx.
// The sections shape with .map.
export function Mapped() {
  const open = startQuery().todos({ limit: 1 });
  const done = startQuery().todos({ limit: 2 });
  return <div>{[{ title: 'Open', items: open }, { title: 'Done', items: done }].map(({ title, items }) =>
    <Section key={title} title={title}>{items.map((todo) => <p key={todo.id}>{todo.text}</p>)}</Section>)}</div>;
}
// Not destructured.
export function Member() {
  const open = startQuery().todos({ limit: 1 });
  return <div>{[{ title: 'Open', items: open }].map((section) => section.items.map((todo) => todo.done))}</div>;
}
// One object, a list in it.
export function Single() {
  const todos = startQuery().todos();
  return <div>{[{ todos }].map(({ todos }) => todos[0]?.text)}</div>;
}
// An object holding one item (not a list).
export function Item() {
  const todo = startQuery().todo({ id: '1' });
  return <div>{[{ todo }].map(({ todo }) => todo?.text)}</div>;
}
// for...of
export function Looped() {
  const open = startQuery().todos({ limit: 1 });
  const out: string[] = [];
  for (const { items } of [{ title: 'Open', items: open }]) for (const todo of items) out.push(todo.text);
  return <div>{out}</div>;
}
// A component given {...section}.
function Listed({ title, items }: { title: string; items: readonly Todo[] }) {
  return <ul title={title}>{items.map((todo) => <li key={todo.id}>{todo.author?.name}</li>)}</ul>;
}
export function Spread() {
  const open = startQuery().todos({ limit: 1 });
  return <div>{[{ title: 'Open', items: open }].map((section) => <Listed key={section.title} {...section} />)}</div>;
}
// Object.entries / Object.values of an object of lists.
export function Entries() {
  const open = startQuery().todos({ limit: 1 });
  const done = startQuery().todos({ limit: 2 });
  return <div>{Object.entries({ open, done }).map(([name, items]) => <p key={name}>{items.map((todo) => todo.text)}</p>)}</div>;
}
export function Values() {
  const open = startQuery().todos({ limit: 1 });
  return <div>{Object.values({ open }).map((items) => items.map((todo) => todo.done))}</div>;
}
// A tuple.
export function Tuple() {
  const open = startQuery().todos({ limit: 1 });
  return <div>{([['Open', open]] as const).map(([title, items]) => <p key={title}>{items.map((todo) => todo.text)}</p>)}</div>;
}
// From a const of the array.
export function Consted() {
  const open = startQuery().todos({ limit: 1 });
  const sections = [{ title: 'Open', items: open }];
  return <div>{sections.map(({ items }) => items.map((todo) => todo.text))}</div>;
}
