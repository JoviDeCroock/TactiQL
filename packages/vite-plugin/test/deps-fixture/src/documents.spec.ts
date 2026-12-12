import { appendFileSync } from 'node:fs';
import { createElement, Suspense } from 'react';
import { renderToReadableStream } from 'react-dom/server';
import { Provider } from '@tactiql/runtime/react';
import { it } from 'vitest';
import { viewerBadge } from './badge';
import { viewerContact } from './contact';
import { todoList } from './list';
import { ViewerProvider } from './provider';
import { Reader } from './reader';
import { client } from './server';

/** What a read returned, or the message of the development guard when it threw. */
async function outcome(read: () => Promise<unknown>): Promise<unknown> {
  try {
    return await read();
  } catch (error) {
    return { error: (error as Error).message };
  }
}

// Each run appends the documents sent and what the reads returned, for the test driving
// this project. The development guard throws when a read is not in the document sent.
it('runs every operation through a real GraphQL executor', async () => {
  const sent: string[] = [];
  const api = client((document) => sent.push(document));
  const contact = await outcome(() => viewerContact(api));
  const badge = await outcome(() => viewerBadge(api));
  const list = await outcome(() => todoList(api, 'note'));
  const rendered = await outcome(async () => {
    let thrown: unknown;
    const stream = await renderToReadableStream(
      createElement(Provider, { value: api }, createElement(Suspense, { fallback: null }, createElement(ViewerProvider, null, createElement(Reader)))),
      { onError: (error) => void (thrown = error) },
    );
    await stream.allReady;
    if (thrown) throw thrown;
    return new Response(stream).text();
  });
  appendFileSync(new URL('../documents.log', import.meta.url), JSON.stringify({ sent, contact, badge, list, rendered }) + '\n');
});
