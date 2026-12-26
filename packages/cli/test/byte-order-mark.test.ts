/**
 * The commands on a project whose files start with a byte order mark and have CR LF line ends (an editor on Windows
 * writes both): lines and columns count from the first character after the mark, offsets are in the text without
 * it, and what a command writes back keeps the mark and the line ends.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import { copyExample } from '../../compiler/test/example-copy.ts';

const bin = join(import.meta.dirname, '..', 'bin', 'tactiql.js');
const todos = join(import.meta.dirname, '..', '..', '..', 'examples', 'todos');

const MARK = '﻿';
const crlf = (text: string) => text.replace(/\r?\n/g, '\r\n');
const ITEM = crlf(readFileSync(join(todos, 'src', 'TodoItem.tsx'), 'utf8'));
/** TodoItem with a cast of its data to any on line 6: TACTIQL1160, whose fix removes ` as any`. */
const CAST = ITEM.replace('user.avatar({ size: 24 })', '(user as any).avatar({ size: 24 })');
/** The same on the first line, right after the mark. */
const FIRST = crlf(
  "import type { User } from './graphql'; export const nameOf = (user: User) => (user as any).name;\n",
);

interface Position {
  line: number;
  column: number;
  offset: number;
}
interface Range {
  start: Position;
  end: Position;
}
interface JsonDiagnostic {
  code: string;
  file: string;
  range: Range;
  fix?: { edits: { file: string; range: Range; text: string }[] };
}

// One backend: the commands print positions the compiler gives; its byte-order-mark.test.ts holds those on both.
const backend = 'tsrs';
describe('the commands on files with a byte order mark, on tsrs', () => {
  const roots: string[] = [];
  afterAll(() => {
    for (const root of roots) rmSync(root, { recursive: true, force: true });
  });
  /** A copy of the todos example with a JSON config (which starts with a mark if `marked`), and `files` written as given. */
  const project = (files: Record<string, string>, marked = false) => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), `tactiql-cli-bom-${backend}-`)));
    roots.push(root);
    copyExample(todos, root);
    rmSync(join(root, 'tactiql.config.ts'));
    writeFileSync(
      join(root, 'tactiql.config.json'),
      (marked ? MARK : '') +
        JSON.stringify({ schema: 'schema.graphql', output: 'src/graphql.ts', persisted: true, backend }),
    );
    for (const [file, text] of Object.entries(files)) writeFileSync(join(root, file), text);
    return root;
  };
  const tactiql = (root: string, ...args: string[]) =>
    spawnSync(process.execPath, [bin, ...args], {
      cwd: root,
      encoding: 'utf8',
      env: { ...process.env, NO_COLOR: '1' },
    });
  /** The text a JSON range covers, by its offsets in `text` and by its lines and columns in the file's lines. */
  const covered = (text: string, range: Range) => {
    const lines = text.split('\r\n');
    const at = ({ line, column }: Position) =>
      lines.slice(0, line - 1).reduce((sum, each) => sum + each.length + 2, 0) + column - 1;
    return {
      byOffset: text.slice(range.start.offset, range.end.offset),
      byLine: text.slice(at(range.start), at(range.end)),
    };
  };

  it(
    'check --json: lines, columns and offsets after the mark, on the first line and below',
    { timeout: compileLimit(8) },
    () => {
      const root = project({ 'src/TodoItem.tsx': MARK + CAST, 'src/First.ts': MARK + FIRST });
      const run = tactiql(root, 'check', '--json');
      expect(run.status).toBe(1);
      const casts = (JSON.parse(run.stdout).diagnostics as JsonDiagnostic[]).filter(
        (diagnostic) => diagnostic.code === 'TACTIQL1160',
      );
      expect(casts.map((diagnostic) => diagnostic.file).sort()).toEqual(['src/First.ts', 'src/TodoItem.tsx']);
      for (const diagnostic of casts) {
        const text = diagnostic.file === 'src/First.ts' ? FIRST : CAST;
        expect(covered(text, diagnostic.range)).toEqual({ byOffset: 'user as any', byLine: 'user as any' });
        expect(diagnostic.fix!.edits.map((edit) => covered(text, edit.range))).toEqual([
          { byOffset: ' as any', byLine: ' as any' },
        ]);
      }
      expect(casts.find((diagnostic) => diagnostic.file === 'src/First.ts')!.range.start).toMatchObject({
        line: 1,
        column: FIRST.indexOf('user as any') + 1,
      });
      // The text output: the place and the caret under the cast, on the first line too.
      const text = tactiql(root, 'check').stderr;
      const column = FIRST.indexOf('user as any') + 1;
      expect(text).toContain(`src/First.ts:1:${column} - error TACTIQL1160`);
      const frame = text.slice(text.indexOf(`src/First.ts:1:${column}`)).split('\n');
      expect(frame.slice(2, 4)).toEqual([
        `1 | ${FIRST.split('\r\n')[0]}`,
        `  | ${' '.repeat(column - 1)}${'^'.repeat('user as any'.length)}`,
      ]);
    },
  );

  it(
    'check --fix: applies the fix after the mark, and keeps the mark and the CR LF line ends',
    { timeout: compileLimit(12) },
    () => {
      const root = project({ 'src/TodoItem.tsx': MARK + CAST, 'src/First.ts': MARK + FIRST });
      expect(tactiql(root, 'check', '--fix').status).toBe(0);
      expect(readFileSync(join(root, 'src', 'TodoItem.tsx'), 'utf8')).toBe(
        MARK + CAST.replace('(user as any)', '(user)'),
      );
      expect(readFileSync(join(root, 'src', 'First.ts'), 'utf8')).toBe(MARK + FIRST.replace('(user as any)', '(user)'));
    },
  );

  it('why: a line and a column count from the first character after the mark', { timeout: compileLimit(6) }, () => {
    const root = project({ 'src/TodoItem.tsx': MARK + ITEM });
    const line = ITEM.split('\r\n').findIndex((each) => each.includes('user.name')) + 1;
    const column = ITEM.split('\r\n')[line - 1]!.indexOf('user.name') + 1;
    const run = tactiql(root, 'why', `src/TodoItem.tsx:${line}:${column}`, '--json');
    const { read } = JSON.parse(run.stdout) as { read: { text: string; range: Range } };
    expect(read.text).toBe('user.name');
    expect(covered(ITEM, read.range)).toEqual({ byOffset: 'user.name', byLine: 'user.name' });
  });

  it('transform: a module with a mark compiles as the module without it', { timeout: compileLimit(6) }, () => {
    const marked = project({ 'src/TodoItem.tsx': MARK + ITEM });
    const plain = project({ 'src/TodoItem.tsx': ITEM });
    const out = (root: string) => tactiql(root, 'transform', 'src/TodoItem.tsx', '--stdout');
    const [withMark, without] = [out(marked), out(plain)];
    expect(withMark.stderr).toBe(without.stderr);
    expect(withMark.status).toBe(0);
    expect(withMark.stdout).toBe(without.stdout);
  });

  it('a JSON config that starts with a mark is read without it', { timeout: compileLimit(6) }, () => {
    const run = tactiql(project({}, true), 'check', '--json');
    expect(run.stderr).toBe('');
    expect(JSON.parse(run.stdout)).toMatchObject({ ok: true, diagnostics: [] });
  });

  it('a snapshot that starts with a mark is not stale for it', { timeout: compileLimit(6) }, () => {
    const root = project({});
    const snapshot = join(root, 'tactiql.operations.graphql');
    writeFileSync(snapshot, MARK + readFileSync(snapshot, 'utf8'));
    const run = tactiql(root, 'check', '--json');
    expect((JSON.parse(run.stdout).diagnostics as JsonDiagnostic[]).map((diagnostic) => diagnostic.code)).toEqual([]);
    expect(run.status).toBe(0);
  });
});
