import { connection } from 'next/server';
import { clearLog, closed, execute, fail, hold, inspect, log, opened, release, type Incremental } from '../../server/todos';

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
  const result = await execute(await request.json(), authorization);
  return 'initialResult' in result ? parts(result) : Response.json(result);
}

/** A response in parts, as servers that answer `@defer` send it: multipart/mixed, each payload followed by its boundary. */
function parts(result: Incremental): Response {
  const encoder = new TextEncoder();
  const part = (payload: unknown, first: boolean) =>
    encoder.encode(`${first ? '---' : ''}\r\nContent-Type: application/json; charset=utf-8\r\n\r\n${JSON.stringify(payload)}\r\n---`);
  // Counted while open, for the tests (GET /graphql?state): a caller that went away cancels it.
  opened();
  let done = false;
  const finish = () => {
    if (!done) closed();
    done = true;
  };
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      try {
        controller.enqueue(part(result.initialResult, true));
        for await (const payload of result.subsequentResults) {
          if (done) return;
          controller.enqueue(part(payload, false));
        }
        if (done) return;
        controller.enqueue(encoder.encode('--\r\n'));
        controller.close();
      } finally {
        finish();
      }
    },
    cancel: finish,
  });
  return new Response(stream, { headers: { 'Content-Type': 'multipart/mixed; boundary="-"; deferSpec=20220824' } });
}

/**
 * The operations answered so far, for the tests: `GET /graphql`, and `DELETE /graphql` starts over.
 * `GET /graphql?state`: whether the comments are held or failing, and the todos as they stand.
 */
export async function GET(request: Request): Promise<Response> {
  // Never prerendered: what was asked so far (also with Cache Components, which refuse \`dynamic\`).
  await connection();
  return Response.json(new URL(request.url).searchParams.has('state') ? inspect() : log());
}

/**
 * For the tests: `PATCH /graphql?hold` holds the todos' comments (a part that brings them),
 * `PATCH /graphql?fail` fails them, `PATCH /graphql?release` lets them go as they are.
 */
export function PATCH(request: Request): Response {
  const { searchParams } = new URL(request.url);
  if (searchParams.has('hold')) hold();
  else if (searchParams.has('fail')) fail();
  else release();
  return new Response(null, { status: 204 });
}

export function DELETE(): Response {
  clearLog();
  return new Response(null, { status: 204 });
}
