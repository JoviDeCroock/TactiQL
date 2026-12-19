/**
 * Screens on the fixture client, no server: "Mark all done" (a typed patch of many objects and
 * of the open count no todo carries, shown at once), a toggle (a value between two literals), and the feed of every todo, which
 * polls, and adds and removes in itself at once. The fixture began as `tactiql print --fixture TodoList` (and AllTodos), trimmed by hand;
 * its fields are functions over one list of todos, so a mutation changes what a refetch reads.
 * requestLog(client) says what each step sends and why.
 */
import { Provider } from '@tactiql/runtime/react';
import { lineOf, networkError, requestLog } from '@tactiql/runtime/testing';
import { act, Suspense, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { AllTodos } from '../src/AllTodos';
import type { Status } from '../src/graphql';
import { mockClient, type ClientFixture } from '../src/graphql.testing';
import { TodoList } from '../src/TodoList';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const viewer = { id: 'u1', name: 'Ada', avatar: 'ada.png' };

function setup() {
  const todos = ['Write the compiler', 'Wire up urql', 'Take a nap'].map((text, index) => ({
    id: `t${index + 1}`, text, status: (index === 1 ? 'DONE' : 'OPEN') as Status, author: viewer, comments: [] as never[],
  }));
  /** Released by the test: a mutation in flight until then. */
  let release = () => {};
  const held = () => new Promise<void>((resolve) => (release = resolve));
  /** Set by the test: the feed's requests fail. */
  const offline = { now: false };
  /** Set by the test: the lists' answers wait for `answer()`, a request in flight until then. */
  const slow = { now: false };
  const waiting: (() => void)[] = [];
  const late = <T,>(value: () => T): T | Promise<T> => (slow.now ? new Promise<T>((resolve) => waiting.push(() => resolve(value()))) : value());
  const fixture = {
    query: {
      viewer,
      todos: ({ limit }) => late(() => todos.slice(0, limit ?? todos.length)),
      openCount: () => todos.filter((todo) => todo.status === 'OPEN').length,
      todoPages: ({ first, after }) => {
        if (offline.now) throw networkError('offline');
        return late(() => {
          const start = after ? todos.findIndex((todo) => todo.id === after) + 1 : 0;
          const page = todos.slice(start, start + first);
          return { edges: page.map((node) => ({ cursor: node.id, node })), pageInfo: { endCursor: page.at(-1)?.id ?? null, hasNextPage: start + first < todos.length } };
        });
      },
    },
    mutation: {
      markDone: async ({ ids }) => {
        await held();
        const open = todos.filter((todo) => ids.includes(todo.id) && todo.status === 'OPEN');
        for (const todo of open) todo.status = 'DONE';
        return open.length > 0;
      },
      addTodo: async ({ text }) => {
        await held();
        const todo = { id: `t${todos.length + 1}`, text, status: 'OPEN' as Status, author: viewer, comments: [] as never[] };
        todos.unshift(todo);
        return todo;
      },
      deleteTodo: async ({ id }) => {
        await held();
        todos.splice(todos.findIndex((todo) => todo.id === id), 1);
        return true;
      },
      toggleTodo: async ({ id }) => {
        await held();
        const todo = todos.find((each) => each.id === id)!;
        todo.status = todo.status === 'DONE' ? 'OPEN' : 'DONE';
        return todo;
      },
    },
  } satisfies ClientFixture;
  const client = mockClient(fixture);
  const log = requestLog(client);
  const container = document.createElement('div');
  const root = createRoot(container);
  return {
    todos, client, log, container, offline, slow,
    release: () => act(async () => release()),
    /** The lists' answers held since `slow.now` was set. */
    answer: () => act(async () => void waiting.splice(0).forEach((resolve) => resolve())),
    button: (text: string) => [...container.querySelectorAll('button')].find((each) => each.textContent === text),
    // An entry is an operation started, a cache's answer included: the requests are `network`.
    sent: () => log.sent,
    checked: () => [...container.querySelectorAll<HTMLInputElement>('input[type=checkbox]')].map((box) => box.checked),
    render: (screen: ReactNode) => act(async () => root.render(<Provider value={client}><Suspense fallback="loading">{screen}</Suspense></Provider>)),
    unmount: () => act(async () => root.unmount()),
  };
}

async function until(done: () => boolean) {
  for (let i = 0; i < 100 && !done(); i++) await act(() => new Promise((resolve) => setTimeout(resolve, 5)));
}

afterEach(() => void vi.useRealTimers());

it('marks every open todo done at once, and the open count with them, then asks the list again', async () => {
  const screen = setup();
  // A fourth todo, open, past the list's limit: the server's count has it, the patch cannot know.
  screen.todos.push({ id: 't4', text: 'Ship it', status: 'OPEN', author: viewer, comments: [] });
  const count = () => /(\d+) open/.exec(screen.container.textContent ?? '')?.[1];
  await screen.render(<TodoList limit={3} showComments={false} />);
  await until(() => screen.checked().length === 3);
  expect(screen.checked()).toEqual([false, true, false]);
  expect(count()).toBe('3');
  screen.log.clear();

  const button = [...screen.container.querySelectorAll('button')].find((each) => each.textContent === 'Mark all done')!;
  await act(async () => button.click());
  // The patch shows while the mutation runs: both open todos, checked, and two fewer open.
  expect(screen.checked()).toEqual([true, true, true]);
  expect(count()).toBe('1');
  expect(screen.log.filter((entry) => entry.kind === 'mutation').map((entry) => entry.variables)).toEqual([{ ids: ['t1', 't3'] }]);
  await screen.release();
  await until(() => screen.sent().length === 2);
  // markDone returns a Boolean: the queries the patch matched are asked again, after it.
  expect(screen.sent()).toEqual(['mutation markDone (call)', 'query TodoListQuery (mutation: markDone) after 1']);
  expect(screen.checked()).toEqual([true, true, true]);
  // The server's count: the todo past the limit is still open.
  expect(count()).toBe('1');
  screen.log.stop();
  await screen.unmount();
});

it('toggles a todo with the arm of the value the call has', async () => {
  const screen = setup();
  await screen.render(<TodoList limit={3} showComments={false} />);
  await until(() => screen.checked().length === 3);
  screen.log.clear();
  const boxes = () => [...screen.container.querySelectorAll<HTMLInputElement>('input[type=checkbox]')];
  await act(async () => boxes()[1]!.click());
  expect(screen.checked()).toEqual([false, false, false]);
  await screen.release();
  await until(() => screen.sent().length === 2);
  expect(screen.sent()).toEqual(['mutation toggleTodo (call)', 'query TodoListQuery (mutation: toggleTodo) after 1']);
  expect(screen.todos[1]!.status).toBe('OPEN');
  screen.log.stop();
  await screen.unmount();
});

it('polls the feed: every 30 seconds each loaded page again', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval', 'clearTimeout', 'clearInterval', 'Date'] });
  const screen = setup();
  await screen.render(<AllTodos />);
  await act(() => vi.advanceTimersByTimeAsync(50));
  expect(screen.checked()).toHaveLength(2);
  const more = [...screen.container.querySelectorAll('button')].find((each) => each.textContent === 'Load more')!;
  await act(async () => more.click());
  await act(() => vi.advanceTimersByTimeAsync(50));
  expect(screen.checked()).toHaveLength(3);
  screen.log.clear();

  // Another client changes a todo: the next tick shows it.
  screen.todos[0]!.text = 'Write the compiler again';
  await act(() => vi.advanceTimersByTimeAsync(30_000));
  // One tick: both loaded pages again, each tagged as the poll's.
  expect(screen.log.filter((entry) => entry.outcome === 'network').map((entry) => [lineOf(entry).replace(/ after \d+$/, ''), entry.variables.after])).toEqual([
    ['page feeds_allTodosPagesQuery (refetch: poll)', null],
    ['page feeds_allTodosPagesQuery (refetch: poll)', 't2'],
  ]);
  expect(screen.container.textContent).toContain('Write the compiler again');
  screen.log.stop();
  await screen.unmount();
});

it('a poll that fails shows one Retry, which refreshes at once; the poll goes on', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval', 'clearTimeout', 'clearInterval', 'Date'] });
  const screen = setup();
  await screen.render(<AllTodos />);
  await act(() => vi.advanceTimersByTimeAsync(50));
  // The feed's own buttons (not Remove, Refresh all or Add here).
  const buttons = () => [...screen.container.querySelectorAll('button')].map((each) => each.textContent).filter((text) => text === 'Load more' || text === 'Retry');
  expect(buttons()).toEqual(['Load more']);
  screen.offline.now = true;
  await act(() => vi.advanceTimersByTimeAsync(30_000));
  // The list stays; the error says a refresh failed, and one button retries it.
  expect(screen.checked()).toHaveLength(2);
  expect(screen.container.querySelector('[role=alert]')!.textContent).toMatch(/^Could not refresh: .*offline/);
  expect(buttons()).toEqual(['Retry']);
  screen.offline.now = false;
  screen.todos[0]!.text = 'Write the compiler again';
  screen.log.clear();
  const retry = [...screen.container.querySelectorAll('button')].find((each) => each.textContent === 'Retry')!;
  await act(async () => retry.click());
  await act(() => vi.advanceTimersByTimeAsync(50));
  expect(screen.container.textContent).toContain('Write the compiler again');
  expect(screen.container.querySelector('[role=alert]')).toBeNull();
  expect(screen.sent().map((line) => line.replace(/ after \d+$/, ''))).toEqual(['page feeds_allTodosPagesQuery (refetch: retry)']);
  // The next tick comes at its time, once.
  screen.log.clear();
  await act(() => vi.advanceTimersByTimeAsync(30_000));
  expect(screen.sent().map((line) => line.replace(/ after \d+$/, ''))).toEqual(['page feeds_allTodosPagesQuery (refetch: poll)']);
  screen.log.stop();
  await screen.unmount();
});

it('toggles a todo in the feed: its pages are patched in place, not asked again (the feed says status does not move a todo)', async () => {
  const screen = setup();
  screen.todos.push(
    { id: 't4', text: 'Ship it', status: 'OPEN', author: viewer, comments: [] },
    { id: 't5', text: 'Write the docs', status: 'OPEN', author: viewer, comments: [] },
  );
  await screen.render(<AllTodos />);
  await until(() => screen.checked().length === 2);
  for (const loaded of [4, 5]) {
    const more = [...screen.container.querySelectorAll('button')].find((each) => each.textContent === 'Load more')!;
    await act(async () => more.click());
    await until(() => screen.checked().length === loaded);
  }
  // Three pages: t1 t2, t3 t4, t5.
  expect(screen.checked()).toEqual([false, true, false, false, false]);
  screen.log.clear();
  const boxes = () => [...screen.container.querySelectorAll<HTMLInputElement>('input[type=checkbox]')];
  await act(async () => boxes()[2]!.click());
  await screen.release();
  await until(() => screen.log.some((entry) => entry.kind === 'mutation' && entry.outcome === 'network' && !!entry.skipped));
  await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
  // No page is asked. The form's viewer is a link from the root, to the user the result names
  // as the todo's author (`author { id }`): one it holds already, so no link moved, and it is
  // left alone too.
  expect(screen.sent()).toEqual(['mutation toggleTodo (call)']);
  expect(screen.log.find((entry) => entry.kind === 'mutation')!.skipped!.map((entry) => `${entry.operation} ${entry.variables.after} ${entry.rule}`)).toEqual([
    'useViewerQuery undefined holds the User the result names',
    'feeds_allTodosPagesQuery null holds none of its objects',
    'feeds_allTodosPagesQuery t2 patched',
    'feeds_allTodosPagesQuery t4 holds none of its objects',
  ]);
  expect(screen.checked()).toEqual([false, true, true, false, false]);
  screen.log.stop();
  await screen.unmount();
});

it('adds at the start of the feed and removes from it at once, while each mutation runs', async () => {
  const screen = setup();
  await screen.render(<AllTodos />);
  await until(() => screen.checked().length === 2);
  const rows = () => [...screen.container.querySelectorAll('li')].map((row) => row.textContent!.replace(/ ?Remove$/, '').trim());
  expect(rows()).toEqual(['Write the compiler', 'Wire up urql']);
  screen.log.clear();

  // insert: { into: feed }: the new todo is the feed's first row before the server answers.
  const input = screen.container.querySelector<HTMLInputElement>('input[name=text]')!;
  input.value = 'Ship it';
  await act(async () => screen.container.querySelector('form')!.requestSubmit());
  expect(rows()[0]).toBe('Ship it');
  await screen.release();
  await until(() => screen.sent().length >= 2);

  // remove: { from: feed }: the row leaves this feed while deleteTodo runs.
  const remove = [...screen.container.querySelectorAll('button')].filter((button) => button.textContent === 'Remove');
  await act(async () => remove.at(-1)!.click());
  expect(rows()).not.toContain('Wire up urql');
  await screen.release();
  await until(() => screen.log.sent.includes('mutation deleteTodo (call)'));
  // addTodo returns a Todo by the viewer: the feed it inserts into is asked again; the form's
  // viewer, the author the result names by key, is not.
  expect(screen.sent()).toEqual([
    'mutation addTodo (call)',
    'page feeds_allTodosPagesQuery (mutation: addTodo) after 1',
    'mutation deleteTodo (call)',
  ]);
  screen.log.stop();
  await screen.unmount();
});

it('Refresh waits while the list is asked again, by it or by a mutation; the list stays on screen', async () => {
  const screen = setup();
  await screen.render(<TodoList limit={3} showComments={false} />);
  await until(() => screen.checked().length === 3);
  const refresh = () => screen.button('Refresh')!;
  expect(refresh().disabled).toBe(false);

  screen.slow.now = true;
  await act(async () => refresh().click());
  await until(() => refresh().disabled);
  expect(refresh().disabled).toBe(true);
  expect(screen.checked()).toEqual([false, true, false]);
  await screen.answer();
  await until(() => !refresh().disabled);
  expect(refresh().disabled).toBe(false);

  // markDone's patch shows at once and asks nothing: not refreshing. Its answer asks the list again: refreshing.
  screen.log.clear();
  await act(async () => screen.button('Mark all done')!.click());
  expect(screen.checked()).toEqual([true, true, true]);
  expect(refresh().disabled).toBe(false);
  await screen.release();
  await until(() => refresh().disabled);
  expect(screen.sent()).toEqual(['mutation markDone (call)', 'query TodoListQuery (mutation: markDone) after 1']);
  expect(refresh().disabled).toBe(true);
  await screen.answer();
  await until(() => !refresh().disabled);
  expect(refresh().disabled).toBe(false);
  screen.log.stop();
  await screen.unmount();
});

it('"Refresh all" says the feed is refreshing until its pages are in; a poll does not', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval', 'clearTimeout', 'clearInterval', 'Date'] });
  const screen = setup();
  await screen.render(<AllTodos />);
  await act(() => vi.advanceTimersByTimeAsync(50));
  expect(screen.checked()).toHaveLength(2);
  const refresh = () => screen.button('Refresh all') ?? screen.button('Refreshing…')!;
  expect(refresh().textContent).toBe('Refresh all');

  // A tick of the poll, its answer held: the button says nothing of it.
  screen.slow.now = true;
  screen.log.clear();
  await act(() => vi.advanceTimersByTimeAsync(30_000));
  expect(screen.sent().map((line) => line.replace(/ after \d+$/, ''))).toEqual(['page feeds_allTodosPagesQuery (refetch: poll)']);
  expect(refresh().textContent).toBe('Refresh all');
  await screen.answer();
  await act(() => vi.advanceTimersByTimeAsync(50));

  await act(async () => refresh().click());
  await act(() => vi.advanceTimersByTimeAsync(50));
  expect(refresh().textContent).toBe('Refreshing…');
  expect(refresh().disabled).toBe(true);
  expect(screen.checked()).toHaveLength(2);
  await screen.answer();
  await act(() => vi.advanceTimersByTimeAsync(50));
  expect(refresh().textContent).toBe('Refresh all');
  expect(refresh().disabled).toBe(false);
  screen.log.stop();
  await screen.unmount();
});
