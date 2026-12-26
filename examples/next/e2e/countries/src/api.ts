import { cache } from 'react';
import { connect, type CountryCode } from './graphql';

/** A client per request on the server, sending the visitor's country with every operation. */
export const getApi = cache((country: CountryCode) =>
  connect({
    url: `http://localhost:${process.env.PORT ?? 3000}/graphql`,
    preferGetMethod: false,
    directives: { inContext: { country } },
  }),
);
