import { startQuery, type Todo } from '../graphql';

// Functions whose reads land in no query because nothing uses them yet, or because what runs them never gets them:
// a whole check says nothing of them (TACTIQL1020 is for a function handed on that the data never reaches).

function orphQuietWrap<A extends unknown[], R>(f: (...a: A) => R) {
  return (...a: A) => f(...a);
}

// Declared, held or exported, and never referred to.
function orphQuietNever(todo: Todo) {
  return todo.text;
}
const orphQuietHeld = orphQuietWrap((t: Todo) => t.text);
export function orphQuietHelper(todo: Todo) {
  return String(todo.done);
}
export const orphQuietWrapped = orphQuietWrap((t: Todo) => t.tags.join());
void orphQuietNever;
void orphQuietHeld;

// A member of an object every use reads another member of.
export const orphQuietFormats = { text: (t: Todo) => t.text, done: (t: Todo) => String(t.done) };
export function OrphQuietOneMember() {
  const todo = startQuery().todos({ limit: 15 })[0]!;
  return <>{orphQuietFormats.text(todo)}</>;
}

// A member a later one of the same name replaces: it never runs.
function orphQuietPick(props: { show: (t: Todo) => string }) {
  return props.show(startQuery().todos({ limit: 16 })[0]!);
}
export function OrphQuietReplaced() {
  return orphQuietPick({ ...{ show: (t: Todo) => String(t.done) }, show: (t) => t.text });
}

// A component nobody renders that hands a function to one that calls it: followed, and spread where it is not rendered.
function OrphQuietRow({ todo, render }: { todo: Todo; render: (t: Todo) => string }) {
  return <p>{render(todo)}</p>;
}
export function OrphQuietUnrendered({ todo }: { todo: Todo }) {
  return <OrphQuietRow todo={todo} render={(t) => t.author?.name ?? ''} />;
}

// A class method nobody calls.
export class OrphQuietShow {
  show(todo: Todo) {
    return todo.text;
  }
}
