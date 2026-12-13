import { Later, startQuery, type Product } from '../graphql';

function Reviews({ product }: { product: Product }) {
  return <ul>{product.reviews({ first: 5 }).map((review) => <li key={review.id}>{review.body}</li>)}</ul>;
}

/** A query with a part that may come later: the part and its retries are the same operation. */
export function ProductPage({ id }: { id: string }) {
  const product = startQuery().product({ id });
  if (!product) return <p>Not found</p>;
  return (
    <article>
      <h1>{product.title} {product.price.amount}</h1>
      <Later pending={<p>…</p>} fallback={(error, retry) => <button onClick={retry}>Again</button>}>
        <Reviews product={product} />
      </Later>
    </article>
  );
}
