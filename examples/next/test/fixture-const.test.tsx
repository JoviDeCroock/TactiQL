/**
 * A fixture kept in a const: with `satisfies ClientFixture` it keeps its literal types and
 * runs; without it (`status: 'OPEN'` widened to `string`), the type error's first line says
 * how to write it.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { expect, it } from 'vitest';
import { connect } from '../src/graphql';
import { mockClient, type ClientFixture } from '../src/graphql.testing';
import { todoById } from '../src/queries';

const fixture = {
  query: { todo: { id: 't1', text: 'Write tests', status: 'OPEN', author: { id: 'u1', name: 'Ada', avatar: 'avatar' } } },
} satisfies ClientFixture;

it('answers from a const fixture written with satisfies', async () => {
  const todo = await connect(mockClient(fixture)).fetch(todoById, 't1');
  expect(todo).toMatchObject({ id: 't1', status: 'OPEN' });
});

it('says in the first line of the type error how to write a const fixture without satisfies', () => {
  const project = join(import.meta.dirname, '..');
  const dir = join(project, '.const-fixture');
  mkdirSync(dir, { recursive: true });
  try {
    writeFileSync(join(dir, 'tsconfig.json'), JSON.stringify({ extends: '../tsconfig.json', compilerOptions: { incremental: false }, include: ['widened.ts'] }));
    writeFileSync(join(dir, 'widened.ts'), [
      `import { mockClient } from '../src/graphql.testing';`,
      `const fixture = { query: { todo: { id: 't1', status: 'OPEN' } } };`,
      'mockClient(fixture);',
      '',
    ].join('\n'));
    const require = createRequire(import.meta.url);
    const tsc = join(dirname(require.resolve('typescript/package.json')), 'bin', 'tsc');
    const { stdout, status } = spawnSync(process.execPath, [tsc, '-p', dir], { encoding: 'utf8' });
    expect(status).not.toBe(0);
    const [first] = stdout.split('\n');
    expect(first).toMatch(/widened\.ts\(3,12\): error TS2345: /);
    expect(first).toContain(`"in a const, write: const fixture = { ... } satisfies ClientFixture"`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
