import { startQuery, type PageInfo } from '../graphql';

// An object the code writes of plain values, annotated with a schema type (Saleor's dashboard starts its pagination so):
// it holds no data of a query, so what is read of it is no field to fetch, and what is read of the query beside it is.
const ooFirst: PageInfo = { __typename: 'PageInfo', hasNextPage: false, endCursor: null };
export function OoInline() {
  const start: PageInfo = { __typename: 'PageInfo', hasNextPage: true, endCursor: 'c' };
  return <p>{start.endCursor}{String(ooFirst.hasNextPage)}{startQuery().viewer?.name}</p>;
}

// Returned by a function of the module that writes it in its return.
const ooMake = (n: number): PageInfo => ({ __typename: 'PageInfo', hasNextPage: n > 1, endCursor: 'c' + n });
function ooMade(n: number): PageInfo {
  if (n > 2) return { __typename: 'PageInfo', hasNextPage: true, endCursor: null };
  return { __typename: 'PageInfo', hasNextPage: false, endCursor: `d${n}` };
}
export function OoMade() {
  const start = ooMake(3);
  return <p>{start.endCursor}{ooMade(1).endCursor}{startQuery().viewer?.name}</p>;
}
