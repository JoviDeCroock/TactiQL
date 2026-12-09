import { connection } from 'next/server';
import { clearLog, execute, log } from '../../server/todos';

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
  return Response.json(await execute(await request.json(), authorization));
}

/** The operations answered so far, for the tests: `GET /graphql`, and `DELETE /graphql` starts over. */
export async function GET(): Promise<Response> {
  // Never prerendered: what was asked so far (also with Cache Components, which refuse \`dynamic\`).
  await connection();
  return Response.json(log());
}

export function DELETE(): Response {
  clearLog();
  return new Response(null, { status: 204 });
}
