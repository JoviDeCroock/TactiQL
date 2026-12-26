/** The imports found in the text of a module the program does not hold, which no parser reads. */
import { describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import { loadBackend, type BackendName } from '../src/checker/backend.ts';
import { compiledEntryImports } from '../src/project/compiled-entries.ts';

describe.each<BackendName>(['typescript', 'tsrs'])('the imports of a module outside the program with %s', (name) => {
  it(
    'are found around text the scanner takes for no token',
    async () => {
      const backend = await loadBackend(name);
      const found = (code: string) =>
        compiledEntryImports(code, (specifier) => specifier === './graphql', true, backend).map(
          (entry) => `${entry.name} ${code.slice(entry.start, entry.end)}`,
        );
      // `#` starts a private name, and the scanner does not move past one without a name.
      for (const text of ['#{n}', 'No. #', '# {n} ##', 'é# 👍 \\ @', '#', '5 # 6 #{n}#']) {
        expect(found(`export const Badge = ({ n }) => <b>${text}</b>;\n`), text).toEqual([]);
        expect(
          found(
            `const Badge = ({ n }) => <b>${text}</b>;\nimport { startQuery as start } from './graphql';\nstart();\n`,
          ),
          text,
        ).toEqual(['startQuery startQuery']);
      }
      expect(found("import { startQuery } from './graphql';\nclass A { #n = 1; get() { return this.#n; } }")).toEqual([
        'startQuery startQuery',
      ]);
    },
    compileLimit(1),
  );
});
