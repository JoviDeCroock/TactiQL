import { refetch, startQuery } from '../graphql';
import { TodoItem } from '../TodoItem';
import { useTodoFeed, useTodoPages, useViewer } from './useFeed';

export function FeedCaller() {
  const feed = useTodoFeed(5);
  const { viewer, refresh } = useViewer();
  return (
    <div onClick={refresh}>
      {viewer?.name}
      {feed.pages.flat().map((todo) => <TodoItem todo={todo} />)}
      <button onClick={() => refetch(feed)}>Refresh</button>
    </div>
  );
}

// Refetching selects nothing; the request policy is passed on.
export function Refreshable() {
  const query = startQuery({ requestPolicy: 'network-only' });
  return <button onClick={() => refetch(query, { requestPolicy: 'cache-and-network' })}>{query.viewer?.name}</button>;
}

export function PagesCaller() {
  return useTodoPages().flat().map((todo) => todo.text);
}
