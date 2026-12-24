import { startQuery, type PageInfo, type TodoEdge } from '../graphql';

// Objects the code writes, annotated with a schema type, that may hold data of a query (ownObjects.tsx reads the ones that
// cannot): data one level down, data written into it later or by a function it is handed to, a binding set again.
export function OoeDeeper() {
  const edge: TodoEdge = { __typename: 'TodoEdge', cursor: 'c', node: startQuery().todo({ id: '1' })! };
  return <p>{edge.cursor}{edge.node.text}</p>;
}
export function OoeAssigned() {
  const start: PageInfo = { __typename: 'PageInfo', hasNextPage: true, endCursor: 'c' };
  Object.assign(start, startQuery().todoPages({ first: 2 }).pageInfo);
  return <p>{start.endCursor}</p>;
}
function ooeFill(into: PageInfo, from: PageInfo) {
  Object.assign(into, { endCursor: from.endCursor });
}
export function OoeHanded() {
  const start: PageInfo = { __typename: 'PageInfo', hasNextPage: true, endCursor: 'c' };
  ooeFill(start, startQuery().todoPages({ first: 2 }).pageInfo);
  return <p>{String(start.hasNextPage)}</p>;
}
const ooeEdge = (edge: TodoEdge): TodoEdge => ({ __typename: 'TodoEdge', cursor: edge.cursor, node: edge.node });
export function OoeMadeOfData() {
  const edge = ooeEdge(startQuery().todoPages({ first: 1 }).edges[0]!);
  return <p>{edge.node.done}</p>;
}
