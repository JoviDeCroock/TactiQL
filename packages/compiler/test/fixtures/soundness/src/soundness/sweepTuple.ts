import { startMutation, startPages, startQuery, useAction, type Todo, type User } from '../graphql';

// A feed in a list or tuple, also as a hook returns it next to an action: read from each page.
function feedOf(user: User) {
  return startPages(
    user,
    (user, after: string | null = null) => user.todoPages({ first: 2, after }),
    (page) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null),
  );
}

function useOnly(user: User) {
  const feed = feedOf(user);
  return [feed] as const;
}

export function Only() {
  const [feed] = useOnly(startQuery().viewer!);
  return feed.pages[0]!.edges[0]!.node.text;
}

export function Indexed() {
  const pair = useOnly(startQuery().viewer!);
  return pair[0].pages[0]!.edges[0]!.node.text;
}

export function Local() {
  const pair = [feedOf(startQuery().viewer!), 1] as const;
  const [feed] = pair;
  return feed.pages[1]!.edges[0]!.node.text;
}

function useTupleFeedAction(user: User) {
  const mutation = startMutation();
  const feed = feedOf(user);
  const [remove] = useAction((todo: Todo) => mutation.deleteTodo({ id: todo.author?.name ?? '' }, { refetch: false }));
  return [feed, remove] as const;
}

// The action reads the author of a node of a later page: selected in the pages query too.
export async function TupleFeedAction() {
  const [feed, remove] = useTupleFeedAction(startQuery().viewer!);
  return remove(feed.pages.at(-1)!.edges[0]!.node);
}
