/**
 * A mutation that returns a union or an interface of payloads: each member's objects with key fields are selected for the
 * cache, also those of a member the code does not read (`if (result.__typename === 'Failed') ...`), as they are of a plain
 * payload. Without them nothing on screen that shows the changed object is asked again.
 */
import { buildSchema, parse, validate } from 'graphql';
import { beforeAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import type { BackendName, CheckResult } from '../src/index.ts';
import { checkProject } from './small-project.ts';

const SDL = `
type Query { run(id: ID!): Run }
type Run { id: ID! status: String! }
type Failed { message: String! }
union Stop = Stopped | Failed
type Stopped { run: Run! }
union Move = Moved | MaybeMoved | MovedAll | Run | Failed
type Moved { run: Run! }
type MaybeMoved { run: Run before: Run }
type MovedAll { run: [Run!]! }
interface Change { message: String run: Run }
type Renamed implements Change { message: String run: Run other: Run }
type Dropped implements Change { message: String run: Run! }
type Mutation { stop(id: ID!): Stop! move(id: ID!): Move! change(id: ID!): Change! }
`;

const APP = `import { startMutation, startQuery } from './graphql';
export function Screen() { return <p>{startQuery().run({ id: '1' })?.status}</p>; }
export function Buttons() {
  const mutation = startMutation();
  const stop = async () => {
    const result = await mutation.stop({ id: '1' });
    if (result.__typename === 'Failed') alert(result.message);
  };
  const move = async () => {
    const result = await mutation.move({ id: '1' });
    if (result.__typename === 'MaybeMoved') alert(result.run?.status);
  };
  const change = async () => alert((await mutation.change({ id: '1' })).message);
  return <><button onClick={stop} /><button onClick={move} /><button onClick={change} /></>;
}
`;

describe.each<BackendName>(['typescript', 'tsrs'])('a union of payloads, on %s', (backend) => {
  let result: CheckResult;
  beforeAll(async () => {
    result = await checkProject(SDL, { 'App.tsx': APP }, backend);
  }, compileLimit(5));
  const document = (field: string) =>
    result.operations.find((each) => each.name.includes(`_${field}Mutation`))!.document.replace(/\s+/g, ' ');

  it('is valid, without an error', () => {
    expect(result.diagnostics.map((each) => `${each.code}: ${each.message}`)).toEqual([]);
    const schema = buildSchema(SDL);
    for (const each of result.operations) expect(validate(schema, parse(each.document)).map(String)).toEqual([]);
  });

  it('selects the object of a member the code does not read', () => {
    expect(document('stop')).toContain('... on Stopped { __typename run { __typename id } }');
    expect(document('stop')).toContain('... on Failed { __typename message }');
  });

  it('members that return a field of one name as different types: under a response key of their own, the one read as written', () => {
    expect(document('move')).toContain(
      '... on MaybeMoved { __typename before { __typename id } run { __typename id status } }',
    );
    expect(document('move')).toMatch(/\.\.\. on Moved \{ __typename run_\w{8}: run \{ __typename id \} \}/);
    expect(document('move')).toMatch(/\.\.\. on MovedAll \{ __typename run_\w{8}: run \{ __typename id \} \}/);
    expect(document('move')).toContain('... on Run { __typename id }');
  });

  it("an interface: its own object once, a member's beside it", () => {
    expect(document('change')).toContain(
      '{ __typename message run { __typename id } ... on Renamed { __typename other { __typename id } } }',
    );
  });
});
