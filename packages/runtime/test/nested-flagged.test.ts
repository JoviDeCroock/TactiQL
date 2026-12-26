/**
 * Each `<Hydrate>`'s HTML pass is its own api's (QA 7b2, finding 3). A layout's `<Hydrate>`
 * of the server's own api with a page's `<Hydrate>` of the visitor's api inside it is the
 * ordinary app-router shape: the page's client components render as the visitor (the inner
 * boundary used the outer one's client, so they went out anonymously, and the development
 * note said to add the flag the page's api had; added to the layout's api, it rendered the
 * service account into the visitor's page). A boundary without the flag inside a flagged
 * one keeps the outer client, as in the browser, where one client serves the tab.
 */
import { createElement, Suspense, type ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { connect, type CompiledDefinition } from '../src/client.ts';
import { QueryBoundary, startQuery } from '../src/react.ts';
import { end, everything, htmlPass, hydrate, membersApi, page, request, visitorApi } from './visitor-page.ts';

vi.mock('@tactiql/runtime/insert-html', () => import('./insert-html-mock.ts'));
vi.mock('@tactiql/runtime/request', () => import('./request-mock.ts'));

const other: CompiledDefinition = {
  arity: 0,
  artifact: {
    kind: 'query',
    name: 'Me_notesQuery',
    id: 'notes',
    document: 'query Me_notesQuery { viewer { __typename id name } }',
    typenames: ['User'],
  },
  variables: () => [{}, undefined],
  read: (data) => (data as { viewer: { name: string } }).viewer,
};
function Notes() {
  const me = startQuery(other) as { name: string };
  return createElement('p', { id: 'notes' }, `notes of ${me.name}`);
}
const boundaryOf = (child: ReactNode, id: string) =>
  createElement(
    QueryBoundary,
    { fallback: createElement('p', { id }, 'not signed in') },
    createElement(Suspense, { fallback: 'loading' }, child),
  );

describe('a flagged <Hydrate> inside another <Hydrate>', () => {
  it("the page's flagged <Hydrate> inside a layout's <Hydrate> of the service api: its client components are rendered as the visitor, and nothing is said", async () => {
    const server = membersApi();
    globalThis.fetch = server.fetch as typeof fetch;
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    // The guide, "Signed-in apps": the server's own api for what is the same for everyone (a layout), the visitor's per request (the page).
    const service = connect({
      url: 'http://localhost/api/graphql',
      fetch: server.fetch,
      preferGetMethod: false,
      fetchOptions: { headers: { authorization: 'Bearer tok-service' } },
    });
    const visitor = visitorApi(server.fetch, 'tok-ada');
    const inner = await hydrate(visitor, page);
    expect(String((inner as unknown as { props: { visitor: string } }).props.visitor)).toMatch(/^[0-9a-f]{32}$/);
    const outer = await hydrate(service, inner);
    const out = await htmlPass(outer);
    end();
    // It went out without the visitor's token, and the note said to add the flag the page's api has.
    expect({
      html: out.html.includes('<p id="me">Ada</p>'),
      sent: server.requests.map((sent) => sent.authorization),
      said: [...warn.mock.calls, ...error.mock.calls].map((call) => String(call[0])),
    }).toEqual({ html: true, sent: ['Bearer tok-ada'], said: [] });
  });

  it("control: the same page without the layout's <Hydrate> is rendered as the visitor", async () => {
    const server = membersApi();
    const out = await request(visitorApi(server.fetch, 'tok-ada'));
    out.end();
    expect(out.html).toContain('<p id="me">Ada</p>');
    expect(server.requests.map((sent) => sent.authorization)).toEqual(['Bearer tok-ada']);
  });

  it("the flag on the layout's service api as well (what the old note led to): the page's components are still the visitor's", async () => {
    const server = membersApi();
    globalThis.fetch = server.fetch as typeof fetch;
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const service = connect({
      url: 'http://localhost/api/graphql',
      fetch: server.fetch,
      preferGetMethod: false,
      fetchOptions: { headers: { authorization: 'Bearer tok-service' } },
      clientComponentsAsVisitor: true,
    });
    const visitor = visitorApi(server.fetch, 'tok-ada');
    const inner = await hydrate(visitor, page);
    const outer = await hydrate(service, inner);
    const out = await htmlPass(outer);
    end();
    expect(out.html).toContain('<p id="me">Ada</p>');
    expect(out.html).not.toContain('Service');
  });

  /** A layout with a client component of its own (Notes) and the page (Me) inside a nested Suspense boundary. */
  const layoutWith = (pageElement: ReactNode) =>
    createElement(
      'main',
      null,
      boundaryOf(createElement(Notes), 'notes'),
      boundaryOf(createElement('section', null, pageElement), 'page'),
    );

  it("layout of the service api, page of the visitor's api: the page as the visitor; the layout's component without the service token, and the note names the api it went without", async () => {
    const server = membersApi();
    globalThis.fetch = server.fetch as typeof fetch;
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const service = connect({
      url: 'http://localhost/api/graphql',
      fetch: server.fetch,
      preferGetMethod: false,
      fetchOptions: { headers: { authorization: 'Bearer tok-service' } },
    });
    const visitor = visitorApi(server.fetch, 'tok-ada');
    const inner = await hydrate(visitor, page);
    const outer = await hydrate(service, layoutWith(inner));
    const out = await htmlPass(outer);
    end();
    expect(out.html).toContain('<p id="me">Ada</p>');
    expect(out.html).not.toContain('Service');
    const sent = Object.fromEntries(server.requests.map((each) => [each.operation, each.authorization]));
    expect(sent).toEqual({ Me_viewerQuery: 'Bearer tok-ada', Me_notesQuery: null });
    const said = warn.mock.calls.map((call) => String(call[0])).join('\n');
    expect(said).toContain("Me_notesQuery was sent by the server's HTML pass");
    expect(said).toContain('the api of http://localhost/api/graphql');
    expect(said).not.toContain('Me_viewerQuery');
  });

  it("layout of the visitor's api, page of the service api: both as the visitor (the inner boundary keeps the outer client, as the browser does); the service token is never sent", async () => {
    const server = membersApi();
    globalThis.fetch = server.fetch as typeof fetch;
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const service = connect({
      url: 'http://localhost/api/graphql',
      fetch: server.fetch,
      preferGetMethod: false,
      fetchOptions: { headers: { authorization: 'Bearer tok-service' } },
    });
    const visitor = visitorApi(server.fetch, 'tok-ada');
    const inner = await hydrate(service, page);
    const outer = await hydrate(visitor, layoutWith(inner));
    const out = await htmlPass(outer);
    end();
    expect(out.html).toContain('<p id="me">Ada</p>');
    expect(out.html).toContain('<p id="notes">notes of Ada</p>');
    expect(server.requests.map((each) => each.authorization)).toEqual(['Bearer tok-ada', 'Bearer tok-ada']);
    expect(everything(out, outer)).not.toContain('tok-');
  });
});
