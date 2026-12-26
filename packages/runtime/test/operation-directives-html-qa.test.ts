import { Writable } from 'node:stream';
import { Window } from 'happy-dom';
import { createElement as h, useEffect, type ReactNode } from 'react';
import { hydrateRoot } from 'react-dom/client';
import { renderToPipeableStream } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import { connect, type CompiledDefinition } from '../src/client.ts';
import { Hydrate } from '../src/hydrate.ts';
import { QueryBoundary, startQuery } from '../src/react.ts';
import { resetHydration } from '../src/testing.ts';
import { viewOf } from './compiled-project.ts';
import { server } from './operation-directives.ts';
import { until } from './scenarios.ts';

const { product } = (await import('./flight/shared-price-definition.mjs' as string)) as { product: CompiledDefinition };
const canada = { inContext: { country: 'CA' } };
const us = { inContext: { country: 'US' } };
const url = 'http://localhost/graphql';

afterEach(async () => {
  await new Promise((resolve) => setImmediate(resolve));
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  resetHydration();
});

function browser() {
  const window = new Window({ url });
  for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event'] as const) {
    vi.stubGlobal(key, key === 'window' ? window : window[key]);
  }
  return window;
}

function renderedHtml(tree: ReactNode) {
  return new Promise<string>((resolve, reject) => {
    let html = '';
    const out = new Writable({
      write(chunk, _encoding, callback) {
        html += chunk.toString();
        callback();
      },
    });
    out.on('finish', () => resolve(html));
    const stream = renderToPipeableStream(tree, { onAllReady: () => stream.pipe(out), onError: reject });
  });
}

function Price({ committed }: { committed?: (() => void) | undefined }) {
  const price = startQuery(product, 'p1') as string;
  useEffect(() => {
    committed?.();
  }, [committed]);
  return h('p', null, price);
}

const price = (committed?: () => void) =>
  h(QueryBoundary, { pending: 'loading', fallback: 'failed' }, h(Price, { committed }));

it(
  'renders and hydrates in the browser’s initial country when the server preloaded another country',
  async () => {
    const fixture = server();
    vi.stubGlobal('fetch', fixture.fetch);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const api = connect({ url: `${url}/initial`, preferGetMethod: false, fetch: fixture.fetch, directives: canada });
    expect(await api.fetch(product, 'p1')).toBe('CA 10');
    let committed = false;
    const tree = await Hydrate({
      api,
      directives: us,
      children: price(() => {
        committed = true;
      }),
    });
    const html = await renderedHtml(tree);
    expect(html).toContain('<p>US 10</p>');
    expect(html).not.toContain('CA 10');
    expect(fixture.sent.map(({ country }) => country)).toEqual(['CA', 'US']);

    const window = browser();
    const container = window.document.createElement('div');
    container.innerHTML = html;
    window.document.body.append(container);
    const errors: unknown[] = [];
    const root = hydrateRoot(container as never, tree, { onRecoverableError: (error) => errors.push(error) });
    try {
      await until(() => expect(committed).toBe(true));
      expect({ output: container.textContent, countries: fixture.sent.map(({ country }) => country), errors }).toEqual({
        output: 'US 10',
        countries: ['CA', 'US'],
        errors: [],
      });
      expect(warn.mock.calls.flat().join(' ')).toContain('inContext.country');
    } finally {
      root.unmount();
    }
  },
  compileLimit(2),
);

it(
  'a nested Hydrate with its own directive values renders the separate country in both passes',
  async () => {
    const fixture = server();
    vi.stubGlobal('fetch', fixture.fetch);
    const endpoint = `${url}/nested`;
    const caApi = connect({ url: endpoint, preferGetMethod: false, fetch: fixture.fetch, directives: canada });
    const usApi = connect({ url: endpoint, preferGetMethod: false, fetch: fixture.fetch, directives: us });
    await caApi.preload(product, 'p1');
    await usApi.preload(product, 'p1');
    const inner = await Hydrate({ api: usApi, directives: us, children: price() });
    const outer = await Hydrate({ api: caApi, directives: canada, children: h('section', null, price(), inner) });
    const html = await renderedHtml(outer);
    const window = browser();
    const view = await viewOf('react', window as never);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      view.render(outer);
      await until(() => expect(view.text()).toMatch(/10.*10/));
      expect({
        html,
        browser: view.text(),
        requests: fixture.sent.map(({ country }) => country),
        warnings: warn.mock.calls,
      }).toEqual({
        html: '<section><!--$--><p>CA 10</p><!--/$--><!--$--><p>US 10</p><!--/$--></section>',
        browser: 'CA 10US 10',
        requests: ['CA', 'US'],
        warnings: [],
      });
    } finally {
      view.unmount();
    }
  },
  compileLimit(2),
);

it.each([
  ['different key order', { country: 'CA', language: 'FR' }, { language: 'FR', country: 'CA' }, { language: 'FR' }],
  ['undefined and absent', { country: 'CA', language: undefined }, { country: 'CA' }, {}],
] as const)(
  'uses one browser request for equivalent directives (%s)',
  async (scenario, a, b, variables) => {
    const fixture = server();
    vi.stubGlobal('fetch', fixture.fetch);
    const api = connect({
      url: `${url}/${encodeURIComponent(scenario)}`,
      preferGetMethod: false,
      fetch: fixture.fetch,
    });
    const first = await Hydrate({ api, directives: { inContext: a }, children: price() });
    const second = await Hydrate({ api, directives: { inContext: b }, children: price() });
    const window = browser();
    const view = await viewOf('react', window as never);
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      view.render(h('section', null, first, second));
      await until(() => expect(view.text()).toBe('CA 10CA 10'));
      expect(fixture.sent.map((each) => each.variables)).toEqual([{ id: 'p1', country: 'CA', ...variables }]);
    } finally {
      view.unmount();
    }
  },
  compileLimit(2),
);
