/**
 * With Graphcache the run time asks a query again once when it holds an object of the result
 * and reads a field of it the result does not carry (`heldStale`). A link to an object with keys
 * (`author`) and a list of them (`comments[]`) are such fields too: the mutation may have moved
 * the link or added to the list, and the cache writes only what the result carries. The words
 * are print's: `author` for a link, `address{}` only for an object without keys.
 */
import { describe, expect, it } from 'vitest';
import { heldStale, type Result, type ResultObject } from '../src/refetch-rule.ts';

const keyOf = (object: Record<string, unknown>) =>
  typeof object.__typename === 'string' && object.id !== undefined && object.__typename !== 'Address'
    ? `${object.__typename}:${object.id}`
    : undefined;

const result = (fields: Record<string, unknown>): Result => {
  const issue: ResultObject = { typename: 'Issue', keys: { id: '1' }, fields: new Map(Object.entries(fields)) };
  return {
    objects: new Map([['Issue:1', issue]]),
    direct: new Set(['Issue:1']),
    unkeyed: new Set(),
    refOf: () => undefined,
    keyOf,
  };
};

// The result's patch keeps no list of objects with keys (`comments` here): it writes the items by key.
const data = {
  issue: {
    __typename: 'Issue',
    id: '1',
    title: 'Old',
    author: { __typename: 'User', id: 'u1', login: 'ada' },
    comments: [{ __typename: 'IssueComment', id: 'c1', body: 'Hi' }],
    address: { __typename: 'Address', city: 'Ghent' },
  },
};

describe('what Graphcache asks of an object of the result a query holds', () => {
  it("asks a link to an object with keys the result does not carry, in print's words", () => {
    expect(heldStale(result({ title: 'New', comments: undefined, address: undefined }), data)).toBe(
      'reads Issue.author',
    );
  });

  it('asks a list of objects with keys the result does not carry', () => {
    expect(heldStale(result({ title: 'New', author: 'User:u1', address: undefined }), data)).toBe(
      'reads Issue.comments[]',
    );
  });

  it('says `{}` only for an object without keys', () => {
    expect(heldStale(result({ title: 'New', author: 'User:u1', comments: undefined }), data)).toBe(
      'reads Issue.address{}',
    );
  });

  it('counts a link the query holds by its type as a link, also where the result has no key fields for it', () => {
    const link = { issue: { __typename: 'Issue', id: '1', owner: { __typename: 'Team', slug: 't' } } };
    expect(heldStale(result({}), link)).toBe('reads Issue.owner{}');
    expect(heldStale(result({}), link, { reads: { Team: ['slug'] } })).toBe('reads Issue.owner');
  });

  it('asks nothing when the result carries every field the query reads', () => {
    const { comments: _, ...issue } = data.issue;
    expect(heldStale(result({ title: 'New', author: 'User:u1', address: undefined }), { issue })).toBeUndefined();
  });
});
