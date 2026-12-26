/**
 * An argument, input field or directive argument with a default in the schema may be left out, whatever its
 * type. graphql 17 keeps a default written in SDL (or read from introspection, which the compiler prints to
 * SDL) in `default`, as `{ literal }` or `{ value }`; one given in code stays in `defaultValue`. Every place
 * that asks "must this be given" asks both, through one helper.
 */
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildSchema,
  GraphQLInt,
  GraphQLNonNull,
  GraphQLObjectType,
  GraphQLSchema,
  type GraphQLInputObjectType,
} from 'graphql';
import { describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import { Compiler, resolveConfig, SchemaModel } from '../src/index.ts';
import { operationDirectivesOf } from '../src/schema/directives.ts';
import { placeholderFor } from '../src/shared/literal.ts';
import { hasDefault, isRequiredInput } from '../src/schema/schema-defaults.ts';
import { runtimeStub } from './projectRuntime.ts';

const app = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'app');

const SDL = `
scalar Money
directive @d(a: Int! = 1, b: Int) on QUERY
input I { n: Int! = 1, price: Money! = "0", m: Int! }
type Query { f(arg: Int! = 5, i: I): Int }
`;

describe('a default in the schema', () => {
  const schema = buildSchema(SDL);
  const arg = schema.getQueryType()!.getFields().f!.args[0]!;
  const input = schema.getType('I') as GraphQLInputObjectType;

  it('is a default in every shape graphql keeps it in', () => {
    expect(arg.default).toBeDefined();
    expect(hasDefault(arg)).toBe(true);
    expect(hasDefault(input.getFields().n!)).toBe(true);
    expect(hasDefault(schema.getDirective('d')!.args[0]!)).toBe(true);
    // Given in code: graphql 17 leaves it in `defaultValue`.
    const coded = new GraphQLSchema({
      query: new GraphQLObjectType({
        name: 'Q',
        fields: { f: { type: GraphQLInt, args: { x: { type: new GraphQLNonNull(GraphQLInt), defaultValue: 3 } } } },
      }),
    });
    const x = coded.getQueryType()!.getFields().f!.args[0]!;
    expect(x.default).toBeUndefined();
    expect(hasDefault(x)).toBe(true);
    expect(isRequiredInput(x)).toBe(false);
    expect(isRequiredInput(input.getFields().m!)).toBe(true);
    expect(isRequiredInput(arg)).toBe(false);
  });

  it("is not named by the config's operationDirectives: a required argument with a default may be left out", () => {
    expect(operationDirectivesOf(SchemaModel.fromSDL(SDL), { d: ['b'] })).toEqual([
      { directive: 'd', on: ['query'], arguments: [{ name: 'b', type: 'Int' }] },
    ]);
  });

  it("gets no placeholder in an input object, a custom scalar's included", () => {
    expect(placeholderFor(input)).toEqual({ m: 0 });
  });

  it('is not required of an object passed as the arguments', { timeout: compileLimit(5) }, async () => {
    const project = realpathSync(mkdtempSync(join(tmpdir(), 'tactiql-defaults-')));
    try {
      writeFileSync(
        join(project, 'schema.graphql'),
        `${readFileSync(join(app, 'schema.graphql'), 'utf8')}\nextend type Query { page(id: ID!, size: Int! = 5): Todo }\n`,
      );
      writeFileSync(join(project, 'tsconfig.json'), readFileSync(join(app, 'tsconfig.json')));
      mkdirSync(join(project, 'src', 'screens'), { recursive: true });
      copyFileSync(runtimeStub, join(project, 'src', 'runtime.d.ts'));
      // page(id: ID!, size: Int! = 5): the object leaves size to the schema, as its TypeScript type lets it.
      writeFileSync(
        join(project, 'src', 'screens', 'page.ts'),
        [
          "import { startQuery } from '../graphql';",
          '',
          'export function usePage(args: { id: string }) {',
          '  return startQuery().page(args)?.text;',
          '}',
          '',
        ].join('\n'),
      );
      const compiler = await Compiler.create(
        resolveConfig({ root: project, schema: 'schema.graphql', backend: 'typescript' }),
      );
      try {
        expect(compiler.check().diagnostics.map((diagnostic) => `${diagnostic.code}: ${diagnostic.message}`)).toEqual(
          [],
        );
        // The query asks with the id alone; the server uses its default for size.
        const [operation] = compiler.transform(join(project, 'src', 'screens', 'page.ts'))!.operations;
        expect(operation!.document).toMatch(/page\(id: \$\w+\)/);
      } finally {
        compiler.close();
      }
    } finally {
      rmSync(project, { recursive: true, force: true });
    }
  });
});
