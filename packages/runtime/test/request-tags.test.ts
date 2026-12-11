/**
 * Every operation nogql starts carries `operation.context.nogql` (why it was started), in
 * a production build too: an exchange can read it (a header for server logs, devtools).
 */
import { cacheExchange, composeExchanges, mapExchange, type Operation } from '@urql/core';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { REQUEST_REASONS } from '../src/testing.ts';
import { cleanUp, project, type Project } from './live-build.ts';

const FILES: Record<string, string> = {
  'queries.ts': `import { client } from './client';
import { connect, defineQuery } from './graphql';

export const api = connect(client);
export const todoQuery = defineQuery((query, id: string) => query.todo({ id }));
export async function text() {
  const todo = await api.fetch(todoQuery, '1');
  return todo?.text;
}
`,
};

interface Queries {
  text(): Promise<string | undefined>;
}

afterAll(cleanUp);

describe('why an operation was started', () => {
  let compiled: Project;
  const environment = process.env.NODE_ENV;

  beforeAll(async () => {
    compiled = await project('tags', 'typescript', FILES);
  });
  afterAll(() => {
    process.env.NODE_ENV = environment;
    compiled.close();
  });

  it('an exchange sees it in a production build: id, reason and cause, without the variables', async () => {
    expect(compiled.diagnostics).toEqual([]);
    process.env.NODE_ENV = 'production';
    const seen: Operation[] = [];
    const exchange = composeExchanges([mapExchange({ onOperation: (operation) => void seen.push(operation) }), cacheExchange]);
    const { load } = compiled.build({ verify: false, exchange });
    const queries = await load<Queries>('queries.ts');
    expect(await queries.text()).toBe('todo 1');
    const query = seen.find((operation) => operation.kind === 'query')!;
    expect(query.context.nogql).toEqual({ id: expect.any(Number), reason: 'call', cause: { name: 'queries_todoQueryQuery' } });
    expect(JSON.stringify(query.context.nogql)).not.toContain('"1"');
  });
});

it("the testing guide's table lists every reason, in order", () => {
  const readme = readFileSync(new URL('../../../docs/guide/testing.md', import.meta.url), 'utf8');
  const section = readme.slice(readme.indexOf('### Why did it fetch?'));
  const table = section.slice(0, section.search(/\n#+ /));
  const reasons = [...table.matchAll(/^\| `(\w+)` \|/gm)].map((row) => row[1]);
  expect(reasons).toEqual([...REQUEST_REASONS]);
});
