/**
 * A page with <Hydrate>, the ordinary Next page, on mockClient(): connect(mockClient()) is the
 * server's api (getApi()), and a mockClient() Provider above the page is the browser's client,
 * which takes what <Hydrate> sent without asking its fixture again.
 */
import { Provider } from '@tactiql/runtime/react';
import { prerender } from 'react-dom/static';
import { beforeEach, expect, it, vi } from 'vitest';
import InboxPage from '../src/app/inbox/page';
import TodoPage from '../src/app/todos/[id]/page';
import { connect } from '../src/graphql';
import { mockClient, type ClientFixture } from '../src/graphql.testing';

/** What each side's fixture was asked: `server todo t1`, `browser comments 5`. */
const asked: string[] = [];
const fixture = (side: string) => ({
  query: {
    todo: ({ id }) => (asked.push(`${side} todo ${id}`), {
      id, text: 'Write tests', status: 'OPEN',
      author: { id: 'u1', name: 'Ada', avatar: ({ size }) => `/ada-${size}.png` },
      comments: ({ first }) => (asked.push(`${side} comments ${first}`), [
        { id: 'c1', body: 'Looks good', author: { id: 'u2', name: 'Grace', avatar: ({ size }) => `/${side}/grace-${size}.png` } },
      ]),
    }),
    todos: [{ id: 't2', text: 'Ship', status: 'OPEN' }],
    todoPages: ({ first, after }) => (asked.push(`${side} inbox ${after ?? 'page one'}`), {
      edges: [{ cursor: 't1', node: { id: 't1', text: 'Write tests' } }, { cursor: 't2', node: { id: 't2', text: 'Ship' } }].slice(0, first),
      pageInfo: { hasNextPage: true, endCursor: 't2' },
    }),
  },
}) satisfies ClientFixture;

let api = connect(mockClient(fixture('server')));
vi.mock('../src/api', () => ({ getApi: () => api }));
beforeEach(() => void (asked.length = 0));

async function html(page: React.ReactNode, client: ReturnType<typeof mockClient>) {
  const { prelude } = await prerender(<Provider value={client}>{page}</Provider>, { onError: (error) => { throw error; } });
  return new Response(prelude).text();
}

it('renders a page with <Hydrate> on one mockClient: connect(client) as the api, the client in the Provider', async () => {
  const client = mockClient(fixture('server'));
  api = connect(client);
  const page = await html(await TodoPage({ params: Promise.resolve({ id: 't1' }) }), client);
  expect(page).toContain('<h1 id="title">Write tests</h1>');
  expect(page).toContain('<span id="status">OPEN</span>');
  expect(page).toContain('<li><img class="avatar" src="/server/grace-16.png" alt="Grace" width="16" height="16"/>Looks good<!-- --> (<!-- -->Grace<!-- -->)</li>');
  // A server component renders the client component Avatar twice on the author: the second site's key crosses as a prop.
  expect(page).toContain('<p id="author-sizes"><img class="avatar" src="/ada-64.png" alt="Ada" width="64" height="64"/><img class="avatar" src="/ada-24.png" alt="Ada" width="24" height="24"/></p>');
  // Two sites of Avatar on one user, two sizes: the header's reads the shared key, the row's its own.
  expect(page).toContain('<p id="first-commenter"><img class="avatar" src="/server/grace-48.png" alt="Grace" width="48" height="48"/></p>');
  expect(page).toContain('<ul id="open"><li>Ship</li></ul>');
  // The page's todo and the preload of its comments; LiveStatus reads the todo from the cache.
  expect(asked).toEqual(['server todo t1', 'server todo t1', 'server comments 5']);
});

it("restores what <Hydrate> sent into the browser's mockClient(), which answers only the rest", async () => {
  api = connect(mockClient(fixture('server')));
  const page = await TodoPage({ params: Promise.resolve({ id: 't1' }) });
  // Next's <Hydrate> waits for the page's preloads; outside React Server Components it sends
  // what is in when it renders, so the test lets the preload of the comments come in first.
  await new Promise((resolve) => setTimeout(resolve));
  const shown = await html(page, mockClient(fixture('browser')));
  expect(shown).toContain('<span id="status">OPEN</span>');
  // Comments and Avatar are client components: both sizes come from what <Hydrate> sent.
  expect(shown).toContain('<li><img class="avatar" src="/server/grace-16.png" alt="Grace" width="16" height="16"/>Looks good<!-- --> (<!-- -->Grace<!-- -->)</li>');
  expect(shown).toContain('<p id="first-commenter"><img class="avatar" src="/server/grace-48.png" alt="Grace" width="48" height="48"/></p>');
  expect(shown).toContain('<ul id="open"><li>Ship</li></ul>');
  // LiveStatus and Comments render what the page fetched and preloaded, OpenList what its own
  // <Hydrate> sent: the browser's fixture is asked for none of it.
  expect(asked).toEqual(['server todo t1', 'server todo t1', 'server comments 5']);
});

it("shows the inbox's first page the page fetched, in the browser's client without asking it", async () => {
  api = connect(mockClient(fixture('server')));
  const page = await InboxPage();
  const shown = await html(page, mockClient(fixture('browser')));
  expect(shown).toContain('<ol id="inbox"><li>Write tests</li><li>Ship</li></ol><button id="inbox-more">Load more</button>');
  // A feed definition's page one, preloaded by the server component: Inbox and Compose read it from what <Hydrate> sent.
  expect(asked).toEqual(['server inbox page one']);
});
