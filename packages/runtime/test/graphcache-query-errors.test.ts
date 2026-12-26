import { Client, fetchExchange, gql } from '@urql/core';
import { expect, it } from 'vitest';
import { normalizedCache, rejectPartialQueries } from '../src/graphcache.ts';

const header = gql`query Header { item: todo(id: "1") { __typename id text } }`;
const details = gql`query Details { item: todo(id: "1") { __typename id text notes { __typename id body } } }`;
const todo = { __typename: 'Todo', id: '1', text: 'Write' };
const failed = { errors: [{ message: 'unavailable', path: ['item', 'notes', 0, 'body'] }], data: { item: null } };

it('a failed list cannot turn another query for the same todo into a successful miss', async () => {
  const replies = [
    { data: { item: todo } },
    failed,
    { data: { item: { ...todo, notes: [] } } },
    { data: { item: null } },
  ];
  const client = new Client({
    url: 'https://example.invalid/graphql',
    exchanges: [normalizedCache(), rejectPartialQueries, fetchExchange],
    fetch: async () => Response.json(replies.shift()),
  });
  const seen: unknown[] = [];
  await client.query(header, {}).toPromise();
  const subscription = client.query(header, {}).subscribe((result) => seen.push(result.data?.item?.text));
  try {
    const result = await client.query(details, {}).toPromise();
    expect(result.error?.graphQLErrors[0]?.path).toEqual(['item', 'notes', 0, 'body']);
    expect(result.data).toBeUndefined();
    expect(client.readQuery(header, {})?.data?.item?.text).toBe('Write');
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every((text) => text === 'Write')).toBe(true);
    expect(replies).toHaveLength(2);
    // No false null cached for the failed request either. A cache-first retry goes out.
    expect((await client.query(details, {}).toPromise()).data?.item.notes).toEqual([]);
    expect(replies).toHaveLength(1);
    await client.query(header, {}, { requestPolicy: 'network-only' }).toPromise();
    expect(client.readQuery(header, {})?.data?.item).toBeNull();
    expect(seen.at(-1)).toBeUndefined();
    expect(replies).toHaveLength(0);
  } finally {
    subscription.unsubscribe();
  }
});

it('rejects the entire erroneous query, including successful siblings, but preserves mutation and deferred data', async () => {
  const client = new Client({
    url: 'https://example.invalid/graphql',
    exchanges: [rejectPartialQueries, fetchExchange],
    fetch: async () => Response.json({ ...failed, data: { item: { ...todo, notes: [null] } } }),
  });
  const result = await client.query(details, {}).toPromise();
  expect(result.error?.message).toContain('unavailable');
  expect(result.data).toBeUndefined();
  const mutation = gql`mutation Save { item: save { text notes { body } } }`;
  expect((await client.mutation(mutation, {}).toPromise()).data?.item.text).toBe('Write');
  const later = gql`query Later { item: todo(id: "1") { text ... @defer { notes { body } } } }`;
  expect((await client.query(later, {}).toPromise()).data?.item.text).toBe('Write');
});
