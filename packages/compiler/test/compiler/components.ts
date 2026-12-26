/** Components as a project writes them: spread props, wrappers, fixtures. Run by `compiler.test.ts`. */
import { beforeAll, expect, it } from 'vitest';
import { type Compiler } from '../../src/index.ts';
import { file, type Suite } from './suite.ts';

export function components(suite: Suite): void {
  let compiler: Compiler;
  beforeAll(() => {
    compiler = suite.compiler;
  });

  it('compiles plain objects spread as props, and feeds and query roots in hook dependency lists', () => {
    expect(compiler.transform(file('flows/plainSpread.tsx'))!.diagnostics).toEqual([]);
  });

  it('sees through memo, forwardRef, library wrappers and project wrappers that render a component with the same props', () => {
    const result = compiler.transform(file('hoc/wrapped.tsx'))!;
    expect(result.diagnostics).toEqual([]);
    const document = result.operations[0]!.document;
    for (const fragment of ['hoc_wrapped_Item_todo', 'hoc_wrapped_Done_todo', 'hoc_wrapped_Forwarded_todo'])
      expect(document).toContain(`...${fragment}`);
    // A wrapper that renders it with other props says what it is.
    const [diagnostic, ...rest] = compiler.transform(file('hoc/wrappedErrors.tsx'))!.diagnostics;
    expect(rest).toEqual([]);
    expect(diagnostic).toMatchObject({ code: 'TACTIQL1007', line: 17, column: 72 });
    expect(diagnostic!.message).toBe(
      'Cannot see what reads the Todo data passed as "todo": "Titled" is what the higher-order component withTitle(Item) returns, ' +
        'and the compiler cannot see through it to "Item" (it does not render "Item" with the same props, or its code is out of sight). ' +
        'Render "Item" where the data is passed to it, inside what the wrapper adds, or have the wrapper render it with the props it ' +
        'is given (<Inner {...props} />).',
    );
  });

  it('lets fixtures reach components that receive data, and asks for mock() where a plain object cannot answer a read', () => {
    const fixtures = compiler.transform(file('testing/fixtures.tsx'))!;
    expect(fixtures.diagnostics).toEqual([]);
    expect(fixtures.operations).toEqual([]);
    // Printed list fixtures pasted as the prop (`[mock<Todo>({ ... })]`), and the forms a test builds fixtures in (review F14).
    const pasted = compiler.transform(file('testing/pastedFixtures.tsx'))!;
    expect(pasted.diagnostics).toEqual([]);
    expect(pasted.operations).toEqual([]);
    // Given to a component that groups them and reads them through a registry, an action and a value every query computes.
    const grouped = compiler.transform(file('testing/pastedSweep.tsx'))!;
    expect(grouped.diagnostics).toEqual([]);
    expect(grouped.operations.map((operation) => operation.document.split(' ')[0])).toEqual(['mutation']);
    // Directly, and through the fragment of a child the component renders.
    const { diagnostics } = compiler.transform(file('testing/fixtureErrors.tsx'))!;
    expect(diagnostics.map((diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code}`)).toEqual([
      '8:15 TACTIQL1110',
      '9:16 TACTIQL1110',
    ]);
    expect(diagnostics[0]!.message).toBe(
      'This object is passed to Card as Todo data, and it reads "comments" with arguments: compiled, it reads "comments_f42f3e5c", ' +
        'which a plain object does not have. Wrap it in mock<Todo>(...) from @tactiql/runtime/testing, which answers that read from ' +
        '"comments" (or a function of its arguments).',
    );
    expect(diagnostics[1]!.message).toContain('and Card_todo, which it spreads, reads "comments"');
    expect(
      compiler.check([file('testing/fixtureErrors.tsx')]).diagnostics.map((diagnostic) => diagnostic.code),
    ).toEqual(['TACTIQL1110', 'TACTIQL1110']);
  });
}
