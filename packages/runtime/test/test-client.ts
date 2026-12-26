import { Client, subscriptionExchange, type ExecutionResult } from '@urql/core';

interface Stream {
  kind: string;
  query: string | undefined;
  variables: Record<string, unknown> | undefined;
  next(result: ExecutionResult): void;
  complete(): void;
  closed: boolean;
}

/** A client whose transport the test drives by hand; queries and mutations get `respond`'s answer. */
export function createTestClient(
  respond: (variables: Record<string, unknown>) => ExecutionResult = () => ({ data: {} }),
) {
  const streams: Stream[] = [];
  const client = new Client({
    url: 'http://localhost/graphql',
    exchanges: [
      subscriptionExchange({
        enableAllOperations: true,
        forwardSubscription: (request, operation) => ({
          subscribe(sink) {
            const stream: Stream = {
              kind: operation.kind,
              query: request.query,
              variables: request.variables as Record<string, unknown> | undefined,
              next: (result) => sink.next(result),
              complete: () => sink.complete(),
              closed: false,
            };
            streams.push(stream);
            if (operation.kind === 'mutation' || operation.kind === 'query') {
              Promise.resolve().then(() => {
                sink.next(respond(stream.variables ?? {}));
                sink.complete();
              });
            }
            return {
              unsubscribe() {
                stream.closed = true;
              },
            };
          },
        }),
      }),
    ],
  });
  const open = () => streams.filter((stream) => stream.kind === 'subscription' && !stream.closed);
  return { client, streams, open };
}
