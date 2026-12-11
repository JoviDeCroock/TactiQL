import { startQuery, type Todo } from '../graphql';

// A tagged template is a call of its tag with the strings, then each substitution: what each function the tag may be
// reads of the parameter a substitution lands on is fetched, as for a call. Was (QA12 #1): nothing was, silently.

const text = (_strings: TemplateStringsArray, value: Todo) => value.text;
const done = (_strings: TemplateStringsArray, value: Todo) => String(value.done);

// One of two tags, by a condition.
export function Tagged(second: boolean) {
  const todo = startQuery().todo({ id: '1' })!;
  const tag = second ? text : done;
  return tag`${todo}`;
}

// A tag by name, with the data second.
function label(_strings: TemplateStringsArray, prefix: string, value: Todo) {
  return `${prefix}${value.text}`;
}
export function Named() {
  const todo = startQuery().todo({ id: '1' })!;
  return label`${'#'}: ${todo}`;
}

// A tag of an object written out, by a key.
const tags = { text, done };
export function ByKey(key: 'text' | 'done') {
  const todo = startQuery().todo({ id: '1' })!;
  return tags[key]`${todo}`;
}

// A tag a parameter holds: each function passed for it.
function show(todo: Todo, tag: (strings: TemplateStringsArray, value: Todo) => string) {
  return tag`${todo}`;
}
export function Handed() {
  const todo = startQuery().todo({ id: '1' })!;
  return [show(todo, text), show(todo, done)];
}

// A tag declared without code: what its type says the parameter takes.
declare const typed: (strings: TemplateStringsArray, value: Pick<Todo, 'text'>) => string;
export function Declared() {
  const todo = startQuery().todo({ id: '1' })!;
  return typed`${todo}`;
}
