import { defineQuery } from './graphql';

export const product = defineQuery((query, id: string) => {
  const found = query.product({ id });
  return found && { id: found.id, price: found.price };
});
