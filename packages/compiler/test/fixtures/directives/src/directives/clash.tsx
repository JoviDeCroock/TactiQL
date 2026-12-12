import { startQuery } from '../graphql';

/** A query variable named as a directive's would be: the two never meet. */
export function Clash({ inContext_country }: { inContext_country: string }) {
  const product = startQuery().product({ id: inContext_country });
  return <p>{product?.title}</p>;
}
