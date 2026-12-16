// One edit of a component after a warm check of a todos-sized app, as an editor checks it
// (`update` with the edited text, then `check([file])`), as `tactiql check --watch` does
// (`BuildSession.changed`, then `check()`), and as a dev server does (`changed`, then the
// transforms it asks for). Each must give what a compiler started after the edit gives: a kept
// result that fetches less than the code reads is a bug. Two edits, one after the other: one
// changes what the component reads, one changes only text it renders.
import { cpSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import { BuildSession, Compiler, resolveConfig, type BackendName, type CheckResult } from '../src/index.ts';

const example = realpathSync(join(import.meta.dirname, '../../../examples/todos'));
const settings = { schema: 'schema.graphql', output: 'src/graphql.ts', persisted: true } as const;
const projects: string[] = [];
afterAll(() => {
  for (const root of projects) rmSync(root, { recursive: true, force: true });
});

/** The edits, in order: each replaces one text of `src/TodoItem.tsx` as the one before left it. */
const EDITS = [
  { name: 'an argument it reads a field with dropped', from: 'user.avatar({ size: 24 })', to: 'user.avatar' },
  { name: 'only text it renders changed', from: "' (yours)'", to: "' (mine)'" },
] as const;

/** A copy of the todos example that shares its dependencies, and the component the edits change. */
function copy() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'tactiql-one-edit-')));
  projects.push(root);
  cpSync(example, root, { recursive: true, filter: (path) => !relative(example, path).startsWith('node_modules') });
  symlinkSync(join(example, 'node_modules'), join(root, 'node_modules'));
  return { root, file: join(root, 'src', 'TodoItem.tsx') };
}

/** The component's text after the edit. */
function edited(file: string, edit: (typeof EDITS)[number], text = readFileSync(file, 'utf8')): string {
  expect(text).toContain(edit.from);
  return text.replace(edit.from, edit.to);
}

/** What a check gives, with operations by name and diagnostics as sorted text. */
function outcome(result: CheckResult) {
  const operation = ({ dependencies: _, ...rest }: CheckResult['operations'][number]) => rest;
  const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name);
  return {
    operations: result.operations.map(operation).sort(byName),
    fed: result.fed.map(operation).sort(byName),
    unsent: result.unsent.map((unsent) => JSON.stringify(unsent)).sort(),
    diagnostics: result.diagnostics.map((diagnostic) => JSON.stringify(diagnostic)).sort(),
    manifest: result.manifest,
  };
}

describe.each<BackendName>(['typescript', 'tsrs'])('one edit after a warm check on %s', (backend) => {
  /** A cold compiler's check of the project as it is on disk now. */
  async function cold(root: string, files?: readonly string[]) {
    const compiler = await Compiler.create(resolveConfig({ root, backend, ...settings }));
    try {
      return outcome(compiler.check(files));
    } finally {
      compiler.close();
    }
  }

  it('checks the edited component in an editor as a cold compiler does', async () => {
    const { root, file } = copy();
    const compiler = await Compiler.create(resolveConfig({ root, backend, ...settings }));
    try {
      compiler.check();
      for (const edit of EDITS) {
        const text = edited(file, edit);
        compiler.update({ overlay: { [file]: text } });
        const result = outcome(compiler.check([file]));
        writeFileSync(file, text);
        expect(result, edit.name).toEqual(await cold(root, [file]));
      }
    } finally {
      compiler.close();
    }
  }, compileLimit(8));

  it('checks the project after the edit under check --watch as a cold compiler does', async () => {
    const { root, file } = copy();
    const session = new BuildSession({ config: { root, backend, ...settings } });
    try {
      await session.start(root, { serve: false, production: false });
      session.compiler!.check();
      for (const edit of EDITS) {
        writeFileSync(file, edited(file, edit));
        session.changed([{ file, event: 'update' }]);
        expect(outcome(session.compiler!.check()), edit.name).toEqual(await cold(root));
      }
    } finally {
      session.close();
    }
  }, compileLimit(8));

  it('serves every module after the edit in dev as a cold session does', async () => {
    const { root, file } = copy();
    const served = (session: BuildSession, module: string) => {
      const result = session.transform(module, readFileSync(module, 'utf8'));
      return JSON.stringify({ code: result?.code, diagnostics: result?.diagnostics });
    };
    const session = new BuildSession({ config: { root, backend, ...settings } });
    try {
      await session.start(root, { serve: true, production: false });
      const held = new Map(session.compiler!.sourceFiles().map((module) => [module, served(session, module)]));
      for (const edit of EDITS) {
        writeFileSync(file, edited(file, edit));
        for (const module of [file, ...session.changed([{ file, event: 'update' }])]) held.set(module, served(session, module));
        const fresh = new BuildSession({ config: { root, backend, ...settings } });
        try {
          await fresh.start(root, { serve: true, production: false });
          const modules = fresh.compiler!.sourceFiles();
          expect([...held.keys()].sort(), edit.name).toEqual([...modules].sort());
          for (const module of modules) expect(held.get(module), `${edit.name}: ${relative(root, module)}`).toBe(served(fresh, module));
        } finally {
          fresh.close();
        }
      }
    } finally {
      session.close();
    }
  }, compileLimit(8));
});
