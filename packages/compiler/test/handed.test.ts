/**
 * What a build session compares to tell a build tool which modules changed: everything the
 * tool shows of a module, not only its code. A diagnostic's related location names a line of
 * another file, so an edit there that moves the line changes what the tool shows, while the
 * module's code and its own diagnostics' spans stay the same.
 */
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { BuildSession, type BackendName } from '../src/index.ts';
import { compileLimit } from '../../../vitest.shared.ts';

const here = dirname(fileURLToPath(import.meta.url));
const app = join(here, 'fixtures', 'app');
/** Inside the package, so the copies resolve what the fixture resolves. */
const scratch = join(here, '.scratch', `handed-${process.pid}`);

afterAll(() => rmSync(scratch, { recursive: true, force: true }));

/** The fixture app's modules this test needs, with the schema module and declarations they compile with. */
const FILES = ['graphql.ts', 'graphql.testing.ts', 'jsx.d.ts', 'modules.d.ts', 'react.d.ts', 'runtime.d.ts', 'signals.d.ts', 'argErrors.tsx', 'ArgItem.tsx', 'ArgProps.tsx'];

describe.each<BackendName>(['typescript', 'tsrs'])('a session on %s', (backend) => {
  it('reports a module whose related location moves with an edit of another file', async () => {
    const root = join(scratch, backend);
    rmSync(root, { recursive: true, force: true });
    mkdirSync(join(root, 'src'), { recursive: true });
    for (const name of ['schema.graphql', 'tsconfig.json']) cpSync(join(app, name), join(root, name));
    for (const name of FILES) cpSync(join(app, 'src', name), join(root, 'src', name));
    const errors = join(root, 'src', 'argErrors.tsx');
    const props = join(root, 'src', 'ArgProps.tsx');
    const session = new BuildSession({ config: { schema: 'schema.graphql', backend } });
    await session.start(root, { serve: true, production: false });
    try {
      const related = () => session.transform(errors, readFileSync(errors, 'utf8'))!.diagnostics
        .flatMap((diagnostic) => (diagnostic.related ?? []).filter((at) => at.file === props).map((at) => `${diagnostic.code} ${at.line}:${at.column}`));
      for (const file of session.compiler!.sourceFiles()) session.transform(file, readFileSync(file, 'utf8'));
      // NOGQL1011: the prop that `ArgProps` declares, where it declares it.
      const before = related();
      expect(before).toHaveLength(1);
      const [code, line] = before[0]!.split(/[ :]/);

      writeFileSync(props, `// A line above everything.\n${readFileSync(props, 'utf8')}`);
      expect(session.changed([{ file: props, event: 'update' }])).toContain(errors);
      expect(related()).toEqual([`${code} ${Number(line) + 1}:1`]);
    } finally {
      session.close();
    }
  }, compileLimit(2));
});
