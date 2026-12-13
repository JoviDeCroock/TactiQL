import { startPages, startQuery, type Product } from '../graphql';

/** A feed of a product's questions: page one comes with the product, later pages through node(id:). */
function Feed({ product }: { product: Product }) {
  const feed = startPages(
    product,
    (each, after: string | null = null) => each.questions({ first: 5, after }),
    (page) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null),
  );
  return <ul>{feed.pages.flatMap((page) => page.edges).map((edge) => <li key={edge.node.id}>{edge.node.text}</li>)}</ul>;
}

export function Questions({ id }: { id: string }) {
  const product = startQuery().product({ id });
  return product && <Feed product={product} />;
}
