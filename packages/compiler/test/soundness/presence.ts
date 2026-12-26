/** Tests of whether an object has a field (`'author' in hit`), which ask for its type. Run by `soundness.test.ts`. */
import { expect, it } from 'vitest';
import type { Suite } from './suite.ts';

export function presence(suite: Suite): void {
  const { compile, documents, errors, run } = suite;

  it('tests a field of schema data by the type of the object, which is fetched, and not by whether some read selects the field', async () => {
    const value = async (name: string, ...args: unknown[]) => (await run('presenceTests.ts', name, ...args)).value;
    // (The search gives a todo and a user. Each was false or true by what else the module read.)
    expect(await value('InBranches')).toEqual(['todo 1', 'user 2']);
    expect(await value('InPredicate')).toEqual([false, 'user 2']);
    expect(await value('InArguments')).toEqual(['todo 1', 'avatar-3']);
    expect(await value('InKeys', 'text')).toEqual([true, false]);
    expect(await value('InKeys', 'name')).toEqual([false, true]);
    expect(await value('InMethods')).toEqual([
      [true, true, false, false],
      [false, false, true, true],
    ]);
    expect(await value('InOne')).toEqual([true, false, true, true]);
    expect(await value('InOwn')).toEqual(['false todo 1', 'true mine']);
    // The field itself is not fetched for it.
    expect(
      Object.values(documents('presenceTests.ts')).filter((document) => /\b(author|comments)\b/.test(document)),
    ).toEqual([]);
  });

  it('refuses a test of a field by a key that may be any string', () => {
    expect(errors('presenceTestsErrors.ts')).toEqual(['4:61 TACTIQL1013']);
    expect(compile('presenceTestsErrors.ts').diagnostics[0]!.message).toContain("hit.__typename === 'Todo'");
  });
}
