import { connect } from './graphql';
import { cache } from './react';

/** A client per request on the server. */
export const getApi = cache(() => connect({ url: process.env.API_URL! }));
