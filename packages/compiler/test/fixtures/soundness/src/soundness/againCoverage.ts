import { startQuery, type SearchResult, type Todo } from '../graphql';

// QA13's coverage of startQuery(object): a conditional object evaluated once, a narrowed union member, ?? over an
// optional property, one hook called twice.

export function useConditional(choose: boolean, left: { todo: Todo }, right: { todo: Todo }) {
  return startQuery(choose ? left.todo : right.todo).text;
}

export function useNarrowed(item: SearchResult) {
  if (item.__typename !== 'Todo') return null;
  return startQuery(item).text;
}

export function useOptionalProperty(holder: { todo: Todo } | null, fallback: Todo) {
  return startQuery(holder?.todo ?? fallback).text;
}

export function useTwice(first: Todo, second: Todo) {
  return [useConditional(true, { todo: first }, { todo: second }), useConditional(false, { todo: first }, { todo: second })];
}
