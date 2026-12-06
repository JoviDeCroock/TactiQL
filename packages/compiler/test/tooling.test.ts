import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Compiler, resolveConfig, rootFieldsOf } from '../src/index.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'app');

describe('what tools are told', () => {
  let compiler: Compiler;
  beforeAll(async () => {
    compiler = await Compiler.create(resolveConfig({ root, schema: 'schema.graphql', backend: 'typescript' }));
  });
  afterAll(() => compiler.close());

  it('a fragment of a callback the compiler follows where it is passed cannot be spread', () => {
    const analysis = compiler.analyze(join(root, 'src', 'print', 'flatPages.ts'))!;
    // `feed.pages.flatMap((page) => page.connection.edges)`: its reads are in the page query.
    const fragments = [...analysis.fragments.values()];
    expect(fragments.map((fragment) => fragment.name)).toEqual(['flatPages_edges_connection']);
    expect(compiler.spreadable(fragments[0]!)).toBe(false);
    // A component's fragment can be, whether or not anything renders it yet.
    const item = compiler.analyze(join(root, 'src', 'TodoItem.tsx'))!;
    expect([...item.fragments.values()].every((fragment) => compiler.spreadable(fragment))).toBe(true);
  });

  it('names the response key of each root field', () => {
    const [operation] = compiler.analyze(join(root, 'src', 'print', 'flatPages.ts'))!.operations;
    expect(rootFieldsOf(compiler.link(operation!).document)).toEqual([
      { key: 'todoPages_adc87858', field: 'todoPages' },
      { key: 'viewer', field: 'viewer' },
    ]);
  });
});
