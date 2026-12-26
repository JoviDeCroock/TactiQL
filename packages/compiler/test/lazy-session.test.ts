/**
 * A component a parent loads with `lazy(() => import('./X'))` is part of the parent's
 * document: a build session compiles the parent again when the module the loader loads
 * changes what the component reads, also one that read nothing before (its module is in
 * the parent's import closure: an `import()` is an import).
 */
import { cpSync, mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { BuildSession, type BackendName } from '../src/index.ts';

const here = dirname(fileURLToPath(import.meta.url));
/** Inside the package, so the copies resolve what the fixture resolves. */
const scratch = join(here, '.scratch', `lazy-${process.pid}`);

afterAll(() => rmSync(scratch, { recursive: true, force: true }));

describe.each<BackendName>(['typescript', 'tsrs'])('a session with lazily loaded components on %s', (backend) => {
  it('compiles the parent again when the module its loader loads changes what it reads', async () => {
    const root = join(scratch, backend);
    rmSync(root, { recursive: true, force: true });
    mkdirSync(scratch, { recursive: true });
    cpSync(join(here, 'fixtures', 'soundness'), root, { recursive: true });
    const src = (file: string) => join(root, 'src', 'soundness', file);
    let tick = Date.now() / 1000 + 10;
    const write = (file: string, text: string) => {
      writeFileSync(src(file), text);
      // A later modification time than any before it, whatever the file system's resolution.
      utimesSync(src(file), tick, tick++);
    };
    write(
      'lazyQuiet.tsx',
      "import type { Todo } from '../graphql';\nexport default function LazyQuiet({ todo }: { todo: Todo }) {\n  return <p>{typeof todo}</p>;\n}\n",
    );
    write(
      'lazyQuietParent.tsx',
      "import { lazy } from 'react';\nimport { startQuery } from '../graphql';\nconst Quiet = lazy(() => import('./lazyQuiet'));\n" +
        'export function Parent() {\n  return <Quiet todo={startQuery().todos({ limit: 1 })[0]!} />;\n}\n',
    );
    const session = new BuildSession({ config: { schema: 'schema.graphql', backend, keyFields: false } });
    await session.start(root, { serve: false, production: false });
    try {
      const documentOf = (file: string, name: string) => {
        const result = session.transform(src(file), readFileSync(src(file), 'utf8'))!;
        expect(result.errors).toEqual([]);
        return result.operations.find((operation) => operation.name === name)!.document;
      };
      const affected = () => session.rebuild().map((file) => file.slice(root.length + '/src/soundness/'.length));
      expect(documentOf('lazyParents.tsx', 'lazyParents_FromDefaultQuery')).not.toMatch(/\bauthor\b/);
      expect(documentOf('lazyQuietParent.tsx', 'lazyQuietParent_ParentQuery')).not.toMatch(/\btext\b/);

      // The default export lazyParents.tsx loads starts reading the author: the parent's document asks for it.
      write(
        'lazyDetails.tsx',
        readFileSync(src('lazyDetails.tsx'), 'utf8').replace('{todo.text}', "{todo.text}{todo.author?.name ?? ''}"),
      );
      expect(affected()).toContain('lazyParents.tsx');
      expect(documentOf('lazyParents.tsx', 'lazyParents_FromDefaultQuery')).toMatch(/\bauthor\b/);

      // One that read nothing starts reading: no fragment of it was in the parent's document before.
      write('lazyQuiet.tsx', readFileSync(src('lazyQuiet.tsx'), 'utf8').replace('{typeof todo}', '{todo.text}'));
      expect(affected()).toContain('lazyQuietParent.tsx');
      expect(documentOf('lazyQuietParent.tsx', 'lazyQuietParent_ParentQuery')).toMatch(/\btext\b/);
    } finally {
      session.close();
    }
  });
});
