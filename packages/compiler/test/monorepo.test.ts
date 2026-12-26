/**
 * Monorepos: a package shared as source is part of the app's program and is followed like the app's own
 * files, outside the config's root too; a package built to dist/ gives the compiler its types only, so a
 * component of it given schema data is TACTIQL1007, which says so and names the two ways out; and a built
 * package whose props list the fields they read compiles, selecting those fields.
 */
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { Compiler, resolveConfig } from '../src/index.ts';
import { monorepo } from './monorepo-world.ts';
import { compileLimit } from '../../../vitest.shared.ts';

const roots: string[] = [];
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

async function compile(built: boolean) {
  const root = monorepo({ built });
  roots.push(root);
  const app = join(root, 'apps', 'web');
  const config = resolveConfig({
    root: app,
    schema: '../../packages/graphql/schema.graphql',
    output: '../../packages/graphql/src/graphql.ts',
    backend: 'typescript',
  });
  const compiler = await Compiler.create(config);
  try {
    const { diagnostics, operations } = compiler.check();
    return {
      root,
      diagnostics,
      documents: new Map(operations.map((operation) => [operation.name, operation.document])),
    };
  } finally {
    compiler.close();
  }
}

describe('a monorepo', () => {
  it(
    'follows a component of a package shared as source, and one of a built package whose props list what it reads',
    async () => {
      const { diagnostics, documents } = await compile(false);
      expect(diagnostics.map((diagnostic) => `${diagnostic.code}: ${diagnostic.message}`)).toEqual([]);
      // packages/ui/src/TodoCard.tsx, outside the config's root, reads the text and the author's name.
      expect(documents.get('SharedQuery')).toContain(
        'fragment TodoCard_todo on Todo {\n  __typename\n  author {\n    __typename\n    id\n    name\n  }\n  id\n  text\n}',
      );
      // packages/ui-typed's props: Pick<Todo, 'id' | 'text'> & { author: Pick<User, 'name'> }.
      const typed = documents.get('TypedQuery')!;
      expect(typed).toMatch(/author \{\n\s+__typename\n\s+id\n\s+name\n\s+\}/);
      expect(typed).toContain('text');
      expect(typed).not.toContain('done');
    },
    compileLimit(3),
  );

  it(
    'says a component of a built package is not in the program, and how to consume it as source or declare what it reads',
    async () => {
      const { root, diagnostics } = await compile(true);
      const built = diagnostics.filter(
        (diagnostic) => diagnostic.file === join(root, 'apps', 'web', 'src', 'Built.tsx'),
      );
      expect(built.map((diagnostic) => [diagnostic.code, diagnostic.recipe])).toEqual([
        ['TACTIQL1007', 'consume-as-source'],
      ]);
      expect(built[0]!.message).toBe(
        'Cannot see what reads the Todo data passed as "todo": "BuiltCard" comes from the package @acme/ui-built as built code (BuiltCard.d.ts): ' +
          'its code is not in the program, only its types, so the compiler cannot see what it reads. Consume the package as source: point its ' +
          'package.json "exports" (or a tsconfig "paths" entry) at its src/, which Vite and Next.js then compile with the app ("Monorepos" in the ' +
          "setup guide). Or have it declare what it reads: type the parameter with only those fields, like Pick<Todo, '<field>'> with each field it " +
          'reads in place of <field>, and a Pick for each object it reads further.',
      );
    },
    compileLimit(3),
  );
});
