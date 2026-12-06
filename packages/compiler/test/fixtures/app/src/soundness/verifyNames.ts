import { startPages, startQuery } from '../graphql';

// Names the transform introduces are fresh in the module.
const $nogqlVerify = 40;
const $nogqlReceiver = 1;
const $nogql_param = 1;
const $nogql_verifyNames_CollidesQuery = 'artifact';

export function Collides(n = 1) {
  return startQuery().todo({ id: '1' })!.comments({ first: n }).length + $nogqlVerify + $nogqlReceiver + $nogql_param + $nogql_verifyNames_CollidesQuery.length;
}

export function Paged() {
  const feed = startPages(
    (query, after: string | null = null) => query.todoPages({ first: 2, after }),
    (page) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : undefined),
  );
  return feed.pages.flatMap((page) => page.edges.map((edge) => edge.node.text)).concat([String($nogql_param)]);
}
