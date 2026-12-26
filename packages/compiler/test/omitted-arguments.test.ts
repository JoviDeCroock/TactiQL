/**
 * A value that is undefined leaves the argument out, and the server fills in the schema's default: also for a non-null
 * argument (`on: Boolean! = true`), which the document used to give a default of its own (false, 0, "").
 * Each document is executed: what the resolver gets is what the schema says.
 */
import { buildSchema, execute, parse, validate } from 'graphql';
import { beforeAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import type { BackendName, CheckResult } from '../src/index.ts';
import { checkProject } from './small-project.ts';

const SDL = `
type Query {
  search(on: Boolean! = true, limit: Int! = 100, order: Order! = NEWEST, ids: [ID!]! = ["1"], filter: Filter): String!
  other(limit: Int! = 7): String!
  must(limit: Int!): String!
  item: Item!
}
type Item { id: ID! tags(on: Boolean! = true, limit: Int! = 5): String! }
type Mutation { save(on: Boolean! = true): Item! }
input Filter { size: Int! = 20 text: String! }
enum Order { OLDEST NEWEST }
`;

const APP = `import { startMutation, startQuery, type Item } from './graphql';
type Paging = { on?: boolean; limit?: number };
export function Fields({ on, limit, order, ids }: Paging & { order?: 'OLDEST' | 'NEWEST'; ids?: string[] }) {
  return <p>{startQuery().search({ on, limit, order, ids })}</p>;
}
export function Whole({ paging }: { paging: Paging }) { return <p>{startQuery().search(paging)}</p>; }
export function Spread({ paging }: { paging: Paging }) { return <p>{startQuery().search({ limit: 3, ...paging })}</p>; }
export function InInput({ size }: { size?: number }) { return <p>{startQuery().search({ filter: { size, text: 'a' } })}</p>; }
export function Shared({ limit }: { limit?: number }) {
  const query = startQuery();
  return <p>{query.search({ limit })}{query.other({ limit })}</p>;
}
export function Guarded({ page }: { page?: { limit: number } }) {
  const query = startQuery();
  return <p>{page ? query.other({ limit: page.limit }) : null}{page ? query.must({ limit: page.limit }) : null}</p>;
}
function Tags({ item, on, limit }: Paging & { item: Item }) { return <i>{item.tags({ on, limit })}</i>; }
export function Passed({ on }: { on?: boolean }) { return <Tags item={startQuery().item} on={on} />; }
function Off({ item, on }: { item: Item; on?: boolean }) { return <i>{item.tags({ on: !on })}</i>; }
export function Computed({ on }: { on?: boolean }) { return <Off item={startQuery().item} on={on} />; }
export function Save({ on }: { on?: boolean }) {
  const mutation = startMutation();
  return <button onClick={() => void mutation.save({ on })}>save</button>;
}
`;

describe.each<BackendName>(['typescript', 'tsrs'])('an argument left undefined, on %s', (backend) => {
  const schema = buildSchema(SDL);
  let result: CheckResult;
  beforeAll(async () => {
    result = await checkProject(SDL, { 'App.tsx': APP }, backend);
  }, compileLimit(5));

  /** The arguments each field of the operation is resolved with, the variables computed as the compiled code does. */
  const asked = (name: string, scope: Record<string, unknown>) => {
    const operation = result.operations.find((each) => each.name.startsWith(`App_${name}`))!;
    const document = parse(operation.document);
    expect(validate(schema, document).map(String)).toEqual([]);
    const seen: Record<string, unknown> = {};
    const resolver = (field: string, answer: unknown) => (args: object) => {
      seen[field] = JSON.parse(JSON.stringify(args));
      return answer;
    };
    const item = { id: '1', tags: resolver('tags', 't') };
    const names = Object.keys(scope);
    const variableValues = Object.fromEntries(
      operation.variables.map((variable) => [
        variable.name,
        new Function(...names, `return ${variable.expr}`)(...names.map((each) => scope[each])),
      ]),
    );
    const answer = execute({
      schema,
      document,
      rootValue: {
        search: resolver('search', 's'),
        other: resolver('other', 'o'),
        must: resolver('must', 'm'),
        item,
        save: resolver('save', item),
      },
      variableValues,
    }) as { errors?: readonly Error[] };
    expect(answer.errors?.map(String)).toBeUndefined();
    return seen;
  };
  const defaults = { on: true, limit: 100, order: 'NEWEST', ids: ['1'] };
  const none = { on: undefined, limit: undefined, order: undefined, ids: undefined };

  it('is no error, also where a component is not given the prop', () => {
    expect(result.diagnostics.map((each) => `${each.code}: ${each.message}`)).toEqual([]);
  });

  it("the server gets the schema's default: each argument, a whole or spread arguments object, a field of an input object", () => {
    expect(asked('Fields', none)).toEqual({ search: defaults });
    expect(asked('Fields', { ...none, on: false, limit: 0 })).toEqual({ search: { ...defaults, on: false, limit: 0 } });
    expect(asked('Whole', { paging: {} })).toEqual({ search: defaults });
    expect(asked('Spread', { paging: {} })).toEqual({ search: { ...defaults, limit: 3 } });
    expect(asked('InInput', { size: undefined })).toEqual({
      search: { ...defaults, filter: { size: 20, text: 'a' } },
    });
  });

  it('one value for two fields with defaults of their own: each gets its own', () => {
    expect(asked('Shared', { limit: undefined })).toEqual({ search: defaults, other: { limit: 7 } });
    expect(asked('Shared', { limit: 2 })).toEqual({ search: { ...defaults, limit: 2 }, other: { limit: 2 } });
  });

  it('a value under a guard, beside a field that requires it', () => {
    expect(asked('Guarded', { page: { limit: 2 } })).toEqual({ other: { limit: 2 }, must: { limit: 2 } });
    expect(asked('Guarded', { page: undefined })).toEqual({});
  });

  it('a prop a child component passes, does not pass or computes with', () => {
    expect(asked('Passed', { on: undefined })).toEqual({ tags: { on: true, limit: 5 } });
    expect(asked('Passed', { on: false })).toEqual({ tags: { on: false, limit: 5 } });
    expect(asked('Computed', { on: undefined })).toEqual({ tags: { on: true, limit: 5 } });
    expect(asked('Computed', { on: true })).toEqual({ tags: { on: false, limit: 5 } });
  });

  it('a mutation', () => {
    expect(asked('Save', { on: undefined })).toEqual({ save: { on: true } });
  });
});
