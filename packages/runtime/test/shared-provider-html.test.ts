/**
 * A urql Provider client made once for the server process (a module-level client in a
 * 'use client' layout) above `<Hydrate>`: restoring each request's payload into that one client
 * would put Ada's name in Grace's HTML. From the client's second request on, `<Hydrate>` renders
 * from a client of its own and restores nothing into the shared one; a per-request Provider
 * client is still the one used.
 */
import { createElement } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { connect } from '../src/client.ts';
import { Provider } from '../src/react.ts';
import { end, everything, htmlPass, hydrate, membersApi, page, viewer, visitorApi } from './visitor-page.ts';

vi.mock('@tactiql/runtime/insert-html', () => import('./insert-html-mock.ts'));
vi.mock('@tactiql/runtime/request', () => import('./request-mock.ts'));

describe('a Provider client the server shares between requests', () => {
  it("the second visitor's HTML holds only her own data (her page preloads nothing)", async () => {
    const server = membersApi();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    // A 'use client' layout's module-level client: one for the server process.
    const provided = connect({
      url: 'http://localhost/api/graphql',
      fetch: server.fetch,
      preferGetMethod: false,
    }).client;
    const adaApi = visitorApi(server.fetch, 'tok-ada');
    await adaApi.preload(viewer);
    const adaElement = await hydrate(adaApi, page);
    const ada = await htmlPass(createElement(Provider, { value: provided }, adaElement));
    expect(ada.html).toContain('<p id="me">Ada</p>');
    const graceApi = visitorApi(server.fetch, 'tok-grace');
    const graceElement = await hydrate(graceApi, page);
    const grace = await htmlPass(createElement(Provider, { value: provided }, graceElement));
    end();
    // A flagged boundary renders from its own api's client: the Provider's is not used for it at all.
    expect(warn).not.toHaveBeenCalled();
    expect(grace.html).not.toContain('Ada');
    expect(grace.html).toContain('<p id="me">Grace</p>');
    expect(everything(grace, graceElement)).not.toContain('Ada');
  });

  it("both pages preload their own viewer, rendered interleaved (Grace's server components first, her HTML pass last): each HTML holds its own", async () => {
    const server = membersApi();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const provided = connect({
      url: 'http://localhost/api/graphql',
      fetch: server.fetch,
      preferGetMethod: false,
    }).client;
    const graceApi = visitorApi(server.fetch, 'tok-grace');
    await graceApi.preload(viewer);
    const graceElement = await hydrate(graceApi, page);
    await new Promise((resolve) => setTimeout(resolve, 5));
    const adaApi = visitorApi(server.fetch, 'tok-ada');
    await adaApi.preload(viewer);
    const adaElement = await hydrate(adaApi, page);
    const ada = await htmlPass(createElement(Provider, { value: provided }, adaElement));
    expect(ada.html).toContain('<p id="me">Ada</p>');
    const grace = await htmlPass(createElement(Provider, { value: provided }, graceElement));
    end();
    // Grace's own payload, not what the shared client holds (her payload counted as older than Ada's).
    expect(grace.html).toBe(ada.html.replace('Ada', 'Grace'));
  });

  it('a Provider client made per request (each render its own) is the one the HTML pass uses, with nothing said', async () => {
    const server = membersApi();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    for (const [token, name] of [
      ['tok-ada', 'Ada'],
      ['tok-grace', 'Grace'],
    ] as const) {
      const own = connect({
        url: 'http://localhost/api/graphql',
        fetch: server.fetch,
        preferGetMethod: false,
        fetchOptions: { headers: { authorization: `Bearer ${token}` } },
      });
      const element = await hydrate(visitorApi(server.fetch, token, false), page);
      const out = await htmlPass(createElement(Provider, { value: own.client }, element));
      expect(out.html).toContain(`<p id="me">${name}</p>`);
    }
    end();
    expect(warn).not.toHaveBeenCalled();
  });

  it("apis without the flag (the Provider's client is the HTML pass's): from its second request on <Hydrate> renders from a client of its own, and says so once", async () => {
    const server = membersApi();
    globalThis.fetch = server.fetch as typeof fetch;
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const provided = connect({
      url: 'http://localhost/api/graphql',
      fetch: server.fetch,
      preferGetMethod: false,
    }).client;
    const adaApi = visitorApi(server.fetch, 'tok-ada', false);
    await adaApi.preload(viewer);
    const ada = await htmlPass(createElement(Provider, { value: provided }, await hydrate(adaApi, page)));
    expect(ada.html).toContain('<p id="me">Ada</p>');
    for (const token of ['tok-grace', 'tok-service']) {
      const element = await hydrate(visitorApi(server.fetch, token, false), page);
      const out = await htmlPass(createElement(Provider, { value: provided }, element));
      // Nothing preloaded and no flag: the HTML pass is anonymous, and leaves the query to the browser.
      expect(everything(out, element)).not.toContain('Ada');
    }
    end();
    expect(
      warn.mock.calls
        .map((call) => String(call[0]))
        .filter((said) => said.includes('serves more than one server request')),
    ).toHaveLength(1);
  });
});
