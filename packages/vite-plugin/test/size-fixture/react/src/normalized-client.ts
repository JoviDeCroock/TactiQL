import { Client, fetchExchange } from '@urql/core';
import { normalizedCache } from '@tactiql/runtime/graphcache';

export const client = new Client({ url: '/graphql', exchanges: [normalizedCache({}), fetchExchange] });
