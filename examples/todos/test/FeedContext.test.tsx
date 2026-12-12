/**
 * A feed kept in a context, on the fixture client: a list screen shares its feed with a
 * toolbar, the rows, the authors and an "Add" button through `FeedContext`, and with what
 * reads the statuses through `ListContext` (`{ feed, label }`, made in `useMemo`). What
 * each reader reads of the pages is in the feed's pages operation (the guard would throw on
 * a field it is not), "Load more" there loads the next page, and the add form inserts into
 * the feed it reads from the context: the new todo shows, with what every reader reads,
 * while the mutation runs.
 */
import { Provider } from '@tactiql/runtime/react';
import { lineOf, requestLog } from '@tactiql/runtime/testing';
import { act, createContext, Suspense, useContext, useMemo } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it } from 'vitest';
import { refetch, startMutation, startPages, temporaryId, useAction, type Status } from '../src/graphql';
import { mockClient, type ClientFixture } from '../src/graphql.testing';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function useTodoFeed() {
  return startPages(
    (query, after: string | null = null) => query.todoPages({ first: 2, after }),
    (page) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null),
  );
}
type Feed = ReturnType<typeof useTodoFeed>;

const FeedContext = createContext<Feed | null>(null);
const ListContext = createContext<{ feed: Feed; label: string } | null>(null);

/** A hook returning the context's feed. */
function useFeedContext() {
  return useContext(FeedContext)!;
}

function Toolbar() {
  const feed = useContext(FeedContext)!;
  return (
    <p>
      {feed.hasMore && <button onClick={() => feed.loadMore()}>Load more</button>}
      <button onClick={() => refetch(feed)}>Refresh</button>
      {feed.error && 'failed'}
    </p>
  );
}

function Rows() {
  const feed = useContext(FeedContext)!;
  return <ul>{feed.pages.flatMap((page) => page.edges).map((edge) => <li key={edge.cursor}>{edge.node.text}</li>)}</ul>;
}

function Authors() {
  const feed = useFeedContext();
  const names = () => feed.pages.flatMap((page) => page.edges.map((edge) => edge.node.author.name));
  return <p className="authors">{names().join(',')}</p>;
}

function Statuses() {
  const { feed, label } = useContext(ListContext)!;
  return <p className="statuses">{label}: {feed.pages.flatMap((page) => page.edges).map((edge) => edge.node.status).join(',')}</p>;
}

function Add() {
  const feed = useFeedContext();
  const mutation = startMutation();
  const [add] = useAction(async (text: string) =>
    mutation.addTodo({ text }, { insert: { into: feed, value: { id: temporaryId(), text, status: 'OPEN', author: { id: 'u1', name: 'Ada' } } } }));
  return <button onClick={() => add('Buy milk')}>Add</button>;
}

function Screen() {
  const feed = useTodoFeed();
  const list = useMemo(() => ({ feed, label: 'statuses' }), [feed]);
  return (
    <FeedContext.Provider value={feed}>
      <ListContext value={list}>
        <Toolbar />
        <Rows />
        <Authors />
        <Statuses />
        <Add />
      </ListContext>
    </FeedContext.Provider>
  );
}

async function until(done: () => boolean) {
  for (let i = 0; i < 100 && !done(); i++) await act(() => new Promise((resolve) => setTimeout(resolve, 5)));
}

it('reads a feed kept in a context: each reader\'s fields are in its pages, loadMore() loads the next, and an insert into it shows', async () => {
  const ada = { id: 'u1', name: 'Ada', avatar: 'ada.png' };
  const todos = ['Write the compiler', 'Wire up urql', 'Take a nap'].map((text, index) => ({
    id: `t${index + 1}`, text, status: (index === 1 ? 'DONE' : 'OPEN') as Status, author: ada, comments: [] as never[],
  }));
  /** Released by the test: the mutation is in flight until then. */
  let release = () => {};
  const fixture = {
    query: {
      viewer: ada,
      todoPages: ({ first, after }) => {
        const start = after ? todos.findIndex((todo) => todo.id === after) + 1 : 0;
        const page = todos.slice(start, start + first);
        return { edges: page.map((node) => ({ cursor: node.id, node })), pageInfo: { endCursor: page.at(-1)?.id ?? null, hasNextPage: start + first < todos.length } };
      },
    },
    mutation: {
      addTodo: async ({ text }) => {
        await new Promise<void>((resolve) => (release = resolve));
        const todo = { id: 't4', text, status: 'OPEN' as Status, author: ada, comments: [] as never[] };
        todos.unshift(todo);
        return todo;
      },
    },
  } satisfies ClientFixture;
  const client = mockClient(fixture);
  const log = requestLog(client);
  const container = document.createElement('div');
  const root = createRoot(container);
  const button = (text: string) => [...container.querySelectorAll('button')].find((each) => each.textContent === text)!;
  const rows = () => [...container.querySelectorAll('li')].map((item) => item.textContent);
  const text = (selector: string) => container.querySelector(selector)!.textContent;

  await act(async () => root.render(<Provider value={client}><Suspense fallback="loading">{<Screen />}</Suspense></Provider>));
  await until(() => rows().length === 2);
  expect(rows()).toEqual(['Write the compiler', 'Wire up urql']);
  expect(text('.authors')).toBe('Ada,Ada');
  expect(text('.statuses')).toBe('statuses: OPEN,DONE');

  await act(async () => button('Load more').click());
  await until(() => rows().length === 3);
  expect(rows()).toEqual(['Write the compiler', 'Wire up urql', 'Take a nap']);
  expect(text('.statuses')).toBe('statuses: OPEN,DONE,OPEN');
  // One pages operation, each page once: what the readers read is in it.
  expect(log.filter((entry) => entry.outcome === 'network').map((entry) => [lineOf(entry).replace(/ after \d+$/, ''), entry.variables.after])).toEqual([
    ['page FeedContext_useTodoFeedPagesQuery (mount)', null],
    ['page FeedContext_useTodoFeedPagesQuery (page)', 't2'],
  ]);

  // The insert shows in every reader while the mutation runs.
  await act(async () => button('Add').click());
  expect(rows()).toContain('Buy milk');
  expect(text('.authors').split(',')).toHaveLength(4);
  expect(text('.statuses').split(',')).toHaveLength(4);
  await act(async () => release());

  // refetch(feed) of the feed the toolbar reads from the context: the pages again, from the first.
  log.clear();
  await act(async () => button('Refresh').click());
  await until(() => log.filter((entry) => entry.outcome === 'network').length >= 2);
  expect(log.filter((entry) => entry.outcome === 'network').map((entry) => lineOf(entry).replace(/ after \d+$/, ''))).toEqual([
    'page FeedContext_useTodoFeedPagesQuery (refetch)',
    'page FeedContext_useTodoFeedPagesQuery (refetch)',
  ]);
  log.stop();
  await act(async () => root.unmount());
});
