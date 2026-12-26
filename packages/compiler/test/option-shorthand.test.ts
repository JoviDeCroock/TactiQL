/**
 * The list that `insert` and `remove` name, written in shorthand (`insert: { into, value }`): it compiles to what
 * `into: into` compiles to. The compiler rewrites the list where it is written, which in shorthand is the property.
 */
import { expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import { checkProject } from './small-project.ts';

const SDL = `
type Query { todos(limit: Int!): [Todo!]! pages(first: Int!, after: String): TodoConnection! }
type TodoConnection { nodes: [Todo!]! pageInfo: PageInfo! }
type PageInfo { hasNextPage: Boolean! endCursor: String }
type Todo { id: ID! text: String! }
type Mutation { addTodo(text: String!): Todo! deleteTodo(id: ID!): ID }
type Subscription { todoAdded: Todo! }
`;

const LIST = 'startQuery().todos({ limit: 10 })';
const FEED =
  'startPages((query, after: string | null = null) => query.pages({ first: 5, after }), (page) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : undefined))';

/** What the list is made by, its name, and the call: `LIST` is where the option names it. */
const CASES: Record<string, readonly [list: string, name: 'into' | 'from', call: string]> = {
  insert: [LIST, 'into', 'mutation.addTodo({ text }, { insert: { LIST, value: { id: temporaryId(), text } } });'],
  cast: [LIST, 'into', 'mutation.addTodo({ text }, { insert: ({ value: { id: temporaryId(), text }, LIST }) });'],
  remove: [LIST, 'from', 'mutation.deleteTodo({ id: text }, { remove: { LIST, value: from[0]! } });'],
  feed: [FEED, 'into', 'mutation.addTodo({ text }, { insert: { LIST, value: { id: temporaryId(), text } } });'],
  removed: [
    FEED,
    'from',
    "mutation.deleteTodo({ id: text }, { remove: { LIST, value: { __typename: 'Todo', id: text } } });",
  ],
  definition: [
    'startQuery(recent, 3)',
    'into',
    'mutation.addTodo({ text }, { insert: { LIST, value: { id: temporaryId(), text } } });',
  ],
  event: [LIST, 'into', 'startSubscription().todoAdded({ insert: { LIST } });'],
  gone: [LIST, 'from', 'startSubscription().todoAdded({ remove: { LIST } });'],
};

const page = (name: string, short: boolean) => {
  const [list, named, call] = CASES[name]!;
  const rows = list === FEED ? `${named}.pages.flatMap((each) => each.nodes)` : named;
  return `import { startMutation, startPages, startQuery, startSubscription, temporaryId } from './graphql';
import { recent } from './recent';

export function use_${name}(text: string) {
  const ${named} = ${list};
  const mutation = startMutation();
  void [mutation, temporaryId, startSubscription, startPages, startQuery, recent];
  ${call.replace('LIST', short ? named : `${named}: ${named}`)}
  return ${rows}.map((todo) => todo.text);
}
`;
};

it(
  'compiles to what the property written out compiles to',
  async () => {
    const modules: Record<string, string> = {
      'recent.ts': `import { defineQuery } from './graphql';

export const recent = defineQuery((query, limit: number) => query.todos({ limit }));
`,
    };
    for (const name of Object.keys(CASES)) {
      modules[`${name}.ts`] = page(name, true);
    }
    await checkProject(SDL, modules, 'tsrs', (compiler, result) => {
      expect(result.diagnostics.map((each) => `${each.file} ${each.code} ${each.message}`)).toEqual([]);
      for (const name of Object.keys(CASES)) {
        const file = compiler.schemaModules().find((each) => each.endsWith(`/${name}.ts`))!;
        const code = (short: boolean) => compiler.transform(file, page(name, short))!.code!;
        expect(code(true), name).toBe(code(false));
        expect(code(true), name).toMatch(/(into|from): \{ (parent|feed|list)/);
      }
    });
  },
  compileLimit(4),
);
