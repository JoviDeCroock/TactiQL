/**
 * A file that starts with a byte order mark (an editor on Windows writes one): every offset the compiler gives out or
 * takes is in the file's text without the mark, as the TypeScript checker reads it, whichever way the text came (read
 * from disk, given as a buffer, given by a bundler); what writes a file back with edits puts the mark back, and keeps
 * its line ends. CR LF line ends throughout, as the files that have a mark usually have them.
 */
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import { copyExample } from './example-copy.ts';
import {
  applyFixes,
  BuildSession,
  Compiler,
  hoverAt,
  readSnapshot,
  resolveConfig,
  type BackendName,
} from '../src/index.ts';

const todos = join(import.meta.dirname, '..', '..', '..', 'examples', 'todos');
// The map's segments, decoded by the codec magic-string encodes them with.
const { decode } = createRequire(createRequire(import.meta.url).resolve('magic-string'))(
  '@jridgewell/sourcemap-codec',
) as {
  decode: (mappings: string) => number[][][];
};

const MARK = '﻿';
const crlf = (text: string) => text.replace(/\r?\n/g, '\r\n');
const ITEM = crlf(readFileSync(join(todos, 'src', 'TodoItem.tsx'), 'utf8'));
/** TodoItem with a cast of its data to any: TACTIQL1160, whose fix removes ` as any`. */
const CAST = ITEM.replace('user.avatar({ size: 24 })', '(user as any).avatar({ size: 24 })');
/** The same on the first line, right after the mark. */
const FIRST = crlf(
  "import type { User } from './graphql'; export const nameOf = (user: User) => (user as any).name;\n",
);

describe.each<BackendName>(['typescript', 'tsrs'])('a file that starts with a byte order mark, on %s', (backend) => {
  const roots: string[] = [];
  afterAll(() => {
    for (const root of roots) rmSync(root, { recursive: true, force: true });
  });
  /** A copy of the todos example whose TodoItem is `text`, and a compiler for it. */
  const project = async (text: string) => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), `tactiql-bom-${backend}-`)));
    roots.push(root);
    copyExample(todos, root);
    const item = join(root, 'src', 'TodoItem.tsx');
    writeFileSync(item, text);
    const compiler = await Compiler.create(
      resolveConfig({ root, schema: 'schema.graphql', output: 'src/graphql.ts', persisted: true, backend }),
    );
    return { root, item, compiler };
  };

  it(
    'places a diagnostic and its fix in the text without the mark, read from disk, given as a buffer or read again',
    { timeout: compileLimit(6) },
    async () => {
      const { item, compiler } = await project(MARK + CAST);
      try {
        const cast = () => compiler.check([item]).diagnostics.filter((diagnostic) => diagnostic.code === 'TACTIQL1160');
        const [onDisk] = cast();
        expect(CAST.slice(onDisk!.start, onDisk!.end)).toBe('user as any');
        expect([onDisk!.line, onDisk!.column]).toEqual([6, 21]);
        expect(onDisk!.fix!.edits.map((edit) => CAST.slice(edit.start, edit.end))).toEqual([' as any']);
        // Given with its mark, a line above.
        const above = `// a line\r\n${CAST}`;
        compiler.update({ overlay: { [item]: MARK + above } });
        expect(compiler.sourceTextOf(item)).toBe(above);
        const [given] = cast();
        expect(above.slice(given!.start, given!.end)).toBe('user as any');
        expect([given!.line, given!.column]).toEqual([7, 21]);
        // The file changed on disk while a buffer was given: read again.
        writeFileSync(item, MARK + CAST);
        compiler.update({ changed: [item] });
        expect(compiler.sourceTextOf(item)).toBe(CAST);
        expect(cast().map((diagnostic) => [diagnostic.start, diagnostic.end])).toEqual([[onDisk!.start, onDisk!.end]]);
      } finally {
        compiler.close();
      }
    },
  );

  it(
    'applies fixes to a file with its mark and its CR LF line ends, and keeps both',
    { timeout: compileLimit(6) },
    async () => {
      const { item, compiler } = await project(MARK + CAST);
      try {
        const fixable = compiler.check([item]).diagnostics.filter((diagnostic) => diagnostic.code === 'TACTIQL1160');
        const [fixed] = applyFixes(fixable, (file) => readFileSync(file, 'utf8'));
        expect(fixed!.text).toBe(MARK + CAST.replace('(user as any)', '(user)'));
      } finally {
        compiler.close();
      }
    },
  );

  it(
    'compiles a module a bundler gives with its mark as the module without it; the map points into the text given',
    { timeout: compileLimit(6) },
    async () => {
      const { item, compiler } = await project(ITEM);
      try {
        const plain = compiler.transform(item, ITEM)!;
        const marked = compiler.transform(item, MARK + ITEM)!;
        expect(marked.diagnostics).toEqual([]);
        expect(marked.code).toBe(plain.code);
        expect(marked.map!.sourcesContent).toEqual([MARK + ITEM]);
        // The same segments, those on the first line one column further: past the mark.
        const shifted = decode(plain.map!.mappings).map((line) =>
          line.map((segment) =>
            segment.length >= 4 && segment[2] === 0
              ? [segment[0]!, segment[1]!, 0, segment[3]! + 1, ...segment.slice(4)]
              : segment,
          ),
        );
        expect(decode(marked.map!.mappings)).toEqual(shifted);
        expect(decode(plain.map!.mappings)[0]!.some((segment) => segment[2] === 0)).toBe(true);
      } finally {
        compiler.close();
      }
    },
  );

  it('answers a hover at an offset in the text without the mark', { timeout: compileLimit(6) }, async () => {
    const { item, compiler } = await project(MARK + ITEM);
    try {
      compiler.check();
      const at = ITEM.indexOf('user.name');
      expect(hoverAt(compiler, item, at + 'user.'.length)).toMatchObject({
        start: at,
        end: at + 'user.name'.length,
        fields: ['User.name'],
      });
    } finally {
      compiler.close();
    }
  });

  it(
    'a build session: a file with a mark written again as it was is no change; a frame of a module given with its mark is under the cast',
    { timeout: compileLimit(8) },
    async () => {
      const { root, item, compiler } = await project(MARK + ITEM);
      compiler.close();
      const first = join(root, 'src', 'First.ts');
      writeFileSync(first, MARK + FIRST);
      const session = new BuildSession({
        config: { schema: 'schema.graphql', output: 'src/graphql.ts', persisted: true, backend },
      });
      await session.start(root, { serve: true, production: false });
      try {
        for (const file of session.compiler!.sourceFiles()) session.transform(file, readFileSync(file, 'utf8'));
        writeFileSync(item, MARK + ITEM);
        expect(session.changed([{ file: item, event: 'update' }])).toEqual([]);
        expect(session.lastChanged).toEqual([]);
        const [cast] = session
          .transform(first, MARK + FIRST)!
          .diagnostics.filter((diagnostic) => diagnostic.code === 'TACTIQL1160');
        const column = FIRST.indexOf('user as any') + 1;
        expect([cast!.line, cast!.column]).toEqual([1, column]);
        const frame = session.message(cast!, first, MARK + FIRST).frame.split('\n');
        expect(frame.slice(1, 3)).toEqual([
          `1 | ${FIRST.split('\r\n')[0]}`,
          `  | ${' '.repeat(column - 1)}${'^'.repeat('user as any'.length)}`,
        ]);
      } finally {
        session.close();
      }
    },
  );

  it('reads the operations snapshot without its mark', { timeout: compileLimit(6) }, async () => {
    const { root, compiler } = await project(MARK + ITEM);
    try {
      const file = join(root, 'tactiql.operations.graphql');
      const written = readFileSync(file, 'utf8');
      writeFileSync(file, MARK + written);
      expect(readSnapshot(file)).toBe(written);
    } finally {
      compiler.close();
    }
  });
});
