import { execFileSync } from 'node:child_process';
import { Readable, Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { createRequest } from '@urql/core';
import type { ReactNode } from 'react';
import { renderToPipeableStream } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import type { CompiledDefinition } from '../src/client.ts';
import { toDocument } from '../src/index.ts';
import { resetHydration } from '../src/testing.ts';

const { product } = (await import('./flight/shared-price-definition.mjs' as string)) as { product: CompiledDefinition };
const { todoPage } = (await import('./flight/definitions.mjs' as string)) as { todoPage: CompiledDefinition };
const at = (path: string) => fileURLToPath(new URL(path, import.meta.url));
const keyOf = (definition: CompiledDefinition, variables: Record<string, unknown>) =>
  String(createRequest(toDocument(definition.artifact), variables).key);

// Next.js's HTML pass, which these pages are rendered as, has its way to insert HTML (`useServerInsertedHTML`): here one that keeps nothing.
vi.mock('@tactiql/runtime/insert-html', () => ({ useInsertHTML: () => () => {} }));

afterEach(() => {
  vi.unstubAllGlobals();
  resetHydration();
});

function flight(scenario: string) {
  const output = execFileSync(
    process.execPath,
    [
      '--conditions',
      'react-server',
      '--import',
      at('./flight/register.mjs'),
      at('./flight/server-shared-qa.mjs'),
      scenario,
    ],
    { encoding: 'utf8', env: { ...process.env, NODE_ENV: 'production' }, timeout: compileLimit(2) },
  );
  return JSON.parse(output) as { first: string; second: string; sent: string[] };
}

async function html(payload: string) {
  const modules: Record<string, unknown> = {
    [new URL('../dist/hydrate-client.js', import.meta.url).href]: await import('../src/hydrate-client.ts'),
    [new URL('../dist/boundary-client.js', import.meta.url).href]: await import('../src/boundary-client.ts'),
    [new URL('./flight/SharedPrice.mjs', import.meta.url).href]: await import('./flight/SharedPrice.mjs' as string),
  };
  vi.stubGlobal('__webpack_require__', (id: string) => modules[id]);
  vi.stubGlobal('__webpack_chunk_load__', () => Promise.resolve());
  const { createFromNodeStream } = (await import('react-server-dom-webpack/client.node' as string)) as {
    createFromNodeStream(stream: Readable, manifest: object): Promise<ReactNode>;
  };
  const moduleMap = new Proxy({}, { get: (_, id) => new Proxy({}, { get: (_, name) => ({ id, chunks: [], name }) }) });
  const tree = await createFromNodeStream(Readable.from([payload]), {
    moduleMap,
    serverModuleMap: null,
    moduleLoading: null,
  });
  return new Promise<string>((resolve, reject) => {
    let output = '';
    const out = new Writable({
      write(chunk, _encoding, callback) {
        output += chunk.toString();
        callback();
      },
    });
    out.on('finish', () => resolve(output));
    out.on('error', reject);
    const stream = renderToPipeableStream(tree, { onAllReady: () => stream.pipe(out), onError: reject });
  });
}

function results(payload: string) {
  const batches: Record<string, { data: string }>[] = [];
  for (const row of payload.split('\n')) {
    if (!/^[\da-f]+:\[/.test(row) || !row.includes('"results":')) continue;
    const element = JSON.parse(row.slice(row.indexOf(':') + 1)) as [
      unknown,
      unknown,
      unknown,
      { results?: Record<string, { data: string }> },
    ];
    if (element[3].results) batches.push(element[3].results);
  }
  expect(batches).toHaveLength(1);
  return Object.fromEntries(Object.entries(batches[0]!).map(([key, result]) => [key, JSON.parse(result.data)]));
}

const ordinary = {
  different: { ids: ['first', 'second'], prices: ['first price', 'second price'], sent: ['first', 'second'] },
  normalized: { ids: ['first', 'second'], prices: ['first price', 'second price'], sent: ['first', 'second'] },
  countries: {
    ids: ['market', 'market'],
    countries: ['CA', 'US'],
    prices: ['market CA', 'market US'],
    sent: ['market:CA', 'market:US'],
  },
  same: { ids: ['same', 'same'], prices: ['same revision 1', 'same revision 1'], sent: ['same'] },
  'same-in-flight': { ids: ['same', 'same'], prices: ['same revision 1', 'same revision 1'], sent: ['same'] },
  'same-revalidated': { ids: ['same', 'same'], prices: ['same revision 1', 'same revision 2'], sent: ['same', 'same'] },
  error: { ids: ['first', 'second'], prices: ['first price', 'second price'], sent: ['first', 'second', 'error'] },
  aborted: {
    ids: ['first', 'second'],
    prices: ['first price', 'second price'],
    sent: ['aborted', 'first', 'second', 'aborted'],
  },
  'late-preload': {
    ids: ['first', 'second'],
    prices: ['first price', 'second price'],
    sent: ['first', 'late', 'second'],
  },
};

it.each(Object.keys(ordinary) as (keyof typeof ordinary)[])(
  'isolates overlapping shared API pages (%s)',
  async (scenario) => {
    const actual = flight(scenario);
    const expected = ordinary[scenario];
    const htmlRequests: string[] = [];
    vi.stubGlobal('fetch', async (url: string) => {
      htmlRequests.push(url);
      throw new Error('an HTML reader should already have its result');
    });
    const observed = [];
    const wanted = [];
    for (const [index, page] of [actual.first, actual.second].entries()) {
      const id = expected.ids[index]!;
      const price = expected.prices[index]!;
      const country = 'countries' in expected ? expected.countries[index] : undefined;
      observed.push({ results: results(page), html: await html(page) });
      wanted.push({
        results: {
          [keyOf(product, country ? { id, country } : { id })]: { product: { __typename: 'Product', id, price } },
        },
        html:
          '<section><h1>' +
          price +
          '</h1>' +
          (scenario === 'late-preload' && index === 0 ? '' : '<p>' + price + '</p>') +
          '</section>',
      });
    }
    expect({ observed, sent: actual.sent, htmlRequests }).toEqual({
      observed: wanted,
      sent: expected.sent,
      htmlRequests: [],
    });
  },
  compileLimit(2),
);

it(
  'isolates each page’s streamed Later data',
  async () => {
    const { first, second, sent } = flight('later');
    const firstKey = keyOf(todoPage, { id: 't1' });
    const secondKey = keyOf(todoPage, { id: 't2' });
    expect(Object.keys(results(first))).toEqual([firstKey]);
    expect(Object.keys(results(second))).toEqual([secondKey]);
    expect(first).toContain('hello');
    expect(first).not.toContain('second');
    expect(first).not.toContain(secondKey);
    expect(second).not.toContain('hello');
    expect(second).not.toContain(firstKey);
    const htmlFirst = await html(first);
    const htmlSecond = await html(second);
    expect(htmlFirst).toContain('<h1>first</h1>');
    expect(htmlFirst).toContain('<p>hello</p>');
    expect(htmlFirst).not.toContain('second');
    expect(htmlSecond).toContain('<h1>second</h1>');
    expect(htmlSecond).toContain('<p>hi<!-- -->yo</p>');
    expect(htmlSecond).not.toContain('hello');
    expect(sent).toEqual(['t1', 't2']);
  },
  compileLimit(2),
);
