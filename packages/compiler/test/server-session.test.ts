/**
 * With `serverComponents`, whether a hook call is an error depends on the modules that
 * import the module it is in: a build session must compile that module again when one of
 * them gains or loses `'use client'`, or starts or stops importing it, and when what the
 * server runs reaches it another way: a route file appears, a route re-exports it, a
 * `'use server'` module calls it, a page loads it lazily, a module it does not import
 * starts rendering the component a page hands it.
 */
import { cpSync, mkdirSync, readFileSync, rmSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { BuildSession, type BackendName } from '../src/index.ts';

const here = dirname(fileURLToPath(import.meta.url));
/** Inside the package, so the copies resolve what the fixture resolves. */
const scratch = join(here, '.scratch', `rsc-${process.pid}`);

afterAll(() => rmSync(scratch, { recursive: true, force: true }));

describe.each<BackendName>(['typescript', 'tsrs'])('a session with server components on %s', (backend) => {
  it('compiles a module with a hook again when the modules importing it change what it is', async () => {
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
    const session = new BuildSession({
      config: { schema: 'schema.graphql', backend, keyFields: false, serverComponents: true },
    });
    await session.start(root, { serve: false, production: false });
    try {
      const errorsOf = (file: string) =>
        session.transform(src(file), readFileSync(src(file), 'utf8'))!.errors.map((error) => error.code);
      const affected = () => session.rebuild().map((file) => file.slice(root.length + 5));
      const inner = 'app/island/Inner.tsx';
      const island = 'app/island/Island.tsx';
      const page = 'app/todos/page.tsx';
      expect(errorsOf(inner)).toEqual([]);
      expect(errorsOf(page)).toEqual([]);

      // The only module importing it is no client module any more: a route of its own, on the server.
      edit(island, (text) => text.replace("'use client';\n", ''));
      expect(affected()).toContain(inner);
      expect(errorsOf(inner)).toEqual(['TACTIQL1185']);

      edit(island, (text) => `'use client';\n${text}`);
      expect(affected()).toContain(inner);
      expect(errorsOf(inner)).toEqual([]);

      // A server module starts rendering it: it was not among the module's importers before.
      const extra =
        'import { Inner } from \'../island/Inner\';\nexport function Extra() { return <Inner id="1" />; }\n';
      edit(page, (text) => `${text}${extra}`);
      expect(affected()).toContain(inner);
      expect(errorsOf(inner)).toEqual(['TACTIQL1185']);

      edit(page, (text) => text.replace(extra, ''));
      expect(affected()).toContain(inner);
      expect(errorsOf(inner)).toEqual([]);
    } finally {
      session.close();
    }
  });

  it('compiles a module with a hook again when what the server runs reaches it another way', async () => {
    const root = join(scratch, `${backend}-reach`);
    rmSync(root, { recursive: true, force: true });
    mkdirSync(scratch, { recursive: true });
    cpSync(join(here, 'fixtures', 'rsc'), root, { recursive: true });
    const src = (file: string) => join(root, 'src', file);
    let tick = Date.now() / 1000 + 10;
    const session = new BuildSession({
      config: { schema: 'schema.graphql', backend, keyFields: false, serverComponents: true },
    });
    await session.start(root, { serve: false, production: false });
    const short = (files: string[]) => files.map((file) => file.slice(root.length + 5));
    const write = (file: string, text: string) => {
      const existed = (() => {
        try {
          readFileSync(src(file));
          return true;
        } catch {
          return false;
        }
      })();
      mkdirSync(dirname(src(file)), { recursive: true });
      writeFileSync(src(file), text);
      utimesSync(src(file), tick, tick++);
      return short(existed ? session.rebuild() : session.changed([{ file: src(file), event: 'create' }]));
    };
    const remove = (file: string) => {
      unlinkSync(src(file));
      return short(session.changed([{ file: src(file), event: 'delete' }]));
    };
    try {
      const inner = 'app/island/Inner.tsx';
      const errorsOf = () =>
        session.transform(src(inner), readFileSync(src(inner), 'utf8'))!.errors.map((error) => error.code);
      const renders =
        'import { Inner } from \'../island/Inner\';\nexport default function Page() { return <Inner id="1" />; }\n';
      expect(errorsOf()).toEqual([]);

      // Routes by place: a page renders it; the same file in a private folder is no route.
      expect(write('app/_drafts/page.tsx', renders)).not.toContain(inner);
      expect(errorsOf()).toEqual([]);
      expect(write('app/placed/page.tsx', renders)).toContain(inner);
      expect(errorsOf()).toEqual(['TACTIQL1185']);
      expect(remove('app/placed/page.tsx')).toContain(inner);
      expect(errorsOf()).toEqual([]);

      // A route re-exports it.
      expect(write('app/reexport/page.tsx', "export { Inner as default } from '../island/Inner';\n")).toContain(inner);
      expect(errorsOf()).toEqual(['TACTIQL1185']);
      expect(remove('app/reexport/page.tsx')).toContain(inner);
      expect(errorsOf()).toEqual([]);

      // A server action calls it, whoever imports the action; without 'use server' nothing runs the module.
      const action =
        "import { Inner } from './Inner';\nexport async function act() { return String(Inner({ id: '1' })); }\n";
      expect(write('app/island/actions.ts', `'use server';\n${action}`)).toContain(inner);
      expect(errorsOf()).toEqual(['TACTIQL1185']);
      expect(write('app/island/actions.ts', action)).toContain(inner);
      expect(errorsOf()).toEqual([]);
      remove('app/island/actions.ts');

      // A page loads it lazily and renders it; then only loads it.
      const lazy = (body: string) =>
        `export default async function Page() {\n  const { Inner } = await import('../island/Inner');\n  return ${body};\n}\n`;
      expect(write('app/lazy/page.tsx', lazy('<Inner id="1" />'))).toContain(inner);
      expect(errorsOf()).toEqual(['TACTIQL1185']);
      expect(write('app/lazy/page.tsx', lazy('<p>{typeof Inner}</p>'))).toContain(inner);
      expect(errorsOf()).toEqual([]);
      remove('app/lazy/page.tsx');

      // A page hands it to a shell, which does not import it: the shell starts rendering it, then stops.
      const shell = (body: string) =>
        `export function Shell({ Body }: { Body: (props: { id: string }) => any }) {\n  return <div>${body}</div>;\n}\n`;
      write('app/values/Shell.tsx', shell(''));
      write(
        'app/values/page.tsx',
        "import { Inner } from '../island/Inner';\nimport { Shell } from './Shell';\nexport default function Page() { return <Shell Body={Inner} />; }\n",
      );
      expect(errorsOf()).toEqual([]);
      expect(write('app/values/Shell.tsx', shell('<Body id="1" />'))).toContain(inner);
      expect(errorsOf()).toEqual(['TACTIQL1185']);
      expect(write('app/values/Shell.tsx', shell(''))).toContain(inner);
      expect(errorsOf()).toEqual([]);
    } finally {
      session.close();
    }
  });
});
