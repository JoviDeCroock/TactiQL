/**
 * What an editor's server needs of a compiler: one that writes nothing (the schema module comes
 * from memory when the file on disk is not what codegen writes), a buffer that ends and leaves
 * the file as it is on disk (`restored`), the diagnostics of one module before linking, and the
 * checker's process. None of it reads a file's text outside an analysis's frame (`textReads`).
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import { Compiler, generatedFiles, resolveConfig, type BackendName, type ResolvedConfig } from '../src/index.ts';

const here = dirname(fileURLToPath(import.meta.url));
const todos = join(here, '..', '..', '..', 'examples', 'todos');
const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'tactiql-editor-')));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const PAGE = `import { startQuery } from './graphql';

export function Page() {
  const user = startQuery().viewer;
  return <img src={user.avatar({ size: 24 })} alt={user.name} />;
}
`;
const UNCALLED = PAGE.replace('user.avatar({ size: 24 })', 'user.avatar');

/** A project on the todos schema, with no schema module on disk. */
function project(name: string): ResolvedConfig {
  const root = join(scratch, name);
  const files: Record<string, string> = {
    'schema.graphql': readFileSync(join(todos, 'schema.graphql'), 'utf8'),
    'tsconfig.json': JSON.stringify({
      compilerOptions: {
        target: 'es2023',
        lib: ['es2023', 'dom'],
        module: 'esnext',
        moduleResolution: 'bundler',
        jsx: 'react-jsx',
        strict: true,
        noEmit: true,
        skipLibCheck: true,
      },
      include: ['src'],
    }),
    'src/Page.tsx': PAGE,
  };
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  // The todos example's packages (react, @tactiql/runtime), as the app's node_modules.
  symlinkSync(join(todos, 'node_modules'), join(root, 'node_modules'));
  return resolveConfig({
    root,
    schema: 'schema.graphql',
    output: 'src/graphql.ts',
    backend: name.endsWith('tsrs') ? 'tsrs' : 'typescript',
  });
}

/** Every file under the root but node_modules, with a hash of its bytes and its modification time. */
function contents(root: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (directory: string) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.name === 'node_modules') continue;
      if (entry.isDirectory()) walk(path);
      else
        out[path.slice(root.length)] =
          `${createHash('sha256').update(readFileSync(path)).digest('hex')} ${statSync(path).mtimeMs}`;
    }
  };
  walk(root);
  return out;
}

/** Where a compiler that writes keeps the record of what it generated (see generated-record.ts). */
const recordOf = (config: ResolvedConfig) =>
  join(
    todos,
    'node_modules',
    '.cache',
    'tactiql',
    `${createHash('sha256').update(config.output).digest('hex').slice(0, 16)}.json`,
  );

/** Whether a process is running (not ended, not a zombie), by `ps`. */
const running = (pid: number) => {
  try {
    return !execFileSync('ps', ['-o', 'stat=', '-p', String(pid)], { encoding: 'utf8' })
      .trim()
      .startsWith('Z');
  } catch {
    return false;
  }
};

const codes = (compiler: Compiler, file: string) =>
  (compiler.moduleDiagnostics(file) ?? []).map((diagnostic) => diagnostic.code);
/** The files read since the last update outside any analysis's or link's frame (see `Compiler.textReads`): none, or a kept analysis would miss them. */
const strays = (compiler: Compiler) => [...compiler.textReads().unattributed.keys()];

describe.each<BackendName>(['typescript', 'tsrs'])('a compiler for an editor on %s', (backend) => {
  it(
    'writes nothing: the schema module is given to the checker from memory',
    { timeout: compileLimit(6) },
    async () => {
      const config = project(`nowrite-${backend}`);
      const before = contents(config.root);
      const compiler = await Compiler.create(config, undefined, { writes: false });
      try {
        expect(compiler.writes).toBe(false);
        const page = join(config.root, 'src', 'Page.tsx');
        expect(codes(compiler, page)).toEqual([]);
        expect(strays(compiler)).toEqual([]);
        // The module the checker has is codegen's, though no file is there.
        expect(compiler.sourceTextOf(config.output)).toBe(
          generatedFiles(config).find((file) => file.path === config.output)!.code,
        );
        compiler.update({ overlay: { [page]: UNCALLED } });
        expect(codes(compiler, page)).toEqual(['TACTIQL1002']);
        // A change on disk of the schema module is not taken: memory has what codegen writes.
        writeFileSync(config.output, 'export {};\n');
        compiler.update({ changed: [config.output] });
        expect(codes(compiler, page)).toEqual(['TACTIQL1002']);
        expect(compiler.check().diagnostics.map((diagnostic) => diagnostic.code)).toEqual(['TACTIQL1002']);
        expect(strays(compiler)).toEqual([]);
        rmSync(config.output);
        compiler.reloadSchema();
        expect(codes(compiler, page)).toEqual(['TACTIQL1002']);
        expect(compiler.writeSchemaModule()).toBe(false);
        const restarted = compiler.restart(config);
        expect(restarted.writes).toBe(false);
        restarted.close();
      } finally {
        compiler.close();
      }
      expect(contents(config.root)).toEqual(before);
      expect(existsSync(recordOf(config))).toBe(false);
    },
  );

  it(
    'restored: a buffer that ends leaves what is on disk, and a file only in memory leaves the project',
    { timeout: compileLimit(6) },
    async () => {
      const config = project(`restored-${backend}`);
      const compiler = await Compiler.create(config, undefined, { writes: false });
      try {
        const page = join(config.root, 'src', 'Page.tsx');
        compiler.update({ overlay: { [page]: UNCALLED } });
        expect(codes(compiler, page)).toEqual(['TACTIQL1002']);
        compiler.update({ restored: [page] });
        expect(codes(compiler, page)).toEqual([]);
        expect(compiler.check([page]).diagnostics).toEqual([]);
        expect(strays(compiler)).toEqual([]);
        expect(compiler.sourceTextOf(page)).toBe(PAGE);
        // Changed on disk after its buffer ended: the snapshot read it again.
        writeFileSync(page, UNCALLED);
        compiler.update({ changed: [page] });
        expect(codes(compiler, page)).toEqual(['TACTIQL1002']);
        expect(compiler.check().diagnostics.map((diagnostic) => diagnostic.code)).toEqual(['TACTIQL1002']);
        expect(strays(compiler)).toEqual([]);
        expect(compiler.sourceTextOf(page)).toBe(UNCALLED);
        // Deleted on disk after that: it leaves the project.
        rmSync(page);
        compiler.update({ changed: [page] });
        expect(compiler.sourceFiles()).not.toContain(page);
        writeFileSync(page, PAGE);
        compiler.update({ created: [page] });
        expect(codes(compiler, page)).toEqual([]);

        // A buffer of a file that is not on disk is a module of the project until it ends.
        const fresh = join(config.root, 'src', 'Fresh.tsx');
        compiler.update({ overlay: { [fresh]: UNCALLED.replace('Page', 'Fresh') } });
        expect(compiler.sourceFiles()).toContain(fresh);
        expect(codes(compiler, fresh)).toEqual(['TACTIQL1002']);
        compiler.update({ restored: [fresh] });
        expect(compiler.moduleDiagnostics(fresh)).toBeUndefined();
        expect(compiler.check().diagnostics).toEqual([]);
        expect(strays(compiler)).toEqual([]);
        expect(compiler.sourceFiles()).not.toContain(fresh);
        expect(existsSync(fresh)).toBe(false);
        // Saved later by another program: what is on disk, not the buffer's last text.
        compiler.update({ changed: [page] });
        expect(compiler.sourceFiles()).not.toContain(fresh);
        writeFileSync(fresh, PAGE.replace('Page', 'Fresh'));
        compiler.update({ created: [fresh] });
        expect(compiler.sourceTextOf(fresh)).toBe(PAGE.replace('Page', 'Fresh'));
        expect(codes(compiler, fresh)).toEqual([]);
      } finally {
        compiler.close();
      }
    },
  );

  it(
    'a byte order mark: offsets are in the text without it, whether the file is read from disk, given, or read again',
    { timeout: compileLimit(6) },
    async () => {
      const config = project(`bom-${backend}`);
      const page = join(config.root, 'src', 'Page.tsx');
      writeFileSync(page, `\uFEFF${UNCALLED}`);
      const compiler = await Compiler.create(config, undefined, { writes: false });
      try {
        const at = () =>
          compiler.moduleDiagnostics(page)!.map((diagnostic) => [diagnostic.code, diagnostic.start, diagnostic.end]);
        const start = UNCALLED.indexOf('user.avatar');
        expect(at()).toEqual([['TACTIQL1002', start, start + 'user.avatar'.length]]);
        // Given as a buffer with its mark, and the file read again after the buffer ended.
        compiler.update({ overlay: { [page]: `\uFEFF// a line\n${UNCALLED}` } });
        expect(compiler.sourceTextOf(page)).toBe(`// a line\n${UNCALLED}`);
        expect(at()).toEqual([['TACTIQL1002', start + 10, start + 10 + 'user.avatar'.length]]);
        compiler.update({ restored: [page] });
        expect(compiler.sourceTextOf(page)).toBe(UNCALLED);
        expect(at()).toEqual([['TACTIQL1002', start, start + 'user.avatar'.length]]);
      } finally {
        compiler.close();
      }
    },
  );

  it(
    'checkerProcess: the pid of the checker, and a promise that settles when it ends',
    { timeout: compileLimit(6) },
    async () => {
      const config = project(`process-${backend}`);
      const compiler = await Compiler.create(config, undefined, { writes: false });
      const checker = compiler.checkerProcess()!;
      expect(typeof checker.pid).toBe('number');
      expect(running(checker.pid!)).toBe(true);
      compiler.close();
      await checker.exited;
      expect(running(checker.pid!)).toBe(false);
    },
  );

  it(
    "moduleDiagnostics: the module's own diagnostics as check reports them, and its parse error",
    { timeout: compileLimit(6) },
    async () => {
      const config = project(`module-${backend}`);
      const compiler = await Compiler.create(config, undefined, { writes: false });
      try {
        const page = join(config.root, 'src', 'Page.tsx');
        compiler.update({ overlay: { [page]: UNCALLED } });
        const own = compiler.moduleDiagnostics(page)!;
        expect(own.map((diagnostic) => diagnostic.code)).toEqual(['TACTIQL1002']);
        const checked = compiler.check([page]).diagnostics;
        for (const diagnostic of own) expect(checked).toContainEqual(diagnostic);
        compiler.update({ overlay: { [page]: UNCALLED.replace('return <img', 'return (<img') } });
        expect(codes(compiler, page)).toContain('TACTIQL2008');
        expect(compiler.moduleDiagnostics(join(config.root, 'schema.graphql'))).toBeUndefined();
      } finally {
        compiler.close();
      }
    },
  );
});
