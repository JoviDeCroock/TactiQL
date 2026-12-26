/**
 * A guard after the start of a query is evaluated twice, in the call and where the code tests it. A getter may answer
 * otherwise the second time, so a guard that runs one is no variable, however it is read: what it guards is fetched.
 */
import { expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import type { BackendName } from '../src/index.ts';
import { checkProject } from './small-project.ts';

const SDL = 'type Query { todos(limit: Int!): [Todo!]! } type Todo { id: ID! text: String! }';

/** A guard in a hook, in the callback of `api.query()` and in a definition, by what it reads: a getter, or a property. */
const HOOK: Record<string, string> = {
  dotted: 'box.open',
  bracket: "box['open']",
  constant: 'box[OPEN]',
  either: 'box[key]',
  optional: "maybe?.['open']",
  union: "one['open']",
  property: "box['plain']",
  properties: 'box[plain]',
};
const CALLBACK: Record<string, string> = {
  local: 'const guard = box.open;',
  localBracket: "const guard = box['open'];",
  pattern: 'const { open: guard } = box;',
  nested: 'const { inner: { open: guard } } = box;',
  callbackProperty: 'const { plain: guard } = box;',
};
const NO_GETTER = ['property', 'properties', 'callbackProperty'];

const module = `import { connect, defineQuery, startQuery } from './graphql';

class Flip {
  n = 0;
  plain = true;
  wide = true;
  inner!: Flip;
  get open(): boolean {
    return this.n++ > 0;
  }
}
const OPEN = 'open';
const box = new Flip();
type Props = { key: 'open' | 'plain'; plain: 'plain' | 'wide'; maybe: Flip | undefined; one: Flip | { open: boolean } };

${Object.entries(HOOK)
  .map(
    ([name, guard]) => `export function use_${name}({ key, plain, maybe, one }: Props) {
  const query = startQuery();
  void [key, plain, maybe, one];
  return ${guard} && query.todos({ limit: 1 }).length;
}
`,
  )
  .join('')}
${Object.entries(CALLBACK)
  .map(
    ([name, local]) => `export function ${name}(client: Parameters<typeof connect>[0]) {
  return connect(client).query((query) => {
    ${local}
    return guard ? query.todos({ limit: 1 }).length : 0;
  });
}
`,
  )
  .join('')}
export const defined = defineQuery((query, flip: Flip) => {
  const guard = flip.open;
  return guard ? query.todos({ limit: 1 }) : [];
});
export function Defined() {
  return startQuery(defined, box).map((todo) => todo.text);
}
`;

it.each<BackendName>(['typescript', 'tsrs'])(
  'is a variable only where no getter runs, on %s',
  async (backend) => {
    const { diagnostics, operations } = await checkProject(SDL, { 'guards.ts': module }, backend);
    expect(diagnostics.map((each) => each.message)).toEqual([]);
    const conditional = operations.filter((each) => each.document.includes('@include')).map((each) => each.name);
    expect(operations).toHaveLength(Object.keys(HOOK).length + Object.keys(CALLBACK).length + 1);
    expect(conditional.map((name) => name.replace(/^guards_(use_)?|Query$/g, '')).sort()).toEqual(
      [...NO_GETTER].sort(),
    );
  },
  compileLimit(3),
);
