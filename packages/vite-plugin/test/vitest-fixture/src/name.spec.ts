import { appendFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { viewerName } from './name';
import { viewer } from './queries';
import { client } from './server';

// Imports the definition and a reader the tests do not edit: the document changes all the same.
it('runs the definition with the document of every reader', async () => {
  const name = await viewerName(client());
  const { document } = (viewer as unknown as { artifact: { document: string } }).artifact;
  appendFileSync(new URL('../name.log', import.meta.url), JSON.stringify({ name, email: document.includes('email') }) + '\n');
  expect(name).toBe('Ada');
});
