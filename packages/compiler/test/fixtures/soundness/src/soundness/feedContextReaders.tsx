import { startMutation, temporaryId, useAction } from '../graphql'; import { useContext } from 'react';
import { FeedContext, ListContext, UserFeedContext, useFeedContext } from './feedContextFeeds';

/** What a feed says of itself: nothing to select. */
export function Toolbar() {
  const feed = useContext(FeedContext)!;
  return <p>{String(feed.hasMore)} {String(feed.error ?? '')}<button onClick={() => feed.loadMore()}>more</button></p>;
}

/** The rows: their reads join the pages operation of each provider's feed. */
export function Rows() {
  const feed = useContext(FeedContext)!;
  return <ul>{feed.pages.flatMap((page) => page.edges).map((edge) => <li>{edge.node.text}</li>)}</ul>;
}

/** Through a hook of the project, and in a callback. */
export function Authors() {
  const feed = useFeedContext();
  const names = () => feed.pages.flatMap((page) => page.edges.map((edge) => edge.node.author?.name ?? ''));
  return <p>{names().join(',')}</p>;
}

/** The feed inside an object the context holds. */
export function Filtered() {
  const { feed, filter } = useContext(ListContext)!;
  return <p>{filter}:{feed.pages.flatMap((page) => page.edges).filter((edge) => edge.node.done).map((edge) => edge.node.id).join(',')}</p>;
}

/** A nested feed. */
export function UserRows() {
  const feed = useContext(UserFeedContext);
  return <p>{(feed?.pages ?? []).flatMap((page) => page.edges).map((edge) => edge.node.text).join(',')}</p>;
}

/** Read where the context may have no provider: its default, null. */
export function Footer() {
  const feed = useContext(FeedContext);
  return <p>{feed ? String(feed.hasMore) : 'no feed'}</p>;
}

/** An insert into the feed of the context, in an action: checked against what the rows read. */
export function Add() {
  const feed = useFeedContext();
  const mutation = startMutation();
  const [add] = useAction(async (text: string) =>
    mutation.addTodo({ text }, { insert: { into: feed, value: { id: temporaryId(), text, done: false, author: null } } }));
  return <button onClick={() => add('new')}>add</button>;
}
