/** What the reports about a schema say on every machine and with the GraphQL version installed: names in one order, a failure under the change it comes from. */
import { execFileSync } from 'node:child_process';
import { buildSchema } from 'graphql';
import { expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import { requestFailures, schemaChanges } from '../src/index.ts';

it(
  'writes the types of the schema module in one order, whatever the locale of the machine',
  () => {
    // Czech sorts `Ch` after `H`, Danish `Aa` after `Z`.
    const script = `
    import { generateSchemaModule, SchemaModel } from ${JSON.stringify(new URL('../src/index.ts', import.meta.url).href)};
    const model = SchemaModel.fromSDL('type Query { a: Chapter b: Hotel c: Aardvark d: Zebra } type Chapter { x: Int } type Hotel { x: Int } type Aardvark { x: Int } type Zebra { x: Int }');
    console.log(new Intl.Collator().resolvedOptions().locale);
    console.log(generateSchemaModule(model, { runtime: '@tactiql/runtime' }));`;
    const [english, czech, danish] = ['en_US.UTF-8', 'cs_CZ.UTF-8', 'da_DK.UTF-8'].map((LC_ALL) => {
      const out = execFileSync(
        process.execPath,
        ['--disable-warning=ExperimentalWarning', '--input-type=module', '-e', script],
        {
          encoding: 'utf8',
          env: { ...process.env, LC_ALL },
        },
      );
      return { locale: out.slice(0, 2), text: out.slice(out.indexOf('\n')) };
    });
    expect([english!.locale, czech!.locale, danish!.locale]).toEqual(['en', 'cs', 'da']);
    expect(czech!.text).toBe(english!.text);
    expect(danish!.text).toBe(english!.text);
  },
  compileLimit(2),
);

it('puts a request that sends a removed input field under that field', () => {
  const rest = 'type Query { a: Int } type Mutation { add(input: I!): Int }';
  const current = buildSchema(`input I { a: Int b: Int c: Int } ${rest}`);
  const next = buildSchema(`input I { a: String c: Int } ${rest}`);
  const changes = schemaChanges(current, next);
  const { byChange } = requestFailures(
    current,
    next,
    [{ name: 'AddMutation', document: 'mutation AddMutation { add(input: { b: 1, c: 2 }) }' }],
    changes,
  );
  expect([...byChange].map(([change, failures]) => [change.kind, change.coordinate, failures.length])).toEqual([
    ['input-field-removed', 'I.b', 1],
  ]);
});
