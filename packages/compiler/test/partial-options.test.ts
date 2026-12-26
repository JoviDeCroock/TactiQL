/** `errorsOf()` takes a query started with `partial: true`: where the options say it, spread, named or written last. */
import { expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import type { BackendName } from '../src/index.ts';
import { checkProject } from './small-project.ts';

const SDL = 'type Query { todos(limit: Int!): [Todo!]! } type Todo { id: ID! text: String! }';

const PARTIAL = {
  spread: '{ ...base }',
  cast: '{ ...(base as { readonly partial: true }) }',
  inner: '{ ...{ partial: true } }',
  after: '{ ...off, partial: true }',
  shorthand: '{ partial }',
  constant: '{ partial: ON }',
  unrelated: '{ partial: true, ...other }',
  perhaps: '{ partial: true, ...given }',
};
const NOT = {
  spreadOff: '{ ...off }',
  overwritten: '{ partial: true, ...off }',
  overwrittenInner: '{ partial: true, ...{ partial: false } }',
  nothing: '{ ...other }',
  unknown: '{ ...given }',
};

it.each<BackendName>(['typescript', 'tsrs'])(
  'is asked for where the last word is not true, on %s',
  async (backend) => {
    const module = `import { errorsOf, startQuery } from './graphql';
const base = { partial: true } as const;
const off = { partial: false } as const;
const other = {};
const ON = true;
const partial = true;
${Object.entries({ ...PARTIAL, ...NOT })
  .map(
    ([name, options]) => `export function ${name}Page({ given }: { given: { partial?: boolean } }) {
  const query = startQuery(${options});
  return [given, query.todos({ limit: 1 }).map((todo) => todo.text), errorsOf(query)];
}
`,
  )
  .join('')}
export function shadowPage() {
  const partial = false;
  const query = startQuery({ partial });
  return [query.todos({ limit: 1 }).map((todo) => todo.text), errorsOf(query)];
}
`;
    const { diagnostics } = await checkProject(SDL, { 'page.ts': module }, backend);
    expect(
      diagnostics.map((each) => `${each.code} ${/page_(\w+)PageQuery/.exec(each.message)?.[1] ?? each.message}`),
    ).toEqual([...Object.keys(NOT), 'shadow'].map((name) => `TACTIQL1100 ${name}`));
  },
  compileLimit(3),
);
