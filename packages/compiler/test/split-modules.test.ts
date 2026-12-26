/** Which modules with a query are compiled as the file they are of (see `project/split-modules.ts`). */
import { describe, expect, it } from 'vitest';
import { splitFileOf } from '../src/project/split-modules.ts';

const TEXT = `import { startQuery } from './graphql';\nexport const name = () => startQuery().viewer?.name;\n`;
const asked = (id: string, code = TEXT) => {
  const said: string[] = [];
  return {
    file: splitFileOf(
      id,
      code,
      (file) => (file.endsWith('.tsx') ? [undefined, TEXT] : undefined),
      (message) => void said.push(message),
    ),
    said,
  };
};

describe('a module with a query', () => {
  it.each(['/app/index.tsx?tsr-split=component', '/app/index.tsx?worker_file&type=module', 'C:/app/index.tsx?x'])(
    'is compiled as its file: %s',
    (id) => {
      expect(asked(id)).toEqual({ file: id.slice(0, id.indexOf('?')), said: [] });
    },
  );

  it.each(['?raw', '?url', '?inline', '?url&no-inline', '?worker&inline', '?x=1&raw', '?source='])(
    'is left alone when it asks for the file as data: %s',
    (query) => {
      expect(asked(`/app/index.tsx${query}`)).toEqual({ file: undefined, said: [] });
    },
  );

  it('is left alone when its file is none the compiler takes, or it has no query', () => {
    expect(asked('/app/style.css?used')).toEqual({ file: undefined, said: [] });
    expect(asked('/app/index.tsx')).toEqual({ file: undefined, said: [] });
  });

  it('is left alone when its text is another, which is said where it starts an operation', () => {
    expect(asked('/app/index.tsx?part', `import { x } from './x';\nexport const y = x();\n`)).toEqual({
      file: undefined,
      said: [],
    });
    // Compiled before it was cut: the operation is there.
    expect(
      asked(
        '/app/index.tsx?part',
        `import { startQuery } from './graphql';\nexport const y = () => startQuery($tactiql_y);\n`,
      ),
    ).toEqual({ file: undefined, said: [] });
    expect(asked('/app/index.tsx?part', TEXT.replace('name =', 'other ='))).toEqual({
      file: undefined,
      said: [expect.stringMatching(/its startQuery\(\) throws when it runs.*Put tactiql\(\) first/)],
    });
  });
});
