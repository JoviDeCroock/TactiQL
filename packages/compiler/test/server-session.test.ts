/**
 * With `serverComponents`, whether a hook call is an error depends on the modules that
 * import the module it is in: a build session must compile that module again when one of
 * them gains or loses `'use client'`, or starts or stops importing it.
 */
import { cpSync, mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { BuildSession, type BackendName } from '../src/index.ts';

const here = dirname(fileURLToPath(import.meta.url));
/** Inside the package, so the copies resolve what the fixture resolves. */
const scratch = join(here, '.scratch', `rsc-${process.pid}`);

afterAll(() => rmSync(scratch, { recursive: true, force: true }));

describe.each<BackendName>(['typescript', 'tsrs'])('a session with server components on %s', (backend) => {
  it('compiles a module with a hook again when the modules importing it change what it is', { timeout: 120_000 }, async () => {
    const root = join(scratch, backend);
    rmSync(root, { recursive: true, force: true });
    mkdirSync(scratch, { recursive: true });
    cpSync(join(here, 'fixtures', 'rsc'), root, { recursive: true });
    const src = (file: string) => join(root, 'src', file);
    let tick = Date.now() / 1000 + 10;
    const edit = (file: string, change: (text: string) => string) => {
      writeFileSync(src(file), change(readFileSync(src(file), 'utf8')));
      // A later modification time than any before it, whatever the file system's resolution.
      utimesSync(src(file), tick, tick++);
    };
    const session = new BuildSession({ config: { schema: 'schema.graphql', backend, keyFields: false, serverComponents: true } });
    await session.start(root, { serve: false, production: false });
    try {
      const errorsOf = (file: string) => session.transform(src(file), readFileSync(src(file), 'utf8'))!.errors.map((error) => error.code);
      const affected = () => session.rebuild().map((file) => file.slice(root.length + 5));
      const inner = 'app/island/Inner.tsx';
      const island = 'app/island/Island.tsx';
      const page = 'app/todos/page.tsx';
      expect(errorsOf(inner)).toEqual([]);
      expect(errorsOf(page)).toEqual([]);

      // The only module importing it is no client module any more: a route of its own, on the server.
      edit(island, (text) => text.replace("'use client';\n", ''));
      expect(affected()).toContain(inner);
      expect(errorsOf(inner)).toEqual(['NOGQL1185']);

      edit(island, (text) => `'use client';\n${text}`);
      expect(affected()).toContain(inner);
      expect(errorsOf(inner)).toEqual([]);

      // A server module starts rendering it: it was not among the module's importers before.
      const extra = "import { Inner } from '../island/Inner';\nexport function Extra() { return <Inner id=\"1\" />; }\n";
      edit(page, (text) => `${text}${extra}`);
      expect(affected()).toContain(inner);
      expect(errorsOf(inner)).toEqual(['NOGQL1185']);

      edit(page, (text) => text.replace(extra, ''));
      expect(affected()).toContain(inner);
      expect(errorsOf(inner)).toEqual([]);
    } finally {
      session.close();
    }
  });
});
