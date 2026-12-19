import { startMutation, temporaryId } from '../graphql'; import { useContext } from 'react';
import { ListContext, UnprovidedContext } from './feedContextFeeds';

// Inserts into a feed read from a context, checked against what the readers of each provider's feed read.

/** An insert missing what the readers of the feed read (feedContextReaders.tsx). */
export function AddPartial() {
  const { feed } = useContext(ListContext)!;
  const mutation = startMutation();
  const add = (text: string) => mutation.addTodo({ text }, { insert: { into: feed, value: { id: temporaryId(), text } } });
  return <button onClick={() => add('new')}>add</button>;
}

/** Into the feed of a context nothing provides: not checked, and says so. */
export function AddUnprovided() {
  const feed = useContext(UnprovidedContext)!;
  const mutation = startMutation();
  const add = (text: string) => mutation.addTodo({ text }, { insert: { into: feed, value: { id: temporaryId(), text } } });
  return <button onClick={() => add('new')}>add</button>;
}
