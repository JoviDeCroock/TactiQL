/**
 * Graphcache's ask for a place it does not follow (`nullPlace`), on a query's data and `open` as
 * the artifact has them. A link is named by the type of the object it is on and its response key
 * (`Order from Customer.activeOrder`): asked where the query shows it null, also when it shows an
 * order elsewhere, unless the order is new to the cache (the cache asks every query holding one of
 * its type itself). An artifact compiled before the keys (`Order from Customer`) is decided by the
 * type alone, as it was: asked only when the query shows no order anywhere.
 */
import { describe, expect, it } from 'vitest';
import { nullPlace, type Result, type ResultObject } from '../src/refetch-rule.ts';

const keyOf = (object: Record<string, unknown>) =>
  typeof object.__typename === 'string' && typeof object.id === 'string' ? `${object.__typename}:${object.id}` : undefined;

/** `addItemToOrder` returned the order O1 (`roots`), with what it carries; `customer`: the customer it carries, with its link to O1. */
const result = (customer = false): Result => {
  const order: ResultObject = { typename: 'Order', keys: { id: 'O1' }, fields: new Map([['code', 'A1']]) };
  const objects = new Map<string, ResultObject>([['Order:O1', order]]);
  if (customer) objects.set('Customer:u1', { typename: 'Customer', keys: { id: 'u1' }, fields: new Map<string, unknown>([['activeOrder', { ref: 'Order:O1' }]]) });
  return {
    objects, direct: new Set(['Order:O1']), unkeyed: new Set(), roots: new Set(['Order:O1']), keyOf,
    refOf: (value) => (value && typeof value === 'object' && 'ref' in value ? String((value as { ref: string }).ref) : undefined),
  };
};

const past = { __typename: 'Order', id: 'P0', code: 'P0' };
/** A customer with no active order and the order placed before as its last. */
const data = (customer: unknown = { __typename: 'Customer', id: 'u1', activeOrder: null, lastOrder: past }) => ({ activeCustomer: customer });
const fresh = () => false;
const seen = () => true;

describe('a null link beside an order the query holds', () => {
  it('is asked once the cache has the order: nothing it writes reaches the null link', () => {
    expect(nullPlace(result(), { open: ['Order from Customer.activeOrder,Customer.lastOrder'] }, [data()], seen)).toBe('link to Order from Customer');
  });

  it('is left to the cache when the order is new to it: it asks each query that holds an order', () => {
    expect(nullPlace(result(), { open: ['Order from Customer.activeOrder,Customer.lastOrder'] }, [data()], fresh)).toBeUndefined();
  });

  it('is not asked where the result carries the link itself', () => {
    expect(nullPlace(result(true), { open: ['Order from Customer.activeOrder,Customer.lastOrder'] }, [data()], seen)).toBeUndefined();
  });

  it('is not asked where every link holds an order', () => {
    const shown = data({ __typename: 'Customer', id: 'u1', activeOrder: { __typename: 'Order', id: 'O1', code: 'A1' }, lastOrder: past });
    expect(nullPlace(result(), { open: ['Order from Customer.activeOrder,Customer.lastOrder'] }, [shown], seen)).toBeUndefined();
  });

  it('is asked where the link holds another member of its union, not an order', () => {
    const shown = data({ __typename: 'Customer', id: 'u1', activeOrder: { __typename: 'Quote', id: 'Q1' }, lastOrder: past });
    expect(nullPlace(result(), { open: ['Order from Customer.activeOrder,Customer.lastOrder'] }, [shown], seen)).toBe('link to Order from Customer');
  });

  it('on the root, which has no __typename: by its key', () => {
    const shown = { activeOrder: null, activeCustomer: { __typename: 'Customer', id: 'u1', lastOrder: past } };
    expect(nullPlace(result(), { open: ['Order from Customer.lastOrder,Query.activeOrder'] }, [shown], seen)).toBe('link to Order from Customer, Query');
  });

  it('under a list of customers, one with an order and one without', () => {
    const shown = { team: [{ __typename: 'Customer', id: 'u2', activeOrder: past }, { __typename: 'Customer', id: 'u1', activeOrder: null }] };
    expect(nullPlace(result(), { open: ['[Customer]', 'Order from Customer.activeOrder'] }, [shown], seen)).toBe('link to Order from Customer');
  });

  it('where the query shows no customer, by the type alone: asked when it holds no order', () => {
    expect(nullPlace(result(), { open: ['Order from Customer.activeOrder'] }, [data(null)], seen)).toBe('link to Order from Customer');
    expect(nullPlace(result(), { open: ['Order from Customer.activeOrder'] }, [{ activeCustomer: null, last: past }], seen)).toBeUndefined();
  });
});

describe('an empty list beside an order the query holds', () => {
  it('is asked once the cache has the order', () => {
    const shown = data({ __typename: 'Customer', id: 'u1', orders: [], lastOrder: past });
    expect(nullPlace(result(), { open: ['[Order] Customer.orders', 'Order from Customer.lastOrder'] }, [shown], seen)).toBe('list of Order');
  });
});

describe('an artifact compiled before the response keys', () => {
  it('decides by the type: not asked while the query shows an order anywhere', () => {
    expect(nullPlace(result(), { open: ['Order from Customer'] }, [data()], seen)).toBeUndefined();
  });

  it('asked when it shows none, in the same words', () => {
    const shown = data({ __typename: 'Customer', id: 'u1', activeOrder: null, lastOrder: null });
    expect(nullPlace(result(), { open: ['Order from Customer'] }, [shown], seen)).toBe('link to Order from Customer');
  });
});
