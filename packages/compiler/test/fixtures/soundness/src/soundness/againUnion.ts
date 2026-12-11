import { startQuery, type SearchResult } from '../graphql';

/** A union whose members all implement Node: asked again by node(id:), with a fragment per member. */
export function useLabel(item: SearchResult) {
  const more = startQuery(item);
  return more.__typename === 'Todo' ? more.text : more.name;
}
