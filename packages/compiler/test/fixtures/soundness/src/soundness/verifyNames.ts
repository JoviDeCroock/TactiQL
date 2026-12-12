import { startPages, startQuery } from '../graphql';

// Names the transform introduces are fresh in the module.
const $tactiqlVerify = 40;
const $tactiqlReceiver = 1;
const $tactiql_param = 1;
const $tactiql_verifyNames_CollidesQuery = 'artifact';

export function Collides(n = 1) {
  return startQuery().todo({ id: '1' })!.comments({ first: n }).length + $tactiqlVerify + $tactiqlReceiver + $tactiql_param + $tactiql_verifyNames_CollidesQuery.length;
}

export function Paged() {
  const feed = startPages(
    (query, after: string | null = null) => query.todoPages({ first: 2, after }),
    (page) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : undefined),
  );
  return feed.pages.flatMap((page) => page.edges.map((edge) => edge.node.text)).concat([String($tactiql_param)]);
}
