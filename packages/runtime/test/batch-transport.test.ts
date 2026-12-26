import { Client, cacheExchange, fetchExchange, gql, stringifyDocument } from '@urql/core';
import { expect, it } from 'vitest';
import { batchQueries } from '../bench/batch.ts';

const header = gql`query Header { title }`;
const comments = gql`query Comments { comments }`;
const texts = [header, comments].map((doc) => stringifyDocument(doc));
const url = 'https://example.invalid/graphql';
const post = (signal?: AbortSignal, authorization = 'A') => ({
  method: 'POST',
  headers: { authorization, 'content-type': 'application/json' },
  body: JSON.stringify({ query: texts[0] }),
  signal,
});

it.each([false, true])('a slow comments error holds the title only in a batch (batching %s)', async (batch) => {
  const calls: string[][] = [];
  let release = () => {};
  const slow = new Promise<void>((resolve) => {
    release = resolve;
  });
  let started = () => {};
  const ready = new Promise<void>((resolve) => {
    started = resolve;
  });
  const send: typeof fetch = async (_url, init) => {
    const body = JSON.parse(String(init?.body));
    const operations = Array.isArray(body) ? body : [body];
    calls.push(operations.map((op) => op.operationName));
    if (operations.some((op) => op.operationName === 'Comments')) started();
    const results = await Promise.all(
      operations.map(async (op) => {
        if (op.operationName === 'Header') return { data: { title: 'Write' } };
        await slow;
        return { errors: [{ message: 'Comments unavailable' }] };
      }),
    );
    return Response.json(Array.isArray(body) ? results : results[0]);
  };
  const client = new Client({
    url,
    preferGetMethod: false,
    exchanges: [cacheExchange, fetchExchange],
    fetch: batch ? batchQueries(send, texts) : send,
  });
  const title = client.query(header, {}).toPromise();
  const list = client.query(comments, {}).toPromise();
  await ready;
  try {
    if (batch) {
      expect(calls).toEqual([['Header', 'Comments']]);
      expect(client.readQuery(header, {})?.data).toBeUndefined();
    } else {
      expect((await title).data?.title).toBe('Write');
      expect(calls).toEqual([['Header'], ['Comments']]);
    }
  } finally {
    release();
  }
  expect((await title).data?.title).toBe('Write');
  expect((await list).error?.message).toContain('Comments unavailable');
  expect((await client.query(header, {}).toPromise()).data?.title).toBe('Write');
  expect(calls).toHaveLength(batch ? 1 : 2);
});

it('keeps transport settings, clients, unknown operations and singleton requests separate', async () => {
  const sizes: number[] = [];
  const send: typeof fetch = async (_url, init) => {
    const body = JSON.parse(String(init?.body));
    sizes.push(Array.isArray(body) ? body.length : 1);
    return Response.json(Array.isArray(body) ? body.map(() => ({ data: {} })) : { data: {} });
  };
  const fetch = batchQueries(send, texts);
  const other = batchQueries(send, texts);
  await Promise.all([
    fetch(url, post()),
    fetch(url, post(undefined, 'B')),
    fetch(url + '/other', post()),
    fetch(url, { ...post(), credentials: 'omit' }),
    other(url, post()),
    fetch(url, { ...post(), body: JSON.stringify({ documentId: 'other' }) }),
    fetch(url, { ...post(), body: JSON.stringify({ query: 'mutation Change { save }' }) }),
  ]);
  expect(sizes).toEqual([1, 1, 1, 1, 1, 1, 1]);
  sizes.length = 0;
  await Promise.all(Array.from({ length: 5 }, () => fetch(url, post())));
  expect(sizes).toEqual([4, 1]);
  expect(() => batchQueries(send, ['mutation Change { save }'])).toThrow('single query');
  expect(() => batchQueries(send, ['query Q { ... @defer { title } }'])).toThrow('one-part');
});

it('keeps response slots after cancellation and aborts the POST only when everyone leaves', async () => {
  const signals: AbortSignal[] = [];
  let finish = (_reply: Response) => {};
  const fetch = batchQueries(async (_url, init) => {
    signals.push(init!.signal!);
    return new Promise<Response>((resolve, reject) => {
      finish = resolve;
      init!.signal!.addEventListener('abort', () => reject(init!.signal!.reason));
    });
  }, texts);
  for (const cancelAll of [false, true]) {
    const early = new AbortController();
    const a = new AbortController();
    const b = new AbortController();
    const before = fetch(url, post(early.signal));
    early.abort();
    const first = fetch(url, post(a.signal));
    const second = fetch(url, post(b.signal));
    await expect(before).rejects.toMatchObject({ name: 'AbortError' });
    a.abort();
    await expect(first).rejects.toMatchObject({ name: 'AbortError' });
    expect(signals.at(-1)?.aborted).toBe(false);
    if (cancelAll) {
      b.abort();
      await expect(second).rejects.toMatchObject({ name: 'AbortError' });
      expect(signals.at(-1)?.aborted).toBe(true);
    } else {
      finish(Response.json([{ data: { title: 'A' } }, { data: { title: 'B' } }]));
      expect(await (await second).json()).toEqual({ data: { title: 'B' } });
    }
  }
  expect(signals).toHaveLength(2);
});

it('rejects every member on transport failure or an ambiguous response', async () => {
  for (const reply of [
    new TypeError('offline'),
    new Response(null, { status: 401 }),
    Response.json({ data: {} }),
    Response.json([{ data: {} }]),
    Response.json([{ data: {} }, null]),
  ]) {
    const fetch = batchQueries(async () => {
      if (reply instanceof Error) throw reply;
      return reply;
    }, texts);
    const results = await Promise.allSettled([fetch(url, post()), fetch(url, post())]);
    expect(results.map((r) => r.status)).toEqual(['rejected', 'rejected']);
  }
});
