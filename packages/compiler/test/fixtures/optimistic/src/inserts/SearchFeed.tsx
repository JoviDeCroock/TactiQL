import { startMutation, startPages, temporaryId } from '../graphql';

// A feed whose pages are a list of a union: insert and remove name the feed, and the
// value is checked against what its items read on the member it is.
export function SearchFeed({ id }: { id: string }) {
  const mutation = startMutation();
  const hits = startPages((root, _after: string | null = null) => root.search({ text: 'feed' }), () => undefined);
  const add = () => mutation.addTodo({ text: 'a' }, { insert: { into: hits, value: { __typename: 'Todo', id: temporaryId(), text: 'a' } } });
  const remove = () => mutation.deleteTodo({ id }, { remove: { from: hits, value: { __typename: 'Todo', id } } });
  return [hits.pages.flatMap((page) => page.map((hit) => (hit.__typename === 'Todo' ? hit.text : hit.name))), add, remove];
}
