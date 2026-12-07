import { appendFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { card } from './card';
import { viewerContact } from './contact';
import { client } from './server';

/** What a read returned, or the message of the development guard when it threw. */
async function outcome(read: () => Promise<unknown>): Promise<unknown> {
  try {
    return await read();
  } catch (error) {
    return { error: (error as Error).message };
  }
}

// Each run appends what the edited reads returned, for the test driving this project.
// The development guard throws when a read is not in the document that was sent.
it('reads through the development guard', async () => {
  const line = JSON.stringify({ contact: await outcome(() => viewerContact(client())), card: await outcome(() => card(client())) });
  appendFileSync(new URL('../reads.log', import.meta.url), line + '\n');
  expect(line).not.toContain('"error"');
});
