import { startQuery, type Product } from '../graphql';

/** A product read again by its key: node(id:). */
function Price({ product }: { product: Product }) {
  const again = startQuery(product);
  return <span>{again.price.amount}</span>;
}

export function Row() {
  const product = startQuery().product({ id: '1' });
  return product && <p>{product.title}<Price product={product} /></p>;
}
