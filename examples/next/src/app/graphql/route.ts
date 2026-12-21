import { connection } from 'next/server';
import { clearLog, execute, fail, hold, inspect, log, release, respond } from '../../server/todos';

/**
 * A bearer token (the server's, or a server component's for the visitor), else the visitor's
 * own cookie: what the browser's requests carry. A persisted id is no credential. The member
 * `expired` stands for a session that ended: 401.
 */
export async function POST(request: Request): Promise<Response> {
  const member = /(?:^|;\s*)member=(\w+)/.exec(request.headers.get('cookie') ?? '')?.[1];
  const authorization = request.headers.get('authorization') ?? (member ? `Bearer user:${member}` : null);
  // A session that ended: the API refuses it with 401, as an API behind a session does.
  if (authorization === 'Bearer user:expired') return Response.json({ errors: [{ message: 'Session expired' }] }, { status: 401 });
  return respond(await execute(await request.json(), authorization));
}

// Only the end-to-end tests inspect other requests or control the mock server.
function postOnly(): Response {
  return new Response(null, { status: 405, headers: { Allow: 'POST' } });
}

/**
 * The operations answered so far, for the tests: `GET /graphql`, and `DELETE /graphql` starts over.
 * `GET /graphql?state`: whether the comments are held or failing, and the todos as they stand.
 */
export async function GET(request: Request): Promise<Response> {
  // Never prerendered: what was asked so far (also with Cache Components, which refuse \`dynamic\`).
  await connection();
  if (process.env.TACTIQL_E2E !== '1') return postOnly();
  return Response.json(new URL(request.url).searchParams.has('state') ? inspect() : log());
}

/**
 * For the tests: `PATCH /graphql?hold` holds the todos' comments (a part that brings them),
 * `PATCH /graphql?fail` fails them, `PATCH /graphql?release` lets them go as they are.
 */
export function PATCH(request: Request): Response {
  if (process.env.TACTIQL_E2E !== '1') return postOnly();
  const { searchParams } = new URL(request.url);
  if (searchParams.has('hold')) hold();
  else if (searchParams.has('fail')) fail();
  else release();
  return new Response(null, { status: 204 });
}

export function DELETE(): Response {
  if (process.env.TACTIQL_E2E !== '1') return postOnly();
  clearLog();
  return new Response(null, { status: 204 });
}
