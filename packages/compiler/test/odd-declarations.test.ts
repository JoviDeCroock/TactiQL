/**
 * Declarations few modules write, which stopped the compiler or broke the build: a const that names itself, an item an
 * array pattern skips, and an entry of the generated module that a module exports again.
 */
import { describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import type { BackendName } from '../src/index.ts';
import { checkProject } from './small-project.ts';

const SDL = `
type Query { todos(limit: Int!): [Todo!]! viewer: User }
type Mutation { addTodo(text: String!): Todo }
type Todo { id: ID! text: String! }
type User { id: ID! name: String! }
`;

describe.each<BackendName>(['typescript', 'tsrs'])('odd declarations on %s', (backend) => {
  it(
    'checks a module with consts that name themselves or each other',
    async () => {
      const { diagnostics, operations } = await checkProject(
        SDL,
        {
          'package.d.ts': `declare module 'shower' { export function show(value: unknown): void; export type Feed = any; }`,
          'circle.ts': `import { show } from 'shower';
import { startMutation, startQuery } from './graphql';
// @ts-expect-error
const label = label;
// @ts-expect-error
const a = b;
const b = a;
// @ts-expect-error
const { deep } = deep;
export function useShown() {
  show(label);
  show(a);
  show(deep);
  return startQuery().todos({ limit: 1 }).map((todo) => todo.text);
}
export function useAdd() {
  const mutation = startMutation();
  return (into: any) => {
    // @ts-expect-error
    const feed: any = feed;
    void into;
    return mutation.addTodo({ text: 'x' }, { insert: { into: feed, value: { id: '1', text: 'x' } } });
  };
}
`,
        },
        backend,
      );
      expect(operations.some((operation) => operation.document.includes('text'))).toBe(true);
      expect(diagnostics.filter((diagnostic) => diagnostic.file.endsWith('package.d.ts'))).toEqual([]);
    },
    compileLimit(3),
  );

  it(
    'checks a module whose array pattern skips an item, where an argument may throw and where a lost read is explained',
    async () => {
      const { diagnostics } = await checkProject(
        SDL,
        {
          'skipped.ts': `import { useState } from 'react';
import { startQuery } from './graphql';
export function useSkipped({ n }: { n: bigint }) {
  const query = startQuery();
  const [, setX] = useState(0);
  const [, , [, third] = []] = [] as string[][];
  return [query.todos({ limit: 1n / n > 0n ? 1 : 2 }).map((todo) => todo.text), setX, third];
}
`,
          'registry.ts': `import type { Todo } from './graphql';
const [, minor] = '7.1'.split('.');
const handlers: Record<string, (todo: Todo) => string> = {};
export function register(name: string, handler: (todo: Todo) => string) { handlers[name + minor] = handler; }
`,
          'plugin.ts': `import { register } from './registry';
register('todo', (todo) => todo.text);
`,
        },
        backend,
      );
      expect(diagnostics.map((each) => `${each.file.split('/').at(-1)} ${each.code}`)).toEqual([
        'plugin.ts TACTIQL1020',
      ]);
    },
    compileLimit(3),
  );

  it(
    'keeps the value import of an entry the module exports again or hands on',
    async () => {
      const code: Record<string, string> = {};
      const { diagnostics } = await checkProject(
        SDL,
        {
          'namespace.ts': `import * as graphql from './graphql';
export const viewer = graphql.defineQuery((query) => query.viewer?.name);
export { graphql };
`,
          'renamed.ts': `import * as graphql from './graphql';
export const viewer = graphql.defineQuery((query) => query.viewer?.name);
export { graphql as gql };
`,
          'held.ts': `import * as graphql from './graphql';
export const viewer = graphql.defineQuery((query) => query.viewer?.name);
export const all = { graphql };
`,
          'type-only.ts': `import * as graphql from './graphql';
export const viewer = graphql.defineQuery((query) => query.viewer?.name);
export type { graphql };
`,
          'other.ts': `import * as graphql from './graphql';
export const viewer = graphql.defineQuery((query) => query.viewer?.name);
export { viewer as graphql };
`,
          'named.ts': `import { defineQuery } from './graphql';
export const viewer = defineQuery((query) => query.viewer?.name);
export { defineQuery };
`,
        },
        backend,
        (compiler) => {
          for (const file of compiler.projectFiles().filter((each) => !/graphql|\.d\.ts/.test(each.split('/').at(-1)!)))
            code[file.split('/').at(-1)!] = compiler.transform(file)?.code ?? '';
        },
      );
      expect(diagnostics.filter((diagnostic) => diagnostic.severity === 'error')).toEqual([]);
      const typeOnly = Object.fromEntries(
        Object.entries(code).map(([file, text]) => [file, /import type|\btype defineQuery/.test(text)]),
      );
      expect(typeOnly).toEqual({
        'namespace.ts': false,
        'renamed.ts': false,
        'held.ts': false,
        'type-only.ts': true,
        'other.ts': true,
        'named.ts': false,
      });
    },
    compileLimit(3),
  );
});
