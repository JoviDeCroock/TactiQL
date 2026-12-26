/**
 * A query with parts read to its end by `firstPart` (a `<Later>` page's first load): letting go
 * of the request once its last part is in must not abort the fetch while urql still holds the
 * response's body. A browser's fetch errors a body when its request aborts; urql reads the body
 * on after it handed out a result, and the error of that read reached no one (an unhandled
 * AbortError in the page's console, in development and production alike).
 */
import { Client, fetchExchange, gql } from '@urql/core';
import { afterEach, describe, expect, it } from 'vitest';
import { firstPart } from '../src/client.ts';
import { createDeferServer, gate } from './incremental.ts';

const query = gql`
  query TodoPageQuery($id: ID!) {
    todo(id: $id) {
      id
      text
      ...Comments_todo @defer(label: "TodoPage_Comments")
    }
  }
  fragment Comments_todo on Todo {
    comments(first: 20) {
      id
      body
    }
    id
  }
`;

/**
 * The server's responses as a browser's fetch hands them out: the body errors with an AbortError
 * when the request aborts before the body ended. The connection stays open after the last part
 * until `end` is released, as a server's does while it writes the closing boundary.
 */
function browserFetch(server: ReturnType<typeof createDeferServer>) {
  const end = gate();
  const fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const response = await server.fetch(input, init);
    if (!response.body) return response;
    const source = response.body.getReader();
    let ended = false;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        init?.signal?.addEventListener('abort', () => {
          if (ended) return;
          ended = true;
          controller.error(new DOMException('This operation was aborted', 'AbortError'));
        });
        void (async () => {
          for (;;) {
            const { done, value } = await source.read();
            if (done) break;
            if (ended) return;
            controller.enqueue(value);
          }
          await end.promise;
          if (ended) return;
          ended = true;
          controller.close();
        })();
      },
    });
    return new Response(body, { headers: response.headers });
  };
  return { fetch, end };
}

const unhandled: unknown[] = [];
const listen = (reason: unknown) => void unhandled.push(reason);

afterEach(() => {
  process.off('unhandledRejection', listen);
  unhandled.length = 0;
});

describe('firstPart', () => {
  it.each(['incremental', 'event-stream'] as const)(
    '%s: lets go of a request after its last part without an unhandled AbortError',
    async (format) => {
      process.on('unhandledRejection', listen);
      const server = createDeferServer({ format });
      const held = gate();
      server.hold = () => held.promise;
      const { fetch, end } = browserFetch(server);
      const client = new Client({
        url: 'http://localhost/graphql',
        exchanges: [fetchExchange],
        fetch,
        preferGetMethod: false,
      });
      const later: unknown[] = [];
      const { promise } = firstPart(
        client.query(query, { id: 't1' }) as never,
        'network-only',
        (result) => void later.push(result),
      );
      const first = await promise;
      expect(first?.hasNext).toBe(true);
      held.release();
      // The last part: firstPart lets go of the request then.
      while (later.length === 0) await new Promise((resolve) => setTimeout(resolve, 1));
      expect(later).toHaveLength(1);
      // Rejections are reported after the microtasks of the turn that made them.
      for (let turn = 0; turn < 5; turn++) await new Promise((resolve) => setTimeout(resolve, 0));
      end.release();
      for (let turn = 0; turn < 5; turn++) await new Promise((resolve) => setTimeout(resolve, 0));
      expect(unhandled.map((reason) => (reason as Error).name)).toEqual([]);
      expect(server.requests).toHaveLength(1);
    },
  );
});
