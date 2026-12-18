// @vitest-environment happy-dom
/**
 * The inbox's client components (src/app/inbox) on a mockClient(): Inbox shows the feed and
 * "Load more" asks for page two, and Compose's new todo shows at the top of Inbox while the
 * mutation runs; when it is in, the pages are asked again and Inbox says "Updating…" until
 * they are. (That the page's server component sends page one to the browser's client:
 * hydrate.test.tsx, where the test runs as a server.)
 */
import { Provider } from '@tactiql/runtime/react';
import { act, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it } from 'vitest';
import { Compose } from '../src/app/inbox/Compose';
import { Inbox } from '../src/app/inbox/Inbox';
import { mockClient, type ClientFixture } from '../src/graphql.testing';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** What the fixture was asked: `browser page null`, `browser page t2`. */
const asked: string[] = [];
const texts = ['Write the compiler', 'Wire up urql', 'Ship persisted operations', 'Take a nap'];
let release: (() => void) | undefined;
/** Set by the test: the pages' answers wait for `answerPages()`. */
let slow = false;
const waiting: (() => void)[] = [];
const answerPages = () => waiting.splice(0).forEach((resolve) => resolve());
const fixture = (side: string) => ({
  query: {
    todoPages: ({ first, after }) => {
      asked.push(`${side} page ${after ?? null}`);
      const start = after ? Number(after.slice(1)) : 0;
      const page = texts.slice(start, start + first).map((text, index) => ({ id: `t${start + index + 1}`, text }));
      const answer = { edges: page.map((node) => ({ cursor: node.id, node })), pageInfo: { hasNextPage: start + first < texts.length, endCursor: page.at(-1)?.id ?? null } };
      return slow ? new Promise<typeof answer>((resolve) => waiting.push(() => resolve(answer))) : answer;
    },
  },
  mutation: {
    addTodo: async ({ text }) => {
      asked.push(`${side} add ${text}`);
      await new Promise<void>((resolve) => (release = resolve));
      return { id: 't9', text, status: 'OPEN', author: { id: 'u1', name: 'Ada', avatar: '' } };
    },
  },
}) satisfies ClientFixture;

const until = async (condition: () => boolean) => {
  for (let i = 0; i < 200 && !condition(); i++) await act(() => new Promise((resolve) => setTimeout(resolve, 5)));
  expect(condition()).toBe(true);
};

it('loads more from the browser, and shows a new todo at the top while it is added', async () => {
  const container = document.createElement('div');
  const root = createRoot(container);
  await act(async () => root.render(<Provider value={mockClient(fixture('browser'))}><Suspense fallback="loading"><Compose /><Inbox /></Suspense></Provider>));
  const items = () => [...container.querySelectorAll('#inbox li')].map((item) => item.textContent);
  await until(() => items().length === 2);
  expect(items()).toEqual(['Write the compiler', 'Wire up urql']);
  // One feed for both readers: one request.
  expect(asked).toEqual(['browser page null']);

  await act(async () => (container.querySelector('#inbox-more') as HTMLButtonElement).click());
  await until(() => items().length === 4);
  expect(asked).toEqual(['browser page null', 'browser page t2']);

  const form = container.querySelector('#compose') as HTMLFormElement;
  form.querySelector('input')!.value = 'Reply to Grace';
  await act(async () => form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
  // At once, at the top of the list Inbox shows, while the server has not answered.
  await until(() => items()[0] === 'Reply to Grace');
  expect(container.querySelector('#compose-status')!.textContent).toBe('Sending…');
  expect(items()).toHaveLength(5);
  expect(container.querySelector('#inbox-refreshing')).toBeNull();
  // The answer asks the pages again, held: the list stays, and says it is updating until they are in.
  slow = true;
  await act(async () => release!());
  await until(() => container.querySelector('#compose-status')!.textContent === 'Added “Reply to Grace”');
  await until(() => !!container.querySelector('#inbox-refreshing'));
  expect(container.querySelector('#inbox-refreshing')!.textContent).toBe('Updating…');
  expect(items().length).toBeGreaterThanOrEqual(4);
  slow = false;
  await act(async () => answerPages());
  await until(() => !container.querySelector('#inbox-refreshing'));
  await act(async () => root.unmount());
});
