/** Clients whose subscription streams the test drives, by name: `streams` holds each once it was started. */
import { Client, cacheExchange, subscriptionExchange, type Exchange, type ExecutionResult } from '@urql/core';

export function subscribingClients(cache: () => true | Exchange) {
  const streams = new Map<string, { next(result: ExecutionResult): void; closed: boolean }>();
  const subscribing = (name: string) => {
    const own = cache();
    return new Client({
      url: `http://localhost/${name}`,
      exchanges: [
        own === true ? cacheExchange : own,
        subscriptionExchange({
          forwardSubscription: () => ({
            subscribe(sink) {
              const stream = { next: (result: ExecutionResult) => sink.next(result), closed: false };
              streams.set(name, stream);
              return { unsubscribe: () => void (stream.closed = true) };
            },
          }),
        }),
      ],
    });
  };
  return { streams, subscribing };
}
