import { cache } from 'react';
import { cookies, headers } from 'next/headers';
import { connect } from '../../graphql';

const url = 'http://localhost/graphql';

/** Flagged as the visitor's, made once for every request: TACTIQL1270 (not TACTIQL1186 as well). */
export const everyone = connect({ url, clientComponentsAsVisitor: true });

/** Public data, one client for every request on purpose: no TACTIQL1186. */
export const publicApi = connect({ url, shared: true });

/** The server's own token, flagged: TACTIQL1270. */
export const getServiceApi = cache(() =>
  connect({ url, fetchOptions: { headers: { authorization: `Bearer ${process.env.SERVICE_TOKEN}` } }, clientComponentsAsVisitor: true }),
);

/** The visitor's, read from the request's cookies: fine. */
export const getApi = cache(async () => {
  const token = (await cookies()).get('session')?.value;
  return connect({ url, fetchOptions: { headers: { authorization: `Bearer ${token}` } }, clientComponentsAsVisitor: true });
});

/** From the request's headers, in a nested function: fine. */
export const getForwardingApi = cache(async () => {
  const incoming = await headers();
  const make = () => connect({ url, fetchOptions: { headers: { cookie: incoming.get('cookie') ?? '' } }, clientComponentsAsVisitor: true });
  return make();
});

/** Given the request: fine. */
export function apiFor(request: Request) {
  return connect({ url, fetchOptions: { headers: { cookie: request.headers.get('cookie') ?? '' } }, clientComponentsAsVisitor: true });
}

/** The flag off: no TACTIQL1270. */
export const getPlainApi = cache(() => connect({ url, clientComponentsAsVisitor: false }));
