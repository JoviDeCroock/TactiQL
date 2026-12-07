import { clearLog, execute, log } from '../../server/todos';

export const dynamic = 'force-dynamic';

export async function POST(request: Request): Promise<Response> {
  return Response.json(await execute(await request.json(), request.headers.get('authorization')));
}

/** The operations answered so far, for the tests: `GET /graphql`, and `DELETE /graphql` starts over. */
export function GET(): Response {
  return Response.json(log());
}

export function DELETE(): Response {
  clearLog();
  return new Response(null, { status: 204 });
}
