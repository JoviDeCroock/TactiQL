/**
 * Data put into a list kept in a record that is written with entries, `{ a: [...todos] }`: under a key that names no
 * member, by a name the list is given, or through a function that hands it out. What reads the record reads it, so the
 * field is selected on it too, or the put is an error.
 */
import { describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import type { BackendName } from '../src/index.ts';
import { checkProject } from './small-project.ts';

const SDL =
  'type Query { todos(limit: Int!): [Todo!]! todo(id: ID!): Todo } type Todo { id: ID! text: String! done: Boolean! }';

const RECORD = 'const by: Record<string, Todo[]> = { a: [...list] };';
const READ = 'return by.a!.map((row) => row.text);';

/** What puts `first` in, and what reads it: `text` is selected on `first` and on `list`. */
const FOLLOWED: Readonly<Record<string, string>> = {
  madeUnderKey: `${RECORD} (by[key] ??= []).push(first); ${READ}`,
  madeByOr: `${RECORD} (by[key] || (by[key] = [])).push(first); ${READ}`,
  everyList: `${RECORD} (by[key] ??= []).push(first); return Object.values(by).flat().map((row) => row.text);`,
  constOfMade: `${RECORD} const into = (by[key] ??= []); into.push(first); ${READ}`,
  constOfKey: `${RECORD} const into = by[key]!; into.push(first); ${READ}`,
  assignedKey: `${RECORD} let into: Todo[]; into = by[key]!; into.push(first); ${READ}`,
  constOfMember: `const by: { a: Todo[] } = { a: [...list] }; const into = by.a; into.push(first); ${READ}`,
};

/** Not followed: TACTIQL1007 at what is put in. */
const SAID: Readonly<Record<string, string>> = {
  handedOutByKey: `${RECORD} const at = (each: string) => by[each]!; at(key).push(first); ${READ}`,
  handedOutMember: `const by: { a: Todo[] } = { a: [...list] }; const get = () => by.a; get().push(first); ${READ}`,
  handedOutKept: `${RECORD} const at = (each: string) => by[each]!; const into = at(key); into.push(first); ${READ}`,
  otherKeyWritten: `${RECORD} by[key] = [first]; ${READ}`,
};

/** Nothing of `first` is put in, or into a list the function makes. */
const QUIET: Readonly<Record<string, string>> = {
  emptied: `${RECORD} by[key] = []; void first.id; ${READ}`,
  ownList: `${RECORD} const own = () => { const mine: { a: Todo[] } = { a: [] }; return mine.a; }; own().push(first); ${READ}`,
};

describe.each<BackendName>(['typescript', 'tsrs'])('what is put into a record with entries (%s)', (backend) => {
  it(
    'is selected as what reads the record reads it, or the put is an error',
    async () => {
      const cases = { ...FOLLOWED, ...SAID, ...QUIET };
      const { diagnostics, operations } = await checkProject(
        SDL,
        Object.fromEntries(
          Object.entries(cases).map(([name, body]) => [
            `${name}.ts`,
            `import { startQuery, type Todo } from './graphql';
export function use_${name}(key: string) {
  const query = startQuery();
  const list = query.todos({ limit: 1 });
  const first = query.todo({ id: '1' })!;
  ${body}
}
`,
          ]),
        ),
        backend,
      );
      const found = Object.fromEntries(
        Object.keys(cases).map((name) => {
          const document = operations.find((each) => each.name.startsWith(`${name}_`))?.document ?? '';
          return [
            name,
            [
              /\btodo\([^)]*\) \{[^}]*\btext\b/.test(document.replace(/\s+/g, ' ')),
              diagnostics.filter((each) => each.file.endsWith(`/${name}.ts`)).map((each) => each.code),
            ],
          ];
        }),
      );
      const all = (names: object, said: [boolean, string[]]) =>
        Object.fromEntries(Object.keys(names).map((name) => [name, said]));
      expect(found).toEqual({
        ...all(FOLLOWED, [true, []]),
        ...all(SAID, [false, ['TACTIQL1007']]),
        ...all(QUIET, [false, []]),
      });
    },
    compileLimit(5),
  );
});
