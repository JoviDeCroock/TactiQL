/**
 * Schema data that is thrown: what catches it has it typed any or unknown, so the fields read there are not known.
 * Refused at the throw (TACTIQL1160); a throw without data is not.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import type { CheckResult } from '../src/index.ts';
import { checkProject } from './small-project.ts';

const SDL = `
type Query { me: Me! }
type Me { id: ID! name: String! }
type Problem { message: String! code: Int! }
type SaveFailed { problem: Problem! }
type SaveOk { me: Me! }
union SaveResult = SaveFailed | SaveOk
type Mutation { save(email: String!): SaveResult! }
`;

const HEAD = `import { startMutation, startQuery, type Problem } from './graphql';
declare function alert(text: unknown): void;
`;
/** A button whose click saves, runs `then` on a failed result, and shows what `caught` says of what it catches. */
const button = (then: string, caught = '(error as any).message') => `${HEAD}
class SaveError extends Error { constructor(public problem: Problem) { super('refused'); } }
export function Save() {
  const mutation = startMutation();
  const save = async () => {
    const result = await mutation.save({ email: 'x' });
    if (result.__typename === 'SaveFailed') ${then}
  };
  return <button onClick={async () => {
    try { await save(); } catch (error) { alert(${caught}); }
  }}>{startQuery().me.name}{String(SaveError)}</button>;
}
`;

const REFUSED = {
  'the data': 'throw result.problem;',
  'an object holding it': "throw { problem: result.problem, at: 'save' };",
  'a copy': 'throw { ...result.problem };',
  'the result': 'throw result;',
  'a const of it': '{ const { problem } = result; throw problem; }',
  'one of two': "throw result.problem ?? new Error('unknown');",
};
const TAKEN: Record<string, readonly [then: string, caught?: string]> = {
  'an error with its fields': ['throw new Error(result.problem.message);'],
  'a field': ['throw result.problem.message;', 'String(error)'],
  'an object of fields': ['throw { message: result.problem.message };'],
};
const KEPT = button('throw new SaveError(result.problem);', "error instanceof SaveError ? 'refused' : ''");
const SUSPENDS = `${HEAD}
export function Suspends({ ready }: { ready: boolean }) {
  const mutation = startMutation();
  if (!ready) throw mutation.save({ email: 'x' });
  try { alert('x'); } catch (error) { throw error; }
  return <p>{startQuery().me.name}</p>;
}
`;
/** Every case is a module of one project. */
const MODULES = {
  ...Object.fromEntries(Object.values(REFUSED).map((then, index) => [`Refused${index}.tsx`, button(then)])),
  ...Object.fromEntries(Object.values(TAKEN).map((each, index) => [`Taken${index}.tsx`, button(...each)])),
  'Kept.tsx': KEPT,
  'Suspends.tsx': SUSPENDS,
};

describe.each(['tsrs', 'typescript'] as const)('data that is thrown (%s)', (backend) => {
  let result: CheckResult;
  beforeAll(async () => {
    result = await checkProject(SDL, MODULES, backend);
  }, compileLimit(3));
  const errors = (name: string) =>
    result.diagnostics
      .filter((each) => each.severity === 'error' && each.file.endsWith(`/${name}.tsx`))
      .map((each) => `${each.code} ${each.message}`);

  it.each(Object.keys(REFUSED).map((name, index) => [name, index] as const))('refuses %s', (_, index) => {
    expect(errors(`Refused${index}`)).toEqual([expect.stringMatching(/^TACTIQL1160 .*thrown here/)]);
  });

  it.each(Object.keys(TAKEN).map((name, index) => [name, index] as const))('takes %s', (_, index) => {
    expect(errors(`Taken${index}`)).toEqual([]);
    expect(result.operations.find((each) => each.name === `Taken${index}_save_saveMutation`)?.document).toMatch(
      /problem \{\s*(__typename\s*)?message/,
    );
  });

  it('says it once for data put in an error of its own class', () => {
    expect(errors('Kept')).toEqual([
      expect.stringMatching(/^TACTIQL1007 .*"SaveError" keeps what its constructor is given/),
    ]);
  });

  it('takes a promise thrown to suspend, and an error thrown on', () => {
    expect(errors('Suspends')).toEqual([]);
  });
});
