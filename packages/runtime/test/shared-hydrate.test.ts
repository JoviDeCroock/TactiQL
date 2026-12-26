/**
 * An api made for every request on purpose (`connect({ url, shared: true })`) shares its options,
 * never one request's results with another request's page. Two visitors whose queries differ by a
 * variable (the visitor's token, here the todo each reads): each page's `<Hydrate>` payload, and
 * what the HTML pass streams, holds only what that page's render ran or preloaded: not the other's
 * result, not its key, not a count of its responses. With React Server Components the render is
 * React's request (two requests at once, in a process of its own with the react-server condition,
 * as Next runs it); without one (`<Hydrate>` of `@tactiql/runtime/react` under `renderToString`),
 * nothing tells two requests apart, and a shared api sends nothing.
 */
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRequest } from '@urql/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import { connect, warnPreloadMismatch, type CompiledDefinition } from '../src/client.ts';
import { HydrateNow } from '../src/hydrate.ts';
import { openStream, streamedScript } from '../src/hydration.ts';
import { toDocument } from '../src/index.ts';
import { resetHydration } from '../src/testing.ts';
// The page's definition, as the server half runs it (a module without types, as the other Flight tests read it).
const { todoPage } = (await import('./flight/definitions.mjs' as string)) as { todoPage: CompiledDefinition };

afterEach(resetHydration);

const customer: CompiledDefinition = {
  arity: 1,
  artifact: {
    kind: 'query',
    name: 'Account_customerQuery',
    id: 'customer',
    document:
      'query Account_customerQuery($token: String!) { customer(customerAccessToken: $token) { __typename id email } }',
    typenames: ['Customer'],
  },
  variables: (token) => [{ token }, undefined],
  read: (data) => (data as { customer: unknown }).customer,
};
const keyOf = (definition: CompiledDefinition, variables: Record<string, unknown>) =>
  createRequest(toDocument(definition.artifact), variables).key;

/** A storefront API: the customer of the token in the variables. */
function storefront() {
  const emails: Record<string, string> = { 'tok-ada': 'ada@example.invalid', 'tok-grace': 'grace@example.invalid' };
  const requests: string[] = [];
  const fetch = async (_url: unknown, init?: RequestInit) => {
    const { variables } = JSON.parse(String(init?.body)) as { variables: { token: string } };
    requests.push(variables.token);
    await new Promise((resolve) => setTimeout(resolve, 2));
    return Response.json({
      data: { customer: { __typename: 'Customer', id: `c-${variables.token}`, email: emails[variables.token] } },
    });
  };
  return { fetch, requests };
}

describe('React Server Components: two requests at once on a shared api', () => {
  // Ada's fetch is on its way when Grace's request comes; Grace's <Hydrate> renders first, her
  // preload is not awaited, Ada's <Later> part arrives while Grace's page streams, and Grace's
  // second <Hydrate> (in a boundary that streams later) renders after it.
  const pages = () => {
    const at = (path: string) => fileURLToPath(new URL(path, import.meta.url));
    const output = execFileSync(
      process.execPath,
      ['--conditions', 'react-server', '--import', at('./flight/register.mjs'), at('./flight/server-shared.mjs')],
      {
        encoding: 'utf8',
        env: { ...process.env, NODE_ENV: 'production' },
      },
    );
    const lines = output
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as { page?: string; chunk?: string; done?: true });
    expect(lines.at(-1)).toEqual({ done: true });
    const text = (page: string) =>
      lines
        .filter((line) => line.page === page)
        .map((line) => line.chunk)
        .join('');
    return { ada: text('ada'), grace: text('grace') };
  };

  it(
    "each page's payload holds its own results only: not the other's data, key or response count",
    () => {
      const { ada, grace } = pages();
      const [adaKey, graceKey] = [keyOf(todoPage, { id: 't1' }), keyOf(todoPage, { id: 't2' })];
      // Grace's page: her todo, nothing of Ada's (her todo's text, its part's comment, its key).
      expect(grace).toContain(`\\"text\\":\\"second\\"`);
      expect(grace).toContain(`"${graceKey}":`);
      expect(grace).not.toContain('first');
      expect(grace).not.toContain('hello');
      expect(grace).not.toContain(`"${adaKey}"`);
      // Her result (its first part, then the rest) is the first response of its key: a number does not count Ada's.
      expect(new Set([...grace.matchAll(/"r":(\d+)/g)].map((match) => match[1]))).toEqual(new Set(['1']));
      // Ada's page: her own result and its part, though Grace's <Hydrate> rendered first.
      expect(ada).toContain(`"${adaKey}":`);
      expect(ada).toContain(`\\"text\\":\\"first\\"`);
      expect(ada).toContain('hello');
      expect(ada).not.toContain('second');
      expect(ada).not.toContain(`"${graceKey}"`);
    },
    compileLimit(2),
  );
});

describe('<Hydrate> without a render scope (renderToString, a worker, a test)', () => {
  it('a shared api sends nothing: nothing tells two requests apart', async () => {
    const server = storefront();
    const shared = connect({
      url: 'http://127.0.0.1:9/graphql',
      fetch: server.fetch,
      preferGetMethod: false,
      shared: true,
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      // Ada's request preloads with her token; Grace's request with hers, then her <Hydrate>.
      void shared.preload(customer, 'tok-ada');
      await shared.preload(customer, 'tok-grace');
      await new Promise((resolve) => setTimeout(resolve, 10));
      const grace = HydrateNow({ api: shared }) as { props: { results: Record<string, unknown> } };
      const sent = JSON.stringify(grace.props.results);
      expect(sent).not.toContain('ada@example.invalid');
      expect(sent).not.toContain(String(keyOf(customer, { token: 'tok-ada' })));
      expect(grace.props.results).toEqual({});
      // Development says so once, with the fix as code.
      HydrateNow({ api: shared });
      expect(warn.mock.calls.map(([message]) => String(message))).toEqual([
        'tactiql: <Hydrate> sends nothing of connect({ url: "http://127.0.0.1:9/graphql", shared: true }), and the browser asks for it ' +
          "again: the api holds every request's results, and outside React Server Components nothing tells which of them this " +
          "page's render ran. Make the api where the request is handled (an Express route, a worker's fetch, Vite's SSR entry) " +
          'and give it to this <Hydrate>: const api = connect({ url: "http://127.0.0.1:9/graphql" }); ... <Hydrate api={api}>',
      ]);
    } finally {
      warn.mockRestore();
    }
  });

  it('an api of one request sends what it ran, as before', async () => {
    const server = storefront();
    const api = connect({ url: 'http://127.0.0.1:9/graphql', fetch: server.fetch, preferGetMethod: false });
    await api.preload(customer, 'tok-ada');
    const page = HydrateNow({ api }) as { props: { results: Record<string, { data?: string; r?: number }> } };
    expect(Object.keys(page.props.results)).toEqual([String(keyOf(customer, { token: 'tok-ada' }))]);
    expect(Object.values(page.props.results)[0]).toMatchObject({
      data: expect.stringContaining('ada@example.invalid'),
      r: 1,
    });
  });
});

describe('development warnings on a shared api', () => {
  it("one request's preload is not another request's render's: no mismatch is said, and no value is printed", async () => {
    const server = storefront();
    const shared = connect({
      url: 'http://127.0.0.1:7/graphql',
      fetch: server.fetch,
      preferGetMethod: false,
      shared: true,
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      await shared.preload(customer, 'tok-ada');
      // Grace's render of the same definition, moments later.
      warnPreloadMismatch(shared.client, customer.artifact, keyOf(customer, { token: 'tok-grace' }), {
        token: 'tok-grace',
      });
      expect(warn).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });
});

describe('the HTML pass (what client components fetched, streamed in scripts)', () => {
  it('a client two renders stream from streams nothing of either from then on; one that is shared streams nothing', async () => {
    const server = storefront();
    // An api of no request in particular, used by two renders of the HTML pass.
    const many = connect({ url: 'http://127.0.0.1:9/graphql', fetch: server.fetch, preferGetMethod: false });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      expect(openStream(many.client)).toBe(true);
      await many.fetch(customer, 'tok-ada');
      // Grace's render fetches before it opened its stream, while Ada's still streams.
      await many.fetch(customer, 'tok-grace');
      expect(openStream(many.client)).toBe(true);
      expect(streamedScript(many.client, 'tab')).toBeUndefined();
      // Shared on purpose: what a render fetched cannot be told from another's, whatever the order.
      const shared = connect({
        url: 'http://127.0.0.1:8/graphql',
        fetch: server.fetch,
        preferGetMethod: false,
        shared: true,
      });
      expect(openStream(shared.client)).toBe(true);
      await shared.fetch(customer, 'tok-ada');
      await shared.fetch(customer, 'tok-grace');
      expect(streamedScript(shared.client, 'tab') ?? '').not.toContain('ada@example.invalid');
    } finally {
      warn.mockRestore();
    }
  });
});
