/** A server of one todo: it answers `v<mutations run>#<request>` and holds every answer after the first until released. */
export function createServer() {
  const server = {
    version: 0,
    requests: 0,
    held: [] as { request: number; release: (fails?: boolean) => void }[],
    fetch: (async (_url: unknown, init?: { body?: unknown }) => {
      const body = JSON.parse(String(init?.body)) as { query: string };
      if (body.query.includes('mutation')) {
        server.version++;
        return Response.json({ data: { bump: true } });
      }
      const request = ++server.requests;
      const text = `v${server.version}#${request}`;
      const fails =
        request > 1 &&
        (await new Promise<boolean>((release) =>
          server.held.push({ request, release: (fails = false) => release(fails) }),
        ));
      if (fails) return new Response('down', { status: 500 });
      return Response.json({ data: { todo: { __typename: 'Todo', id: 't1', text } } });
    }) as unknown as typeof fetch,
    release(request: number, fails = false) {
      const index = server.held.findIndex((each) => each.request === request);
      if (index < 0)
        throw new Error(`request ${request} is not held (held: ${server.held.map((each) => each.request).join(',')})`);
      server.held.splice(index, 1)[0]!.release(fails);
    },
  };
  return server;
}
