import { assign, defaults, merge } from 'lodash';
import { merge as copied } from 'remeda';
import { startQuery, type Todo } from '../graphql';

// lodash's assign, merge and defaults write into their first argument, as Object.assign does: what is read of it
// afterwards is not followed to what they write, so each hand-over is TACTIQL1007.
export function MergedAssign() {
  const query = startQuery();
  const copy = { ...query.todo({ id: '1' })! };
  assign(copy, { author: query.viewer });
  return copy.author?.name;
}

export function MergedDefaults() {
  const query = startQuery();
  const copy = { ...query.todo({ id: '1' })! };
  const next = defaults(copy, { author: query.viewer });
  return [copy.author?.name, next.done];
}

function mergedGive(todo: Todo, by: Todo) {
  Object.assign(todo, { author: by.author });
}

export function MergedHelper() {
  const query = startQuery();
  const copy = { ...query.todo({ id: '1' })! };
  mergedGive(copy, query.todo({ id: '2' })!);
  return copy.author?.name;
}

// Into an object made there, or by a library that gives a copy: what is read of the result is followed.
export function MergedIntoNew() {
  const query = startQuery();
  return merge({}, query.todo({ id: '1' })!, { author: query.viewer }).author?.name;
}

export function MergedCopy() {
  const query = startQuery();
  return copied(query.todo({ id: '1' })!, { author: query.viewer }).author?.name;
}
