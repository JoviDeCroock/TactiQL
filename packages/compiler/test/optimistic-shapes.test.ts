/**
 * What the artifact says of an optimistic value or a patch that writes several objects: the arms of a condition, two
 * objects of one type, the arms of an object without key fields. The runtime looks up each field the call's own literal
 * has, so the shape has to hold the lists, values and nested objects of all of them, in whichever order they are written.
 * What then shows on another screen is held by `packages/runtime/test/optimistic-values.test.ts`.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import type { BackendName, CheckResult } from '../src/index.ts';
import { checkProject } from './small-project.ts';

const SDL = `
type Query { issue(id: ID!): Issue item(id: ID!): Item }
type Issue implements Item { id: ID! title: String! count(first: Int): Int! labels: [Label!]! assignees: [User!]! meta: Meta reactions: [Reaction!]! place: Place owner: User head: Meta }
type Task implements Item { id: ID! title: String! place: Room owner: Room head: Desk size: Int }
interface Item { id: ID! title: String! }
type Label { id: ID! name: String! }
type User { id: ID! name: String! }
type Room { id: ID! name: String! }
type Place { x: Int! }
type Reaction { content: String! }
type Meta { lead: Room owner: User reviewer: User notes: [Note!]! desk: Desk }
type Desk { lead: User deputy: User }
type Note { text: String! }
type Mutation { save(id: ID!): Issue change(id: ID!): Item touch(id: ID!): Boolean }
`;

const LABELS = "{ id, labels: issue.labels.filter((label) => label.name !== 'bug') }";
const ASSIGNEES = "{ id, assignees: issue.assignees.filter((user) => user.name !== 'bob') }";
const USER = "{ id: 'u1', name: 'new' }";
const patched = (fields: string) => fields.replace('{ id', "{ __typename: 'Issue', id");

/** Each call's option, by the name of its function. */
const CALLS: Record<string, string> = {
  Lists: `save({ id }, { optimistic: c ? ${LABELS} : ${ASSIGNEES} })`,
  Three: `save({ id }, { optimistic: c ? ${LABELS} : id ? ${ASSIGNEES} : { id, title: 'x' } })`,
  Values: "save({ id }, { optimistic: c ? { id, count: 9 } : { id, reactions: [{ content: 'x' }] } })",
  Nested: `save({ id }, { optimistic: { id, meta: c ? { owner: ${USER} } : { reviewer: ${USER} } } })`,
  Deeper: `save({ id }, { optimistic: { id, meta: c ? { desk: { lead: ${USER} } } : { notes: [], desk: { deputy: ${USER} } } } })`,
  Arms: `save({ id }, { optimistic: c ? { id, meta: { owner: ${USER} } } : { id, meta: { reviewer: ${USER} } } })`,
  Patch: `touch({ id }, { patch: [${patched(LABELS)}, { __typename: 'Issue', id: 'other', title: 'x' }] })`,
  Turned: `touch({ id }, { patch: [{ __typename: 'Issue', id: 'other', title: 'x' }, ${patched(LABELS)}] })`,
  Both: `touch({ id }, { patch: c ? ${patched(LABELS)} : [${patched(ASSIGNEES)}] })`,
};

const page = (name: string, call: string) => `import { startMutation, startQuery } from './graphql';

export function ${name}({ id, c }: { id: string; c: boolean }) {
  const issue = startQuery().issue({ id });
  const mutation = startMutation();
  if (!issue) return '';
  const save = () => void mutation.${call};
  save();
  return issue.labels.map((label) => label.name).join() + issue.assignees.map((user) => user.name).join();
}
`;

const itemKeys = (type: string) => ({ [type]: ['id'] });
const user = { keys: itemKeys('User') };

describe.each<BackendName>(['tsrs', 'typescript'])('the shape of several literals (%s)', (backend) => {
  const shapes: Record<string, unknown> = {};
  let result: CheckResult;
  beforeAll(async () => {
    const modules = Object.fromEntries(Object.entries(CALLS).map(([name, call]) => [`${name}.ts`, page(name, call)]));
    // Two types with a field of one name: a value of its object on one, an object with key fields on the other.
    modules['Clash.ts'] = page(
      'Clash',
      "change({ id }, { optimistic: c ? { __typename: 'Issue', id, place: { x: 1 } } : { __typename: 'Task', id, place: { id: 'r1', name: 'x' } } })",
    );
    // One object of either type: `owner` is a User on one and a Room on the other.
    for (const [name, fields] of Object.entries({
      Either: `owner: ${USER}`,
      EitherDeep: `head: { lead: ${USER} }`,
      EitherOwn: `title: 'x', size: 1`,
    }))
      modules[`${name}.ts`] = page(
        name,
        `change({ id }, { optimistic: { __typename: item!.__typename, id, ${fields} } })`,
      ).replace('  const mutation', '  const item = startQuery().item({ id });\n  const mutation');
    result = await checkProject(SDL, modules, backend, (compiler) => {
      for (const file of compiler.schemaModules()) {
        const name = /(\w+)\.ts$/.exec(file)![1]!;
        for (const [, json] of (compiler.transform(file)?.code ?? '').matchAll(/const \$tactiql_\w+ = (\{.*?\});/g)) {
          const artifact = JSON.parse(json!) as { optimistic?: unknown; patch?: { typed: Record<string, unknown> } };
          if (artifact.optimistic || artifact.patch) shapes[name] = artifact.optimistic ?? artifact.patch!.typed.Issue;
        }
      }
    });
  }, compileLimit(4));

  it('has the lists, values and nested objects of each arm', () => {
    const issue = { keys: itemKeys('Issue') };
    const lists = { labels: itemKeys('Label'), assignees: itemKeys('User') };
    expect(shapes).toMatchObject({
      Lists: { ...issue, lists },
      Three: { ...issue, lists },
      Values: { ...issue, values: { count: { whole: true, args: true }, reactions: { whole: true } } },
      Nested: { ...issue, values: { meta: { fields: { owner: user, reviewer: user } } } },
      Deeper: {
        ...issue,
        values: { meta: { values: { notes: { whole: true }, desk: { fields: { lead: user, deputy: user } } } } },
      },
      Arms: { ...issue, values: { meta: { fields: { owner: user, reviewer: user } } } },
    });
  });

  it('has them of each object of one type in a patch, whatever their order', () => {
    const labels = { labels: itemKeys('Label') };
    expect(shapes).toMatchObject({
      Patch: { lists: labels },
      Turned: { lists: labels },
      Both: { lists: { ...labels, assignees: itemKeys('User') } },
    });
  });

  it('has the shape of each type apart where a field of one name is an object with key fields on one and a value on the other', () => {
    expect(result.diagnostics).toEqual([]);
    expect(shapes.Clash).toMatchObject({
      keys: {},
      members: {
        Issue: { keys: itemKeys('Issue'), values: { place: {} } },
        Task: { keys: itemKeys('Task'), fields: { place: { keys: itemKeys('Room') } } },
      },
    });
  });

  it('has the shape of each type apart for one object that may be either, by the typename of the data', () => {
    expect(shapes.Either).toEqual({
      keys: {},
      members: {
        Issue: { keys: itemKeys('Issue'), fields: { owner: user } },
        Task: { keys: itemKeys('Task'), fields: { owner: { keys: itemKeys('Room') } } },
      },
    });
    // (Below an object without key fields, too.)
    expect(shapes.EitherDeep).toEqual({
      keys: {},
      members: {
        Issue: { keys: itemKeys('Issue'), values: { head: { fields: { lead: { keys: itemKeys('Room') } } } } },
        Task: { keys: itemKeys('Task'), values: { head: { fields: { lead: user } } } },
      },
    });
    // One shape says it where the types have the same under each name, or one of them lacks it.
    expect(shapes.EitherOwn).toEqual({ keys: { ...itemKeys('Issue'), ...itemKeys('Task') } });
  });
});
