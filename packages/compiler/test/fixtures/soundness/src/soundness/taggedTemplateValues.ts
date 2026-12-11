import { startQuery, type Todo } from '../graphql';

// What a tagged template evaluates to is what its tag returns, as for a call (QA13 #7, #8): a generic tag that returns
// its substitution, nested in another tag's substitution or read on its own; and the same functions called by name.
const tag = (_strings: TemplateStringsArray, value: Todo) => value.text;
const text = (value: Todo) => value.text;

function generic<T>(_strings: TemplateStringsArray, value: T): T {
  return value;
}

function same<T>(value: T): T {
  return value;
}

export function NestedTag() {
  const todo = startQuery().todo({ id: '1' })!;
  return tag`${generic`${todo}`}`;
}

export function GenericTag() {
  const todo = startQuery().todo({ id: '1' })!;
  return (generic`${todo}`).text;
}

export function NestedCall() {
  const todo = startQuery().todo({ id: '1' })!;
  return text(same(todo));
}

export function GenericDone() {
  const todo = startQuery().todo({ id: '1' })!;
  return generic`${todo}`.done;
}
