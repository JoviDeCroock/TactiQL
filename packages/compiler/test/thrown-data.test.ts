/**
 * Schema data that is thrown: what catches it has it typed any or unknown, so the fields read there are not known.
 * Refused at the throw (TACTIQL1160); a throw without data is not.
 */
import { describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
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

describe.each(['tsrs', 'typescript'] as const)('data that is thrown (%s)', (backend) => {
  const check = async (code: string) => {
    const { diagnostics, operations } = await checkProject(SDL, { 'App.tsx': code }, backend);
    return {
      errors: diagnostics.filter((each) => each.severity === 'error').map((each) => `${each.code} ${each.message}`),
      document: operations.find((each) => each.kind === 'mutation')?.document ?? '',
    };
  };

  it.each([
    ['the data', 'throw result.problem;'],
    ['an object holding it', "throw { problem: result.problem, at: 'save' };"],
    ['a copy', 'throw { ...result.problem };'],
    ['the result', 'throw result;'],
    ['a const of it', '{ const { problem } = result; throw problem; }'],
    ['one of two', "throw result.problem ?? new Error('unknown');"],
  ])(
    'refuses %s',
    async (_, then) => {
      const { errors } = await check(button(then));
      expect(errors).toEqual([expect.stringMatching(/^TACTIQL1160 .*thrown here/)]);
    },
    compileLimit(2),
  );

  it.each([
    ['an error with its fields', 'throw new Error(result.problem.message);', undefined],
    ['a field', 'throw result.problem.message;', 'String(error)'],
    ['an object of fields', 'throw { message: result.problem.message };', undefined],
  ])(
    'takes %s',
    async (_, then, caught) => {
      const { errors, document } = await check(button(then, caught));
      expect(errors).toEqual([]);
      expect(document).toMatch(/problem \{\s*(__typename\s*)?message/);
    },
    compileLimit(2),
  );

  it(
    'says it once for data put in an error of its own class',
    async () => {
      const { errors } = await check(
        button('throw new SaveError(result.problem);', "error instanceof SaveError ? 'refused' : ''"),
      );
      expect(errors).toEqual([expect.stringMatching(/^TACTIQL1007 .*"SaveError" keeps what its constructor is given/)]);
    },
    compileLimit(2),
  );

  it(
    'takes a promise thrown to suspend, and an error thrown on',
    async () => {
      const { errors } = await check(`${HEAD}
export function Suspends({ ready }: { ready: boolean }) {
  const mutation = startMutation();
  if (!ready) throw mutation.save({ email: 'x' });
  try { alert('x'); } catch (error) { throw error; }
  return <p>{startQuery().me.name}</p>;
}
`);
      expect(errors.filter((each) => each.includes('thrown here'))).toEqual([]);
    },
    compileLimit(2),
  );
});
