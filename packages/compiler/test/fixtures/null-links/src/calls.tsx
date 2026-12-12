import { startMutation } from './graphql';

// The product page's button: the result is the order, or why it was not changed.
export function Calls() {
  const mutation = startMutation();
  return {
    add: async () => {
      const result = await mutation.addItemToOrder({ productVariantId: 'v1', quantity: 1 });
      return result.__typename === 'Order' ? `added to ${result.code}` : result.message;
    },
    addQuietly: () => mutation.addItemToOrder({ productVariantId: 'v1', quantity: 1 }, { refetch: false }),
    // Another customer's order cancelled: it leaves every list (\`remove\`), or the call says nothing of it.
    cancel: () => mutation.cancelOrder({ id: 'O2' }, { remove: { __typename: 'Order', id: 'O2' } }),
    cancelSaying: () => mutation.cancelOrder({ id: 'O2' }),
  };
}
