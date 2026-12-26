import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';

it(
  'prints the shorter document alongside the original reads and accounts for inlined fragments',
  () => {
    const root = join(import.meta.dirname, '../../../examples/todos');
    const scratch = mkdtempSync(join(tmpdir(), 'tactiql-print-'));
    try {
      const config = join(scratch, 'tactiql.config.json');
      writeFileSync(config, JSON.stringify({ root, schema: 'schema.graphql', optimizeQueries: true }));
      const result = spawnSync(
        process.execPath,
        [
          join(import.meta.dirname, '../bin/tactiql.js'),
          'print',
          'TodoListQuery',
          'src/TodoItem.tsx',
          '--config',
          config,
          '--json',
          '--fields',
        ],
        { cwd: root, encoding: 'utf8' },
      );
      expect(result.status, result.stderr).toBe(0);
      const { operations, fragments } = JSON.parse(result.stdout);
      const list = operations.find((op: { name: string }) => op.name === 'TodoListQuery');
      expect(list.document).toContain('fragment TodoItem_todo');
      expect(list.sentDocument).not.toContain('fragment TodoItem_todo');
      expect(createHash('sha256').update(list.sentDocument).digest('hex')).toBe(list.id);
      expect(list.fields).toContainEqual(expect.objectContaining({ field: 'status' }));
      expect(fragments.find((f: { name: string }) => f.name === 'TodoItem_todo').inlinedIn).toContain(list.name);
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  },
  compileLimit(5),
);
