import { connection } from 'next/server';
import { clearLog, execute, log } from '../../server/products';

export async function POST(request: Request): Promise<Response> {
  return Response.json(await execute(await request.json()));
}

/** The operations answered so far, for the test: `GET /graphql`; `DELETE /graphql` starts over. */
export async function GET(): Promise<Response> {
  await connection();
  return Response.json(log());
}

export function DELETE(): Response {
  clearLog();
  return new Response(null, { status: 204 });
}
