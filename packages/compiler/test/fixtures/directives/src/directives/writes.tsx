import { startMutation, startSubscription } from '../graphql';

/** A mutation, and a subscription: only @shop is declared for subscriptions. */
export function Rename({ id }: { id: string }) {
  const latest = startSubscription().priceChanged({ id });
  const rename = async () => {
    const product = await startMutation().rename({ id, title: 'New' });
    return product.title;
  };
  return <button onClick={rename}>{latest?.price.amount}</button>;
}
