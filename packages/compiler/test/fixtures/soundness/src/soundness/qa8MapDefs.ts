import type { Todo } from '../graphql';

// Functions held in a Map, a list and a Set another module calls through iteration (QA pass 8, #5, #6).
function qaMapText(todo: Todo) {
  return todo.text;
}
function qaMapDone(todo: Todo) {
  return String(todo.done);
}
export const qaMapFns = new Map([['text', qaMapText], ['done', qaMapDone]]);
export const qaMapList = [qaMapText, qaMapDone];
export const qaMapSet = new Set([qaMapText, qaMapDone]);
