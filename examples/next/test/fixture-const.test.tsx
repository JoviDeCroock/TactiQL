/**
 * A fixture kept in a variable: `defineFixture({ ... })` (or `{ ... } satisfies ClientFixture`)
 * keeps its literal types and runs, and a field or value the schema does not have is one line
 * of type error at it; a plain const (`status: 'OPEN'` widened to `string`) is not one, and
 * the type error's first line says how to write it.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { expect, it } from 'vitest';
import { connect } from '../src/graphql';
import { defineFixture, mockClient, type ClientFixture } from '../src/graphql.testing';
import { todoById } from '../src/queries';

const fixture = {
  query: { todo: { id: 't1', text: 'Write tests', status: 'OPEN', author: { id: 'u1', name: 'Ada', avatar: 'avatar' } } },
} satisfies ClientFixture;

const defined = defineFixture({
  query: { todo: { id: 't1', text: 'Write tests', status: 'OPEN', author: { id: 'u1', name: 'Ada', avatar: 'avatar' } } },
});

it('answers from a const fixture written with satisfies', async () => {
  const todo = await connect(mockClient(fixture)).fetch(todoById, 't1');
  expect(todo).toMatchObject({ id: 't1', status: 'OPEN' });
});

it('answers from a fixture written with defineFixture, which a test can change', async () => {
  expect(await connect(mockClient(defined)).fetch(todoById, 't1')).toMatchObject({ id: 't1', status: 'OPEN' });
  defined.query.todo.text = 'Ship it';
  expect(await connect(mockClient(defined)).fetch(todoById, 't1')).toMatchObject({ text: 'Ship it' });
});

/** The type errors of `lines` in a module next to the app's, one per line. */
function typeErrors(lines: string[]): string[] {
  const project = join(import.meta.dirname, '..');
  const dir = join(project, '.const-fixture');
  mkdirSync(dir, { recursive: true });
  try {
    writeFileSync(join(dir, 'tsconfig.json'), JSON.stringify({ extends: '../tsconfig.json', compilerOptions: { incremental: false }, include: ['widened.ts'] }));
    writeFileSync(join(dir, 'widened.ts'), [...lines, ''].join('\n'));
    const require = createRequire(import.meta.url);
    const tsc = join(dirname(require.resolve('typescript/package.json')), 'bin', 'tsc');
    const { stdout } = spawnSync(process.execPath, [tsc, '-p', dir], { encoding: 'utf8' });
    return stdout.split('\n').filter((line) => /^\S/.test(line));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

it('says in the first line of the type error how to write a const fixture; defineFixture names a wrong field or value in one line', () => {
  const errors = typeErrors([
    `import { defineFixture, mockClient } from '../src/graphql.testing';`,
    `const fixture = { query: { todo: { id: 't1', status: 'OPEN' } } };`,
    'mockClient(fixture);',
    `defineFixture({ query: { todo: { id: 't1', staus: 'OPEN' } } });`,
    `defineFixture({ query: { todo: { id: 't1', status: 'OPN' } } });`,
    `defineFixture({ query: { search: [{ __typename: 'User', id: 'u1', text: 'x' }] } });`,
  ]);
  expect(errors[0]).toMatch(/widened\.ts\(3,12\): error TS2345: /);
  expect(errors[0]).toContain(`"in a const, write: const fixture = defineFixture({ ... })"`);
  expect(errors.slice(1)).toEqual([
    `.const-fixture/widened.ts(4,44): error TS2322: Type '"OPEN"' is not assignable to type '"Todo has no field staus"'.`,
    expect.stringMatching(/^\.const-fixture\/widened\.ts\(5,44\): error TS2820: Type '"OPN"' is not assignable to type '.*Status.*'\. Did you mean '"OPEN"'\?$/),
    `.const-fixture/widened.ts(6,67): error TS2322: Type '"x"' is not assignable to type '"User has no field text"'.`,
  ]);
});
