/**
 * Features an app loads where it uses them (see features.ts): a feature installed after a screen's
 * queries are mounted (the chunk of a lazy route) does what it does when it was there from the
 * start, with the same requests; installing it twice keeps one; a call that needs a feature
 * nothing installed says which import is missing.
 */
import { Client, cacheExchange, fetchExchange } from '@urql/core';
import { Window } from 'happy-dom';
import { describe, expect, it, vi } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import type { OperationArtifact, Pages } from '../src/index.ts';
import { until } from './scenarios.ts';

const window = new Window({ url: 'http://localhost/' });
for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event'] as const) {
  Object.defineProperty(globalThis, key, { value: key === 'window' ? window : window[key], configurable: true, writable: true });
}
const react = await import('react');
const reactDOM = await import('react-dom/client');
const h = react.createElement as (...args: any[]) => any;

const fields = '{ rows { __typename id text } next }';
const parent: OperationArtifact = {
  kind: 'query',
  name: 'LateFeedParentQuery',
  id: 'late-feed-parent',
  document: `query LateFeedParentQuery { issue { __typename id title comments(after: null) ${fields} } }`,
  typenames: ['Issue', 'Comment'],
};
const pages: OperationArtifact = {
  kind: 'query',
  name: 'LateFeedQuery',
  id: 'late-feed',
  document: `query LateFeedQuery($after: String) { issue { __typename id comments(after: $after) ${fields} } }`,
  typenames: ['Issue', 'Comment'],
  keys: { Comment: ['id'] },
  feed: { path: ['issue'], keys: ['id'], type: 'Issue', via: 'refetchFrom' },
};

type Page = { rows: { text: string }[]; next: string | null };
type Issue = { title: string; comments: Page };

/** A fresh runtime: its own feature slots, nothing installed. */
async function freshRuntime() {
  vi.resetModules();
  const features = await import('../src/features.ts');
  const feeds = await import('../src/feeds.ts');
  const bindings = await import('../src/react.ts');
  return { features, feeds, bindings };
}

function serve(requested: (string | null)[]) {
  const list = ['1', '2', '3', '4', '5'];
  return new Client({
    url: 'http://localhost/graphql',
    preferGetMethod: false,
    exchanges: [cacheExchange, fetchExchange],
    fetch: async (_url, init) => {
      const input = JSON.parse(String(init?.body)) as { variables?: { after?: string } };
      const after = input.variables?.after ?? null;
      requested.push(after);
      const start = after !== null ? list.indexOf(after) + 1 : 0;
      const rows = list.slice(start, start + 2).map((id) => ({ __typename: 'Comment', id, text: id }));
      return Response.json({ data: { issue: { __typename: 'Issue', id: 'issue-1', title: 'Issue', comments: {
        __typename: 'Comments', rows, next: start + 2 < list.length ? rows.at(-1)!.id : null,
      } } } });
    },
  });
}

/**
 * A screen whose query is mounted first; its feed (the route a click opens) after `install`
 * ran: installed from the start, or only then, as the chunk of a lazy route installs it.
 */
async function lateFeed(late: boolean): Promise<{ text: string; requested: (string | null)[]; shown: string[] }> {
  const { feeds, bindings } = await freshRuntime();
  if (!late) feeds.installFeeds();
  const requested: (string | null)[] = [];
  const shown: string[] = [];
  let feed!: Pages<unknown>;
  function Feed({ issue }: { issue: Issue }) {
    feed = bindings.startPages(pages, (after: unknown = null) => [{ after }, after], issue, (source: Issue) => source.comments, (page: Page) => page.next) as Pages<unknown>;
    const text = (feed.pages as Page[]).flatMap((page) => page.rows).map((row) => row.text).join(',');
    shown.push(text);
    return h('p', null, text);
  }
  function Screen({ open }: { open: boolean }) {
    const data = bindings.startQuery(parent) as { issue: Issue };
    return h('div', null, h('h1', null, data.issue.title), open ? h(Feed, { issue: data.issue }) : null);
  }
  const client = serve(requested);
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = reactDOM.createRoot(container);
  const render = (open: boolean) =>
    root.render(h(react.StrictMode, null, h(bindings.Provider, { value: client },
      h(bindings.QueryBoundary, { pending: 'loading', fallback: (error: Error) => error.message }, h(Screen, { open })))));
  try {
    render(false);
    await until(() => expect(container.textContent).toBe('Issue'));
    if (late) feeds.installFeeds();
    render(true);
    await until(() => expect(container.textContent).toBe('Issue1,2'));
    await feed.loadMore();
    await until(() => expect(container.textContent).toBe('Issue1,2,3,4'));
    await bindings.refetch(feed);
    await until(() => expect(requested.length).toBe(4));
    return { text: container.textContent!, requested, shown: [...new Set(shown)] };
  } finally {
    root.unmount();
    container.remove();
  }
}

describe('features', () => {
  it('shows a feed installed after its screen\'s query mounted as one installed from the start, with the same requests', async () => {
    const early = await lateFeed(false);
    const late = await lateFeed(true);
    // The parent's query, page two, and both again for the refetch (a nested feed's first page is its parent's).
    expect(early.requested).toEqual([null, '2', null, '2']);
    expect(late).toEqual(early);
  }, compileLimit(1));

  it('keeps the first install of a feature when it is installed again', async () => {
    const { features, feeds } = await freshRuntime();
    expect(features.features.pages).toBeUndefined();
    feeds.installFeeds();
    const first = features.features.pages;
    expect(first).toBeTypeOf('function');
    // A module run again by a hot update, or a second entry, installs it again.
    const again = await import('../src/feeds.ts');
    again.installFeeds();
    feeds.installFeeds();
    expect(features.features.pages).toBe(first);
  });

  it('says which import is missing when a feed starts with feeds not installed, in a render', async () => {
    const { bindings } = await freshRuntime();
    const client = serve([]);
    function Feed() {
      bindings.startPages(pages, (after: unknown = null) => [{ after }, after], { comments: { rows: [], next: null } }, (source: Issue) => source.comments, (page: Page) => page.next);
      return null;
    }
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = reactDOM.createRoot(container);
    // React logs the error the boundary caught.
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      root.render(h(bindings.Provider, { value: client }, h(bindings.QueryBoundary, { fallback: (error: Error) => error.message }, h(Feed))));
      await until(() => expect(container.textContent).toContain('startPages() needs @tactiql/runtime/feeds, which is not loaded'));
      expect(container.textContent).toContain("import { installFeeds } from '@tactiql/runtime/feeds'; installFeeds();");
    } finally {
      logged.mockRestore();
      root.unmount();
      container.remove();
    }
  }, compileLimit(1));

  it('says which import is missing when a query with parts starts with later not installed, in a render', async () => {
    const { bindings } = await freshRuntime();
    const page: OperationArtifact = {
      kind: 'query',
      name: 'LatePartsQuery',
      id: 'late-parts',
      document: 'query LatePartsQuery { issue { __typename id title ...Comments_issue @defer(label: "Page_Comments") } } fragment Comments_issue on Issue { comments { __typename rows { __typename id text } } }',
      typenames: ['Issue', 'Comment'],
      parts: [{ label: 'Page_Comments', fragment: 'Comments_issue', path: ['issue'] }],
    };
    const requested: (string | null)[] = [];
    function Page() {
      return (bindings.startQuery(page) as { issue: Issue }).issue.title;
    }
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = reactDOM.createRoot(container);
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      root.render(h(bindings.Provider, { value: serve(requested) }, h(bindings.QueryBoundary, { fallback: (error: Error) => error.message }, h(Page))));
      await until(() => expect(container.textContent).toContain('needs @tactiql/runtime/later, which is not loaded'));
      expect(container.textContent).toContain("import { installLater } from '@tactiql/runtime/later'; installLater();");
      // Nothing is sent without it.
      expect(requested).toEqual([]);
    } finally {
      logged.mockRestore();
      root.unmount();
      container.remove();
    }
  }, compileLimit(1));

  it('says which import is missing when a mutation or a subscription starts with mutations not installed; an api made before sends once they are', async () => {
    const { bindings } = await freshRuntime();
    const { connect } = await import('../src/client.ts');
    const requested: (string | null)[] = [];
    const client = serve(requested);
    // Made before the store loads: connect() in a module that runs first, the mutation in a lazy route.
    const api = connect(client);
    const save: OperationArtifact = { kind: 'mutation', name: 'SaveIssue', id: 'save-issue', document: 'mutation SaveIssue { issue { __typename id title } }', typenames: ['Issue'], entities: { Issue: { keys: ['id'], fields: ['title'] } } };
    const events: OperationArtifact = { kind: 'subscription', name: 'IssueEvents', id: 'issue-events', document: 'subscription IssueEvents { issue { __typename id title } }', typenames: ['Issue'] };
    const line = "import { installMutations } from '@tactiql/runtime/mutations'; installMutations();";
    expect(() => api.mutation(save, 'issue')).toThrow('a mutation needs @tactiql/runtime/mutations, which is not loaded');
    function Mutator() {
      bindings.startMutation();
      return null;
    }
    function Events() {
      (bindings.startSubscription() as unknown as (artifact: OperationArtifact, field: string) => unknown)(events, 'issue');
      return null;
    }
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = reactDOM.createRoot(container);
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      for (const [call, Component] of [['startMutation()', Mutator], ['startSubscription()', Events]] as const) {
        root.render(h(bindings.Provider, { value: client }, h(bindings.QueryBoundary, { key: call, fallback: (error: Error) => error.message }, h(Component))));
        await until(() => expect(container.textContent).toContain(`${call} needs @tactiql/runtime/mutations, which is not loaded`));
        expect(container.textContent).toContain(line);
      }
      expect(requested).toEqual([]);
      // Installed now, as the chunk of a lazy route does: the api made before sends through it.
      (await import('../src/mutations.ts')).installMutations();
      expect(await api.mutation(save, 'issue')).toMatchObject({ id: 'issue-1', title: 'Issue' });
      expect(requested).toEqual([null]);
    } finally {
      logged.mockRestore();
      root.unmount();
      container.remove();
    }
  }, compileLimit(1));

  it('says which import is missing when a mutation or an event inserts or removes with lists not installed', async () => {
    vi.resetModules();
    const { installMutations } = await import('../src/mutations.ts');
    const views = await import('../src/views.ts');
    installMutations();
    const client = serve([]);
    const add: OperationArtifact = { kind: 'mutation', name: 'AddComment', id: 'add-comment', document: 'mutation AddComment { addComment { __typename id text } }', typenames: ['Comment'], entities: { Comment: { keys: ['id'], fields: ['text'] } } };
    const into = { parent: null, key: 'comments', type: 'Comment' };
    const value = { __typename: 'Comment', id: 'c9', text: 'new' };
    const missing = "needs @tactiql/runtime/lists, which is not loaded";
    const line = "import { installLists } from '@tactiql/runtime/lists'; installLists();";
    for (const request of [{ insert: { into, value } }, { remove: value }]) {
      expect(() => views.start(client, add, request)).toThrow(missing);
      expect(() => views.start(client, add, request)).toThrow(line);
    }
    const data = { addComment: value };
    expect(() => views.event(client, { ...add, kind: 'subscription' }, data, undefined, { insert: { into }, overlays: new Map() })).toThrow(line);
    expect(() => views.event(client, { ...add, kind: 'subscription' }, data, undefined, { remove: true, overlays: new Map() })).toThrow(line);
    // A mutation without them needs no lists.
    expect(() => views.start(client, add, {}).fail()).not.toThrow();
  });

  it('says which import is missing when a mutation writes an optimistic value or a patch with patches not installed', async () => {
    vi.resetModules();
    const { installMutations } = await import('../src/mutations.ts');
    const views = await import('../src/views.ts');
    installMutations();
    const client = serve([]);
    const shape = { keys: { Comment: ['id'] } };
    const edit: OperationArtifact = { kind: 'mutation', name: 'EditComment', id: 'edit-comment', document: 'mutation EditComment { editComment { __typename id text } }', typenames: ['Comment'], entities: { Comment: { keys: ['id'], fields: ['text'] } }, optimistic: shape, patch: { keys: {}, typed: { Comment: shape } } };
    const line = "import { installPatches } from '@tactiql/runtime/patches'; installPatches();";
    expect(() => views.start(client, edit, { optimistic: { id: 'c1', text: 'new' } })).toThrow('needs @tactiql/runtime/patches, which is not loaded');
    expect(() => views.start(client, edit, { patch: { __typename: 'Comment', id: 'c1', text: 'new' } })).toThrow(line);
    // The same call without them needs no patches.
    expect(() => views.start(client, edit, {}).fail()).not.toThrow();
  });
});
