/**
 * `<Hydrate directives>` on a server (no `window`): what the browser's client sends for the
 * config's operation directives is written at the boundary, as `url` is. The payload's config
 * carries exactly those values, never the server api's own; the tab's client made from it sends
 * them, so the server's results are the requests it makes (the same keys). In development the
 * payload has a fingerprint of each of the server api's values, never the value.
 */
import { createRequest } from '@urql/core';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import { connect as connectRuntime, type CompiledDefinition } from '../src/client.ts';
import { Hydrate } from '../src/hydrate.ts';
import { tabClient, tabId, type HydrationPayload } from '../src/hydration.ts';
import { toDocument } from '../src/index.ts';
import { resetHydration } from '../src/testing.ts';
import { build } from './compiled-project.ts';
import { CONFIG, FILES, SDL, server, type Exports } from './operation-directives.ts';

afterEach(resetHydration);

const payloadOf = (node: unknown) => (node as { props: HydrationPayload }).props;

describe("<Hydrate directives>: what the browser's client sends, written at the boundary", () => {
  let exports: Exports;
  beforeAll(async () => {
    exports = (await build('operation-directives-hydrate', 'react', SDL, FILES, 'queries.ts', CONFIG))
      .exports as Exports;
  }, compileLimit(5));

  const canadaApi = (fetch: typeof globalThis.fetch) =>
    exports.connect({
      url: 'http://127.0.0.1:9/graphql',
      fetch,
      preferGetMethod: false,
      directives: { inContext: { country: 'CA', language: 'FR' } },
    });

  it("the payload holds the values given, the tab's client sends them: the server's results are its requests", async () => {
    const { sent, fetch } = server();
    const api = canadaApi(fetch);
    await api.fetch(exports.product, 'p1');
    const payload = payloadOf(
      await Hydrate({ api, url: '/graphql', directives: { inContext: { country: 'CA', language: 'FR' } } } as never),
    );
    expect(payload.config).toEqual({
      url: '/graphql',
      serverUrl: 'http://127.0.0.1:9/graphql',
      preferGetMethod: false,
      directives: { inContext: { country: 'CA', language: 'FR' } },
    });
    // The tab's client (here, the server's HTML pass) asks with them: the key of what was sent.
    const tab = tabClient({ ...payload.config, url: 'http://127.0.0.1:9/graphql' });
    const definition = exports.product as CompiledDefinition;
    const [own] = definition.variables('p1');
    expect(Object.keys(payload.results)).toEqual([
      String(
        createRequest(toDocument(definition.artifact), { ...own, inContext_country: 'CA', inContext_language: 'FR' })
          .key,
      ),
    ]);
    sent.length = 0;
    // The tab's client has no fetch of its own: the global one, the test's server here.
    vi.stubGlobal('fetch', fetch);
    try {
      await connectRuntime(tab).fetch(definition, 'p1');
    } finally {
      vi.unstubAllGlobals();
    }
    expect(sent.map((each) => each.variables)).toEqual([
      { id: 'p1', inContext_country: 'CA', inContext_language: 'FR' },
    ]);
  });

  it("nothing of the api's values reaches the page unless given; false: the browser sends none", async () => {
    const { fetch } = server();
    const api = canadaApi(fetch);
    await api.fetch(exports.product, 'p1');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    let unsaid: HydrationPayload;
    try {
      unsaid = payloadOf(await Hydrate({ api, url: '/graphql' } as never));
    } finally {
      warn.mockRestore();
    }
    // Not said: none, as with false (and development says so, see below).
    expect(unsaid.config).toEqual({
      url: '/graphql',
      serverUrl: 'http://127.0.0.1:9/graphql',
      preferGetMethod: false,
      directives: false,
    });
    await api.fetch(exports.product, 'p2');
    const none = payloadOf(await Hydrate({ api, url: '/graphql', directives: false } as never));
    expect(none.config.directives).toBe(false);
    for (const payload of [unsaid, none]) {
      const page = JSON.stringify(payload);
      expect(page).not.toContain('"CA"');
      expect(page).not.toContain('"FR"');
    }
    // Other values, another tab client.
    expect(tabId(none.config)).not.toBe(tabId({ ...none.config, directives: { inContext: { country: 'CA' } } }));
  });

  it("development: a fingerprint of each of the server api's values, never the value", async () => {
    const { fetch } = server();
    const api = canadaApi(fetch);
    await api.fetch(exports.product, 'p1');
    const payload = payloadOf(await Hydrate({ api, directives: false } as never));
    expect(Object.keys(payload.directives ?? {})).toEqual(['inContext.country', 'inContext.language']);
    expect(Object.values(payload.directives ?? {}).join()).not.toMatch(/CA|FR/);
    const plain = exports.connect({ url: 'http://127.0.0.1:9/graphql', fetch, preferGetMethod: false });
    await plain.fetch(exports.product, 'p1');
    expect(payloadOf(await Hydrate({ api: plain, directives: false } as never)).directives).toBeUndefined();
  });

  it('development: <Hydrate> without `directives` of an api whose operations have them (a JavaScript app, a cast) says so once, naming the api and the prop, never a value', async () => {
    const { fetch } = server();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      // The api's values given, nothing asked yet; then an api without values whose operations are written with them.
      const valued = canadaApi(fetch);
      const asked = exports.connect({ url: 'http://127.0.0.1:9/other', fetch, preferGetMethod: false });
      await asked.fetch(exports.product, 'p1');
      for (const api of [valued, asked, valued])
        expect(payloadOf(await Hydrate({ api } as never)).config.directives).toBe(false);
      const said = warn.mock.calls.map(([message]) => String(message));
      expect(said).toEqual([
        'tactiql: <Hydrate api={api}> of the api of http://127.0.0.1:9/graphql is given no `directives`, and its operations are written with ' +
          "the config's operation directives (@inContext): the browser's client sends none of their values, as with directives={false}. " +
          'Say what it sends, as you say its url: <Hydrate api={api} directives={{ ... }}>, the values the browser may know, or directives={false}.',
        expect.stringContaining('of the api of http://127.0.0.1:9/other is given no `directives`'),
      ]);
      for (const message of said) expect(message).not.toMatch(/\b(CA|FR)\b/);
      // Said (false or values): nothing to say. An api that neither has values nor asked anything: nothing to tell by.
      warn.mockClear();
      const quiet = exports.connect({ url: 'http://127.0.0.1:9/quiet', fetch, preferGetMethod: false });
      expect(payloadOf(await Hydrate({ api: quiet } as never)).config).toEqual({
        url: 'http://127.0.0.1:9/quiet',
        preferGetMethod: false,
      });
      await quiet.fetch(exports.product, 'p1');
      await Hydrate({ api: quiet, directives: false } as never);
      await Hydrate({ api: quiet, directives: { inContext: { country: 'US' } } } as never);
      expect(warn).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });
});
