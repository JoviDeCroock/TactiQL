/**
 * The first component `tactiql init` prints works as printed: compiled, rendered under a Provider
 * with the props its signature names, it asks for its field with what it was given. An argument
 * named `key`, `ref` or `children` is no prop a component receives: init names it after the field.
 */
import { rmSync } from 'node:fs';
import { Client, cacheExchange, fetchExchange } from '@urql/core';
import { buildSchema, execute, parse } from 'graphql';
import { Window } from 'happy-dom';
import { afterAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import { firstComponent } from '../../cli/src/init.ts';
import { SchemaModel } from '../../compiler/src/index.ts';
import { until } from './scenarios.ts';
import { build, scratch, viewOf } from './compiled-project.ts';

const window = new Window({ url: 'http://localhost/' });
for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event'] as const) {
  Object.defineProperty(globalThis, key, {
    value: key === 'window' ? window : window[key],
    configurable: true,
    writable: true,
  });
}
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

describe.each(['key', 'ref', 'children', 'slug'])('the first component of a field whose argument is %s', (argument) => {
  it(
    'renders, asking for the field with the prop it was given',
    async () => {
      const sdl = `type Query { codeOfConduct(${argument}: String!): CodeOfConduct }\ntype CodeOfConduct { id: ID! name: String }\n`;
      // The compiler's sources' model; init's types name the built package's, the same class.
      const printed = firstComponent(SchemaModel.fromSDL(sdl) as never, 'graphql')!;
      // The props, as its signature names them.
      const prop = /^export function \w+\(\{ (\w+) \}/m.exec(printed.code)![1]!;
      expect(prop).toBe(
        argument === 'slug' ? 'slug' : `codeOfConduct${argument[0]!.toUpperCase()}${argument.slice(1)}`,
      );
      const built = await build(
        `init-${argument}`,
        'react',
        sdl,
        { [`${printed.name}.tsx`]: printed.code },
        `${printed.name}.tsx`,
      );

      const schema = buildSchema(sdl);
      const asked: unknown[] = [];
      const client = new Client({
        url: 'http://localhost/graphql',
        exchanges: [cacheExchange, fetchExchange],
        preferGetMethod: false,
        fetch: async (_url: unknown, init?: { body?: unknown }) => {
          const body = JSON.parse(String(init?.body)) as { query: string; variables?: Record<string, unknown> };
          asked.push(body.variables);
          const rootValue = {
            codeOfConduct: (args: Record<string, string>) => ({ id: '1', name: `conduct of ${args[argument]}` }),
          };
          return Response.json(
            JSON.parse(
              JSON.stringify(
                await execute({ schema, document: parse(body.query), rootValue, variableValues: body.variables ?? {} }),
              ),
            ),
          );
        },
      });
      const view = await viewOf('react', window as never);
      const { Provider, QueryBoundary } = view.bindings;
      view.render(
        view.h(
          Provider,
          { value: client },
          view.h(
            QueryBoundary,
            { pending: 'loading', fallback: (error: Error) => `failed: ${error.message}` },
            view.h(built.exports[printed.name], { [prop]: 'contributors' }),
          ),
        ),
      );
      try {
        await until(() => expect(view.text()).toBe('conduct of contributors'));
        // One request, its one variable the prop's value (the compiler names variables its own way).
        expect(asked.map((variables) => Object.values(variables as object))).toEqual([['contributors']]);
      } finally {
        view.unmount();
      }
    },
    compileLimit(2),
  );
});
